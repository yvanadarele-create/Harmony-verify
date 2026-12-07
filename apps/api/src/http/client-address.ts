import type { IncomingMessage } from "node:http";

/**
 * Who is calling, for rate-limiting purposes.
 *
 * Audit finding M4. The address came from `req.socket.remoteAddress` with no
 * handling of forwarded headers, so behind a load balancer or CDN — which is
 * every realistic deployment — every caller shared one bucket. One noisy
 * client locked out everyone, and the per-address limit stopped being a
 * per-address limit.
 *
 * **Why this is not simply "read X-Forwarded-For".** That header is
 * caller-supplied. Anything the client sends arrives at the left of it, and a
 * proxy appends the address it actually saw on the right. So a client that
 * sends `X-Forwarded-For: 1.2.3.4` gets `1.2.3.4, <their real address>`, and
 * a service that trusts the leftmost entry lets any caller pick their own
 * rate-limit bucket — a worse outcome than sharing one, because it is
 * unlimited rather than merely coarse.
 *
 * The only safe reading is positional, counting from the right, and it
 * depends on knowing how many proxies are actually in front of the service.
 * That is deployment knowledge and cannot be inferred, so it is
 * configuration: `TRUSTED_PROXY_HOPS`.
 *
 *   0 (the default) — nothing in front. The header is ignored entirely,
 *                     which is the correct behaviour when it can only be
 *                     forged.
 *   1               — one proxy. The last entry is the address that proxy
 *                     observed.
 *   n               — n proxies. The nth entry from the right.
 *
 * Getting the number too low means trusting an entry the client could have
 * written; too high means reading past the start of the list, which yields
 * nothing and falls back to the socket. Too high is the safe direction, and
 * the fallback makes it fail closed rather than open.
 */

export interface AddressOptions {
  /** How many proxies sit in front of this service. 0 means none. */
  trustedProxyHops: number;
}

/**
 * The address to key a rate limit on.
 *
 * Returns the socket address when there is no trustworthy forwarded entry,
 * and never returns a value the caller could have chosen.
 */
export function clientAddress(req: IncomingMessage, opts: AddressOptions): string {
  const socketAddress = normalise(req.socket.remoteAddress ?? "") || "unknown";
  if (opts.trustedProxyHops <= 0) return socketAddress;

  const header = req.headers["x-forwarded-for"];
  const raw = Array.isArray(header) ? header.join(",") : (header ?? "");
  if (raw.trim() === "") {
    // Configured for a proxy and none set the header. Either the proxy is
    // misconfigured or someone is reaching the service directly; both are
    // better served by the socket address than by guessing.
    return socketAddress;
  }

  const entries = raw.split(",").map((s) => normalise(s)).filter((s) => s !== "");
  // Count from the right: entry n-from-the-end was written by the nth proxy
  // from us, and everything to its left could have come from the client.
  const index = entries.length - opts.trustedProxyHops;
  const candidate = index >= 0 ? entries[index] : undefined;
  if (candidate === undefined || !looksLikeAddress(candidate)) return socketAddress;
  return candidate;
}

/** Trims, strips a bracketed IPv6 form and any port, lowercases. */
function normalise(value: string): string {
  let v = value.trim().toLowerCase();
  if (v === "") return "";
  // "[::1]:443" → "::1"
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(v);
  if (bracketed) return bracketed[1] ?? "";
  // "1.2.3.4:443" → "1.2.3.4". Only when there is exactly one colon, so a
  // bare IPv6 address is left alone.
  if ((v.match(/:/g) ?? []).length === 1 && /^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(v)) {
    v = v.slice(0, v.lastIndexOf(":"));
  }
  return v;
}

/**
 * A conservative shape check.
 *
 * Not validation of a real address — the point is that an attacker cannot put
 * arbitrary text into a rate-limit key, which would let them mint unlimited
 * buckets from one connection, and cannot inject something that reads oddly
 * in a log line.
 */
function looksLikeAddress(value: string): boolean {
  if (value.length === 0 || value.length > 45) return false;
  if (value === "unknown") return false;
  return /^[0-9a-f.:]+$/.test(value) && /[0-9a-f]/.test(value);
}
