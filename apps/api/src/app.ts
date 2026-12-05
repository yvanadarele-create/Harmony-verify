import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { redact } from "@harmony/config";
import type { Db } from "@harmony/database";
import {
  auditTrail,
  authenticateApiKey,
  getEvaluation,
  parseEvaluationRequest,
  runEvaluation,
  type Caller,
  type EngineDeps,
  type EvaluationRecord,
  type ResourceRegistry,
} from "@harmony/evaluation-engine";
import { isAppError, NotFoundError, UnauthorizedError, ValidationError } from "@harmony/shared";

export interface ApiOptions extends EngineDeps {
  db: Db;
  registry: ResourceRegistry;
  /** Requests per key per minute. */
  rateLimitPerMinute?: number;
  maxBodyBytes?: number;
  log?: (line: string) => void;
}

/**
 * The evaluation API, on Node's own HTTP server.
 *
 * No framework on purpose at this size: five routes, and every one of them is
 * visible in `route()` below. If routing grows, swap the transport; the handlers
 * only call the engine.
 */
export function createApi(opts: ApiOptions): Server {
  const limiter = new RateLimiter(opts.rateLimitPerMinute ?? 60);
  const maxBody = opts.maxBodyBytes ?? 256 * 1024;
  const log = opts.log ?? ((line: string) => console.log(redact(line)));

  return createServer((req, res) => {
    const requestId = `req_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const started = Date.now();
    res.setHeader("X-Request-Id", requestId);
    route(req, res)
      .catch((err: unknown) => sendError(res, err, requestId, log))
      .finally(() => log(`${requestId} ${req.method} ${pathOf(req)} ${res.statusCode} ${Date.now() - started}ms`));
  });

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = pathOf(req);
    const method = req.method ?? "GET";

    if (method === "GET" && path === "/health") return send(res, 200, { status: "ok" });

    const caller = authenticate(req);
    if (!limiter.allow(caller.keyId)) {
      res.setHeader("Retry-After", "60");
      return send(res, 429, { error: { code: "rate_limited", message: "Too many requests; retry after 60 seconds." } });
    }

    if (method === "GET" && path === "/v1/rubrics") {
      const rubrics = opts.registry.listRubrics().map((r) => ({
        id: r.id,
        version: r.version,
        title: r.title,
        task: r.task,
        status: r.status,
        passThreshold: r.passThreshold,
        criteria: r.criteria.map(({ id, title, description, weight, critical }) => ({ id, title, description, weight, critical })),
      }));
      return send(res, 200, { data: rubrics });
    }

    if (method === "POST" && path === "/v1/evaluations") {
      const body = await readJson(req, maxBody);
      const request = parseEvaluationRequest(body);
      const record = await runEvaluation(opts, caller.tenantId, request);
      return send(res, 201, present(record));
    }

    const match = /^\/v1\/evaluations\/(evl_[A-Za-z0-9]+)(\/audit)?$/.exec(path);
    if (method === "GET" && match) {
      const record = getEvaluation(opts.db, caller.tenantId, match[1]!);
      if (!record) throw new NotFoundError("Evaluation");
      if (match[2]) {
        const events = auditTrail(opts.db, caller.tenantId, record.id).map(({ seq, event, data, at, hash }) => ({ seq, event, data, at, hash }));
        return send(res, 200, { data: events });
      }
      return send(res, 200, present(record));
    }

    throw new NotFoundError("Route");
  }

  function authenticate(req: IncomingMessage): Caller {
    const header = req.headers["authorization"];
    const token = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const caller = token ? authenticateApiKey(opts.db, token) : null;
    if (!caller) throw new UnauthorizedError("A valid API key is required: Authorization: Bearer hv_…");
    return caller;
  }
}

/** The tenant id is the caller's own and adds nothing to the response. */
function present(record: EvaluationRecord): Omit<EvaluationRecord, "tenantId"> {
  const { tenantId: _omit, ...rest } = record;
  return rest;
}

function pathOf(req: IncomingMessage): string {
  return new URL(req.url ?? "/", "http://localhost").pathname.replace(/\/+$/, "") || "/";
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function sendError(res: ServerResponse, err: unknown, requestId: string, log: (l: string) => void): void {
  if (res.headersSent) return void res.end();
  if (isAppError(err)) {
    return send(res, err.status, { error: { code: err.code, message: err.message, details: err.details }, requestId });
  }
  // Unknown errors are logged by message only and never echoed: they may carry internals.
  log(`${requestId} unhandled ${err instanceof Error ? err.message : String(err)}`);
  send(res, 500, { error: { code: "internal_error", message: "Internal error" }, requestId });
}

async function readJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const type = req.headers["content-type"] ?? "";
  if (!type.startsWith("application/json")) throw new ValidationError("Content-Type must be application/json");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new ValidationError(`Request body exceeds ${maxBytes} bytes`);
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ValidationError("Request body is not valid JSON");
  }
}

/** Fixed one-minute window per key, in memory. Per-process: a multi-instance deploy needs Redis. */
class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  constructor(private readonly perMinute: number) {}
  allow(key: string): boolean {
    const now = Date.now();
    const w = this.windows.get(key);
    if (!w || now - w.start >= 60_000) {
      this.windows.set(key, { start: now, count: 1 });
      return true;
    }
    w.count++;
    return w.count <= this.perMinute;
  }
}
