import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Session tokens and API keys.
 *
 * Both follow the same rule: the secret is generated here, shown to the caller
 * exactly once, and only its SHA-256 is written down. A dump of the database
 * therefore yields no usable credential.
 *
 * SHA-256 rather than scrypt is correct for these and not for passwords: these
 * are 256 bits of output from a CSPRNG, so there is no dictionary to attack
 * and no reason to pay a work factor on every request.
 */

export const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

export function newSessionToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: sha256(token) };
}

export const API_KEY_PREFIX_LENGTH = 12;

export interface NewApiKey {
  /** Shown once, never stored. */
  token: string;
  /** Stored in the clear so a key can be named in a log without the secret. */
  prefix: string;
  tokenHash: string;
}

/**
 * `hv_<env>_<prefix>_<secret>`. The prefix is searchable and safe to print;
 * the secret after it is the only part that authenticates.
 *
 * The prefix is hex, deliberately. base64url includes `_`, which would make
 * the boundary between prefix and secret ambiguous — a key could then be split
 * at the wrong underscore, look up nothing, and fail authentication at random.
 * A fixed-length alphanumeric prefix makes the split exact.
 */
export function newApiKey(environment: "live" | "test" = "live"): NewApiKey {
  const prefix = `hv_${environment}_${randomBytes(8).toString("hex").slice(0, API_KEY_PREFIX_LENGTH)}`;
  const secret = randomBytes(32).toString("base64url");
  const token = `${prefix}_${secret}`;
  return { token, prefix, tokenHash: sha256(token) };
}

/** Splits a presented key without revealing whether the prefix was known. */
export function readApiKeyPrefix(token: string): string | null {
  const m = new RegExp(
    `^(hv_(?:live|test)_[a-f0-9]{${API_KEY_PREFIX_LENGTH}})_[A-Za-z0-9_-]{16,}$`,
  ).exec(token.trim());
  return m?.[1] ?? null;
}

export function hashesMatch(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
