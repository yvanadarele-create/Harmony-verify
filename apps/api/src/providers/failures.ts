/**
 * Classifying a failed provider call.
 *
 * Retry policy used to live in two places at once. Each adapter decided
 * `retryable` at its own throw sites, and `withResilience` trusted that
 * decision — but only for a `ProviderError`. Anything else got exactly one
 * attempt, whatever it was: a raw error from a vendor SDK, a `TypeError` from
 * `fetch`, a bug in a future adapter. Correctness depended on every adapter
 * remembering to wrap every throw site, and nothing checked that it had.
 *
 * So classification moved here, where it is one function over the error value
 * itself. An adapter may still state `retryable` and is believed when it does;
 * when it says nothing, the error is read rather than assumed permanent.
 *
 * The distinction that matters is not "did this fail" but "will the same
 * request fail the same way next time":
 *
 *   transport, timeout, rate-limited, server   a different outcome is likely
 *   auth, invalid-request                      the same outcome is certain
 *   malformed-response                         a different outcome is possible,
 *                                              and it has already been paid for
 *   cancelled                                  nobody is waiting for the answer
 *
 * `malformed-response` is deliberately its own kind. It is worth one more
 * sample, because models vary between calls — but unlike a transport failure
 * the tokens were billed, so it must be accounted for and not retried
 * indefinitely. Keeping it distinct from `transport` is what lets the spend
 * ledger tell the difference between a call that cost nothing and a call that
 * cost money and produced nothing.
 */

import { ProviderError, type TokenUsage } from "./types.ts";

export type ProviderFailureKind =
  | "cancelled"
  | "timeout"
  | "transport"
  | "rate-limited"
  | "server"
  | "auth"
  | "invalid-request"
  | "malformed-response"
  | "unknown";

export interface ProviderFailure {
  kind: ProviderFailureKind;
  retryable: boolean;
  /** What the vendor asked us to wait, when it said. */
  retryAfterMs: number | null;
  /** Tokens the failed attempt burned, when that is knowable. */
  usage: TokenUsage | null;
  /** One short phrase for the log. Never the prompt, never a key. */
  reason: string;
}

/**
 * Node's transport-level error codes.
 *
 * `fetch` surfaces these as a `TypeError` whose `cause` carries the code, so
 * the code is what to match on; the message is not stable across Node
 * versions. The `UND_ERR_` values are undici's own, which Node's fetch is
 * built on — `UND_ERR_SOCKET` is the socket reset this finding is named for.
 */
const TRANSPORT_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "EPIPE",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
  "EADDRNOTAVAIL",
  "EPROTO",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_RESPONSE_STATUS_CODE",
  "UND_ERR_INFO",
]);

/** TLS failures mean the connection could not be trusted, not that it dropped.
 *  Retrying one is almost always futile and hides a misconfiguration. */
const TLS_CODES = new Set([
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/** Walks the `cause` chain for an error code, which is where fetch hides it. */
function errorCode(err: unknown, depth = 0): string | null {
  if (depth > 5 || err === null || typeof err !== "object") return null;
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string" && code !== "") return code;
  return errorCode((err as { cause?: unknown }).cause, depth + 1);
}

function isAbortError(err: unknown): boolean {
  if (err === null || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError" || errorCode(err) === "ABORT_ERR";
}

/**
 * What kind of failure this is, and whether another attempt is worth making.
 *
 * `aborted` and `timedOut` come from the caller, because only the caller knows
 * which of its own signals fired: the same `AbortError` means "the customer
 * cancelled" or "our deadline passed" depending on which controller aborted,
 * and the error itself cannot tell them apart.
 */
export function classifyProviderFailure(
  err: unknown,
  ctx: { aborted: boolean; timedOut: boolean },
): ProviderFailure {
  // Cancellation first and unconditionally. Nobody is waiting for the answer,
  // so no further attempt may be made however the error is shaped.
  if (ctx.aborted) {
    return { kind: "cancelled", retryable: false, retryAfterMs: null, usage: null, reason: "cancelled by caller" };
  }
  if (ctx.timedOut) {
    return { kind: "timeout", retryable: true, retryAfterMs: null, usage: null, reason: "attempt deadline passed" };
  }

  // An adapter that states a status is believed about the status: it read the
  // response and we did not.
  if (err instanceof ProviderError) {
    const kind = kindForProviderError(err);
    return {
      kind,
      // An adapter's own `retryable` still wins — it may know something about
      // its vendor that no status code expresses — but only to refuse a retry,
      // never to insist on one for a kind that is certain to fail again.
      retryable: kind === "auth" || kind === "invalid-request" ? false : err.retryable,
      retryAfterMs: err.retryAfterMs ?? null,
      usage: err.usage ?? null,
      reason: err.status === null ? kind : `${kind} (HTTP ${err.status})`,
    };
  }

  if (isAbortError(err)) {
    // An abort with neither of our signals set: the vendor's own client, or a
    // socket closed under us. Transport, and worth another attempt.
    return { kind: "transport", retryable: true, retryAfterMs: null, usage: null, reason: "connection aborted" };
  }

  const code = errorCode(err);
  if (code !== null && TLS_CODES.has(code)) {
    return { kind: "invalid-request", retryable: false, retryAfterMs: null, usage: null, reason: `TLS ${code}` };
  }
  if (code !== null && TRANSPORT_CODES.has(code)) {
    return { kind: "transport", retryable: true, retryAfterMs: null, usage: null, reason: code };
  }

  // The shape `fetch` throws for a failed request: a TypeError, often with
  // nothing useful but a message. This is the socket reset in the finding's
  // title when it arrives from a client that did not wrap it.
  if (err instanceof TypeError && /fetch failed|network|socket|terminated/i.test(err.message)) {
    return { kind: "transport", retryable: true, retryAfterMs: null, usage: null, reason: "fetch failed" };
  }

  // An error from a client we do not own may still say what it is. A vendor
  // SDK's own error class typically carries an HTTP status; some carry a
  // `retryable` flag outright. Believing an explicit signal is what lets an
  // adapter be written against a vendor SDK instead of `fetch` without this
  // file having to know that SDK's class names.
  const declared = declaredSignal(err);
  if (declared !== null) return declared;

  // Unknown, and therefore not retried. A retry loop over an error nobody has
  // classified is how one bug becomes three paid calls.
  return {
    kind: "unknown",
    retryable: false,
    retryAfterMs: null,
    usage: null,
    reason: err instanceof Error ? err.name : typeof err,
  };
}

/** Reads a status or a retry hint off an error this file did not create. */
function declaredSignal(err: unknown): ProviderFailure | null {
  if (err === null || typeof err !== "object") return null;

  const retryAfterMs = numeric(err, "retryAfterMs") ?? secondsToMs(numeric(err, "retryAfterSeconds"));
  const status = numeric(err, "status") ?? numeric(err, "statusCode");
  if (status !== null) {
    const kind = kindForStatus(status);
    return {
      kind,
      retryable: kind === "rate-limited" || kind === "server" || status === 408,
      retryAfterMs,
      usage: null,
      reason: `${kind} (HTTP ${status})`,
    };
  }

  const flag = (err as { retryable?: unknown }).retryable;
  if (typeof flag === "boolean") {
    return {
      kind: flag ? "transport" : "unknown",
      retryable: flag,
      retryAfterMs,
      usage: null,
      reason: `declared retryable=${flag}`,
    };
  }
  return null;
}

function kindForStatus(status: number): ProviderFailureKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate-limited";
  if (status >= 500) return "server";
  if (status >= 400) return "invalid-request";
  return "unknown";
}

function numeric(obj: object, key: string): number | null {
  const v = (obj as Record<string, unknown>)[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

const secondsToMs = (s: number | null): number | null => (s === null ? null : Math.max(0, s) * 1000);

function kindForProviderError(err: ProviderError): ProviderFailureKind {
  if (err.status !== null) {
    const byStatus = kindForStatus(err.status);
    if (byStatus !== "unknown") return byStatus;
  }
  // A 2xx that the adapter rejected: billed, and unusable.
  if (err.malformedResponse) return "malformed-response";
  return "transport";
}

/** Parses a `Retry-After` header: delta-seconds, or an HTTP date. */
export function parseRetryAfter(header: string | null, now = Date.now()): number | null {
  if (header === null) return null;
  const raw = header.trim();
  if (raw === "") return null;
  if (/^\d+$/.test(raw)) {
    const seconds = Number.parseInt(raw, 10);
    return Number.isFinite(seconds) ? Math.max(0, seconds) * 1000 : null;
  }
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/** Adds up what several attempts burned. A null stays null only if nothing
 *  anywhere reported a number: one known attempt makes the total known. */
export function addUsage(a: TokenUsage | null, b: TokenUsage | null): TokenUsage {
  const sum = (x: number | null | undefined, y: number | null | undefined): number | null =>
    x === null || x === undefined ? (y ?? null) : x + (y ?? 0);
  return {
    inputTokens: sum(a?.inputTokens, b?.inputTokens),
    outputTokens: sum(a?.outputTokens, b?.outputTokens),
  };
}
