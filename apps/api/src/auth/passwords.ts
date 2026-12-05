import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

/**
 * Password hashing.
 *
 * scrypt from the Node standard library, at the parameters RFC 7914 and OWASP
 * both consider current. No cryptography is invented here and no algorithm is
 * hand-rolled: this module chooses parameters and handles encoding, nothing
 * more. Argon2id would be marginally preferable but needs a native dependency;
 * scrypt in the standard library is the better trade for this service.
 *
 * The stored form carries its own parameters, so raising the cost later does
 * not invalidate existing passwords — an old hash still verifies under the
 * parameters it was made with, and `needsRehash` says when to upgrade it.
 */

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

export const PARAMS = { N: 32_768, r: 8, p: 1, keyLength: 64 } as const;
// 128 * N * r, with headroom. Node's 32 MB default is below what N=2^15 needs.
const MAXMEM = 128 * PARAMS.N * PARAMS.r * 2;

export const MIN_PASSWORD_LENGTH = 12;

export class WeakPassword extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WeakPassword";
  }
}

/** Length is the property that actually matters; composition rules push people
 *  towards predictable substitutions. Only the obviously hopeless is refused. */
export function assertPasswordAcceptable(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new WeakPassword(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  if (password.length > 1024) {
    throw new WeakPassword("Password must be at most 1024 characters.");
  }
  if (/^(.)\1+$/.test(password)) {
    throw new WeakPassword("Password must not be a single repeated character.");
  }
}

export interface StoredPassword {
  hash: string;
  salt: string;
}

export async function hashPassword(password: string): Promise<StoredPassword> {
  assertPasswordAcceptable(password);
  const salt = randomBytes(16);
  const derived = await scrypt(password.normalize("NFKC"), salt, PARAMS.keyLength, {
    N: PARAMS.N,
    r: PARAMS.r,
    p: PARAMS.p,
    maxmem: MAXMEM,
  });
  return {
    hash: `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${derived.toString("base64")}`,
    salt: salt.toString("base64"),
  };
}

/**
 * Constant-time, and false rather than throwing for every failure mode: a
 * malformed stored hash must not be distinguishable from a wrong password by
 * timing or by error message.
 */
export async function verifyPassword(
  password: string,
  stored: StoredPassword | { hash: string | null; salt: string | null },
): Promise<boolean> {
  if (!stored.hash || !stored.salt) return false;
  const parts = stored.hash.split("$");
  if (parts.length !== 5 || parts[0] !== "scrypt") return false;

  const N = Number.parseInt(parts[1] as string, 10);
  const r = Number.parseInt(parts[2] as string, 10);
  const p = Number.parseInt(parts[3] as string, 10);
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) return false;
  // Refuse absurd parameters from a tampered row rather than allocating on them.
  if (N > 1 << 20 || r > 32 || p > 16) return false;

  let expected: Buffer;
  try {
    expected = Buffer.from(parts[4] as string, "base64");
  } catch {
    return false;
  }

  try {
    const derived = await scrypt(password.normalize("NFKC"), Buffer.from(stored.salt, "base64"), expected.length, {
      N,
      r,
      p,
      maxmem: Math.max(MAXMEM, 128 * N * r * 2),
    });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/** True when a stored hash was made with weaker parameters than current. */
export function needsRehash(hash: string | null): boolean {
  if (!hash) return true;
  const parts = hash.split("$");
  if (parts.length !== 5 || parts[0] !== "scrypt") return true;
  return Number.parseInt(parts[1] as string, 10) < PARAMS.N;
}
