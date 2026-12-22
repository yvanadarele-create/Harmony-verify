import type { ServerResponse } from "node:http";
import { isAppError } from "../lib/errors.ts";
import type { Logger } from "../lib/log.ts";

/**
 * Every response the API sends.
 *
 * Successes are `{ data: … }` and failures are `{ error: { code, message } }`,
 * always, so a client can branch on shape rather than on status alone.
 *
 * The important rule is in `sendError`: anything that is not an ApiError
 * becomes a flat 500 carrying only a request id. A driver's message, a stack,
 * a connection string in an exception — none of it reaches a customer. The
 * detail goes to the log, keyed by the same id, so support can still find it.
 */

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  // No API response belongs in a search index — least of all the public
  // credential lookup, which names a person.
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "permissions-policy": "geolocation=(), microphone=(), camera=()",
};

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    ...SECURITY_HEADERS,
    ...headers,
  });
  res.end(payload);
}

export function sendText(res: ServerResponse, status: number, body: string, contentType = "text/plain; charset=utf-8"): void {
  res.writeHead(status, {
    "content-type": contentType,
    "content-length": Buffer.byteLength(body),
    ...SECURITY_HEADERS,
  });
  res.end(body);
}

export const sendData = (res: ServerResponse, status: number, data: unknown, headers?: Record<string, string>): void =>
  sendJson(res, status, { data }, headers);

export function sendError(res: ServerResponse, err: unknown, requestId: string, log: Logger): void {
  // isAppError, not `instanceof ApiError`: this also catches the errors the
  // domain packages throw, which already carry a status and a code.
  if (isAppError(err)) {
    const headers: Record<string, string> = {};
    // Any error that knows when the caller may retry says so, rather than only
    // the rate limiter: the spend ceiling resets at a known time too.
    const retryAfter = (err as { retryAfterSeconds?: unknown }).retryAfterSeconds;
    if (typeof retryAfter === "number") headers["retry-after"] = String(Math.ceil(retryAfter));
    // Logged at warn, not error: a 404 or a failed validation is the system
    // working, and burying real faults under them helps nobody.
    log.warn("request refused", { requestId, status: err.status, code: err.code, message: err.message });
    sendJson(
      res,
      err.status,
      { error: { code: err.code, message: err.message, details: err.details ?? null, requestId } },
      headers,
    );
    return;
  }

  log.error("unhandled error", { requestId, err, stack: (err as Error)?.stack });
  sendJson(res, 500, {
    error: {
      code: "internal_error",
      message: "Something went wrong on our side. Quote the request id if you contact support.",
      details: null,
      requestId,
    },
  });
}

/**
 * A file the customer downloads.
 *
 * Content-Length is set from the buffer rather than left to chunked encoding,
 * so a reader sees a progress bar and a truncated transfer is detectable.
 * Content-Disposition carries a filename a person can recognise months later;
 * it is sanitised because it is built from customer-supplied text.
 */
export function sendBinary(
  res: ServerResponse,
  status: number,
  body: Uint8Array,
  opts: { contentType: string; filename: string },
): void {
  const safe = opts.filename.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
  res.writeHead(status, {
    "content-type": opts.contentType,
    "content-length": String(body.byteLength),
    "content-disposition": `attachment; filename="${safe}"`,
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    // Certificates and reports are downloaded, never indexed.
    "x-robots-tag": "noindex, nofollow",
  });
  res.end(Buffer.from(body));
}
