import type { IncomingMessage, ServerResponse } from "node:http";
import { BadRequest, NotFound } from "../lib/errors.ts";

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
