/**
 * The HTTP half of a vendor adapter, written once.
 *
 * Both adapters had the same four error paths and the same two mistakes in
 * them. Rather than fix each twice and leave a third adapter to repeat them,
 * the transport is here and each adapter is left with what is genuinely
 * vendor-specific: the URL, the request shape, and where in the response the
 * text and the token counts live.
 *
 * The two mistakes, for the record:
 *
 *   `await res.json().catch(() => ({}))` turned a body that stopped arriving
 *   mid-stream into an empty object. The call then looked like a successful
 *   response containing nothing, and was reported as "Empty completion" — a
 *   connection failure diagnosed as a model behaviour.
 *
 *   A response that was billed and then thrown away reported no token usage,
 *   because the adapter raised its error before reading `usage`. Recorded
 *   spend was therefore lower than real spend, in a system whose daily
 *   ceiling reads recorded spend.
 */

import { ProviderError, type ProviderName, type TokenUsage } from "./types.ts";
import { parseRetryAfter } from "./failures.ts";

export interface VendorRequest {
  provider: ProviderName;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal;
}

/**
 * Posts JSON and returns the parsed response body.
 *
 * Throws `ProviderError` in every failure case, with `status` set when a
 * response was actually read and the original error as `cause` when one was
 * not. `classifyProviderFailure` turns that into a retry decision; nothing
 * here decides policy.
 */
export async function postForJson(req: VendorRequest): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(req.url, {
      method: "POST",
      signal: req.signal,
      headers: { "content-type": "application/json", ...req.headers },
      body: JSON.stringify(req.body),
    });
  } catch (err) {
    // Never reached the vendor, or the connection died before any status
    // arrived: a socket reset, a DNS failure, a refused connection. The cause
    // is attached rather than flattened into a string, because the error code
    // is what the classifier reads and the message is not stable across Node
    // versions.
    throw new ProviderError(req.provider, `Request failed: ${describe(err)}`, {
      retryable: true,
      cause: err,
    });
  }

  const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));

  if (!res.ok) {
    // A failing response may carry no body, or HTML from a proxy. Read it
    // defensively; the status is the part that matters.
    const text = await res.text().catch(() => "");
    throw new ProviderError(req.provider, `HTTP ${res.status}: ${vendorMessage(text) ?? res.statusText}`, {
      retryable: retryableStatus(res.status),
      status: res.status,
      retryAfterMs,
    });
  }

  try {
    return (await res.json()) as Record<string, unknown>;
  } catch (err) {
    // Status 200 and then the body failed. Almost always the connection
    // dropping mid-stream, which is transport and worth another attempt — and
    // is emphatically not an empty answer from the model.
    throw new ProviderError(req.provider, `Response body did not arrive intact: ${describe(err)}`, {
      retryable: true,
      status: res.status,
      cause: err,
    });
  }
}

/** 429, 408 and 5xx are worth retrying. A 400 means our request is wrong and
 *  will stay wrong; a 401 means the key is wrong and will stay wrong. */
export const retryableStatus = (status: number): boolean => status === 429 || status === 408 || status >= 500;

/**
 * Raised when the vendor says the response was cut short.
 *
 * A truncated answer that still happens to parse would otherwise be scored as
 * though it were complete. The schema guard catches most truncation, which is
 * why this was a medium finding rather than a high one — but "most" is the
 * wrong standard for a clinical evaluation, and the vendor tells us outright.
 *
 * It is a malformed response, not a transport failure: the tokens were billed,
 * so the usage goes with it.
 */
export function truncated(provider: ProviderName, stopReason: string, usage: TokenUsage): ProviderError {
  return new ProviderError(
    provider,
    `The model stopped early (${stopReason}), so the response is incomplete. Nothing was scored from it.`,
    { retryable: true, malformedResponse: true, usage },
  );
}

/** A response that was paid for and cannot be used. Carries its usage. */
export function unusable(provider: ProviderName, message: string, usage: TokenUsage, cause?: unknown): ProviderError {
  return new ProviderError(provider, message, {
    retryable: true,
    malformedResponse: true,
    usage,
    cause,
  });
}

/** Pulls a vendor's own error message out of a body without trusting its
 *  shape, and keeps it short: it goes to our log, never to a customer. */
function vendorMessage(text: string): string | null {
  if (text.trim() === "") return null;
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown }; message?: unknown };
    const found = parsed.error?.message ?? parsed.message;
    if (typeof found === "string" && found !== "") return found.slice(0, 300);
  } catch {
    /* not JSON; fall through to the raw text */
  }
  return text.replace(/\s+/g, " ").trim().slice(0, 300);
}

function describe(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code ?? (err.cause as { code?: unknown } | undefined)?.code;
    return typeof code === "string" ? `${err.name} (${code})` : `${err.name}: ${err.message}`;
  }
  return String(err);
}
