import type { IncomingMessage, ServerResponse } from "node:http";
import { BadRequest, NotFound, PayloadTooLarge } from "../lib/errors.ts";

/**
 * A router over handlers.
 *
 * Deliberately not a framework. Routes are matched by method and a path
 * pattern with `:name` segments; handlers receive a context object and return
 * nothing. The whole thing is about seventy lines, has no dependencies, and —
 * the reason that matters — keeps handlers ignorant of what is calling them,
 * so moving this service onto a different host later is a change to one file.
 */

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  query: URLSearchParams;
  requestId: string;
  path: string;
  method: Method;
  /** Set by the authentication middleware when a credential was presented. */
  principal?: unknown;
  body<T>(parse: (value: unknown) => T): Promise<T>;
}

export type Handler = (ctx: RequestContext) => Promise<void> | void;

interface Route {
  method: Method;
  segments: string[];
  handler: Handler;
  /** The original pattern, for logs and for the route table in the docs. */
  pattern: string;
}

export class Router {
  private readonly routes: Route[] = [];

  add(method: Method, pattern: string, handler: Handler): this {
    this.routes.push({ method, pattern, handler, segments: split(pattern) });
    return this;
  }

  get = (p: string, h: Handler) => this.add("GET", p, h);
  post = (p: string, h: Handler) => this.add("POST", p, h);
  put = (p: string, h: Handler) => this.add("PUT", p, h);
  del = (p: string, h: Handler) => this.add("DELETE", p, h);

  /** Null when nothing matched the path at all; a 405 list when the path
   *  matched but the method did not, which is more useful than a bare 404. */
  match(method: Method, path: string): { handler: Handler; params: Record<string, string>; pattern: string } | { allowed: Method[] } | null {
    const parts = split(path);
    const pathMatches: Route[] = [];

    for (const route of this.routes) {
      if (route.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < route.segments.length; i += 1) {
        const seg = route.segments[i] as string;
        const part = parts[i] as string;
        if (seg.startsWith(":")) params[seg.slice(1)] = decodeURIComponent(part);
        else if (seg !== part) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      pathMatches.push(route);
      if (route.method === method) return { handler: route.handler, params, pattern: route.pattern };
    }

    if (pathMatches.length > 0) return { allowed: pathMatches.map((r) => r.method) };
    return null;
  }

  get table(): { method: Method; pattern: string }[] {
    return this.routes.map((r) => ({ method: r.method, pattern: r.pattern }));
  }
}

const split = (path: string): string[] => path.split("/").filter((s) => s.length > 0);

export const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** Reads and parses a JSON body, refusing anything oversized before buffering
 *  it. The limit is checked as chunks arrive, not after. */
export async function readJsonBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<unknown> {
  const type = req.headers["content-type"] ?? "";
  if (!type.includes("application/json")) {
    throw new BadRequest("Content-Type must be application/json.");
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > limit) throw new BadRequest(`Request body exceeds the ${limit} byte limit.`);
    chunks.push(buf);
  }
  if (size === 0) throw new BadRequest("A JSON body is required.");

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BadRequest("Request body is not valid JSON.");
  }
}

export const notFound = (): never => {
  throw new NotFound("No route matches this path.");
};

/**
 * Reads a body as the exact bytes that arrived, without parsing it.
 *
 * This exists for one reason: a signed webhook. Paystack computes HMAC-SHA512
 * over the raw body, and `JSON.parse` followed by `JSON.stringify` reorders
 * keys and normalises whitespace — so verifying against a re-serialised object
 * fails for well-formed requests, in a way that looks exactly like an attack
 * and is not. The signature must be checked against these bytes, and only then
 * may the body be parsed.
 *
 * Unlike readJsonBody this does not require a Content-Type: the sender is a
 * payment provider, and refusing its delivery over a header would mean a
 * payment confirmed by Paystack and never recorded here.
 */
export async function readRawBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > limit) throw new BadRequest(`Request body exceeds the ${String(limit)} byte limit.`);
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Reads a raw binary body: an uploaded file, sent as the request body with its
 * own media type rather than wrapped in JSON or multipart.
 *
 * Three deliberate choices.
 *
 * Raw, not base64 in JSON: base64 costs a third more bytes on the wire and a
 * second full copy in memory, for no benefit — a browser can POST a File
 * directly and so can curl --data-binary.
 *
 * Raw, not multipart/form-data: multipart would mean writing a boundary
 * parser, and a hand-rolled parser pointed at untrusted uploads is exactly the
 * attack surface worth not having. One file per request needs no envelope.
 *
 * Content-Length is checked first so an oversized upload is refused before a
 * byte of it is buffered — but it is a header, so the caller can lie about it,
 * and the running total below is what actually binds.
 */
export async function readBinaryBody(
  req: IncomingMessage,
  limit: number,
): Promise<{ bytes: Buffer; contentType: string }> {
  const contentType = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType === "" || contentType === "application/json") {
    throw new BadRequest(
      "Send the file as the request body with its own Content-Type, for example image/jpeg. " +
        "This endpoint does not take JSON.",
    );
  }

  const declared = Number.parseInt(req.headers["content-length"] ?? "", 10);
  if (Number.isFinite(declared) && declared > limit) {
    throw new PayloadTooLarge(`The file is ${String(declared)} bytes; the limit is ${String(limit)}.`);
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    // Checked as it arrives, not after: a lying Content-Length must not be
    // able to make this buffer the whole upload first and complain second.
    if (size > limit) throw new PayloadTooLarge(`The file exceeds the ${String(limit)} byte limit.`);
    chunks.push(buf);
  }
  if (size === 0) throw new BadRequest("The request body is empty; send the file as the body.");

  return { bytes: Buffer.concat(chunks), contentType };
}
