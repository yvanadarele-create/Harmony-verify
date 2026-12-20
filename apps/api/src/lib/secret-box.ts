/**
 * Sealing a secret so it can be stored and later used, but never read back
 * out of the product.
 *
 * AES-256-GCM, which is authenticated: a ciphertext that has been altered by
 * so much as one bit fails to open rather than decrypting into something
 * plausible. That matters here because what comes out of this is handed
 * straight to a vendor as a credential.
 *
 * THE BINDING IS THE POINT, and it is the part that would be easy to leave
 * out. Every seal is bound to an owner — an organization id — passed to GCM
 * as additional authenticated data. The owner is not stored inside the
 * ciphertext and cannot be forged: opening with a different owner fails.
 *
 * So a ciphertext lifted out of one organization's row and written into
 * another's does not decrypt into the wrong tenant's provider call. It
 * throws. Row-level security should prevent that row ever being read in the
 * first place; this is what holds when a policy is misapplied, a migration
 * forgets FORCE, or a backup is restored carelessly. Two independent
 * mechanisms, because the consequence of one failing silently is a customer's
 * API key being spent by a stranger.
 */

import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";

/** GCM's standard nonce width. Not configurable: 12 bytes is what the mode expects. */
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export interface SealedSecret {
  readonly ciphertext: Buffer;
  readonly iv: Buffer;
  readonly authTag: Buffer;
  readonly keyVersion: number;
}

export class SecretBoxError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    // Deliberately never carries the plaintext, the key, or any part of
    // either. An error from this module is read by a log.
    super(message, options);
    this.name = "SecretBoxError";
  }
}

/**
 * The encryption keys this process can use, newest first.
 *
 * A map rather than a single key so the encryption key can be rotated: new
 * secrets seal with the current version, and secrets sealed by an older
 * version still open, until they are re-sealed.
 */
export interface KeyRing {
  readonly current: number;
  readonly keys: ReadonlyMap<number, Buffer>;
}

/**
 * Builds the key ring from configuration.
 *
 * Each key is 32 bytes, written as base64 or as hex. Anything else is refused
 * at startup rather than at the first evaluation: a service that cannot open
 * its customers' credentials should fail to boot, loudly, not fail one job at
 * a time.
 *
 * BOTH ENCODINGS, because both are what the obvious commands produce.
 * `openssl rand -base64 32` gives 44 base64 characters and
 * `openssl rand -hex 32` gives 64 hex characters, and the two are equally
 * reasonable things to have run. Taking only base64 meant a hex key was
 * decoded AS base64 — 64 hex characters are all valid base64 — yielding 48
 * bytes of nonsense and a service that would not boot. That is a sharp edge
 * on a value typed once, under no feedback, and it cost an outage.
 *
 * The two are told apart without ambiguity: exactly 64 characters of hex is
 * hex, anything else is base64. A 32-byte key in base64 is 44 characters, so
 * the two lengths cannot collide. The strictness that matters is unchanged —
 * whatever the encoding, the result must be exactly 32 bytes.
 */
const HEX_KEY = /^[0-9a-fA-F]{64}$/;
export function createKeyRing(entries: ReadonlyArray<{ version: number; base64: string }>): KeyRing {
  if (entries.length === 0) {
    throw new SecretBoxError("No credential encryption key is configured.");
  }
  const keys = new Map<number, Buffer>();
  for (const { version, base64 } of entries) {
    const text = base64.trim();
    let raw: Buffer;
    try {
      raw = HEX_KEY.test(text) ? Buffer.from(text, "hex") : Buffer.from(text, "base64");
    } catch (err) {
      throw new SecretBoxError(`Credential encryption key v${version} is not valid base64 or hex.`, { cause: err });
    }
    if (raw.length !== KEY_BYTES) {
      throw new SecretBoxError(
        `Credential encryption key v${version} must be ${KEY_BYTES} bytes, got ${raw.length}. ` +
          `Use the output of "openssl rand -base64 32" (44 characters) or "openssl rand -hex 32" (64 characters).`,
      );
    }
    if (keys.has(version)) {
      throw new SecretBoxError(`Credential encryption key v${version} is defined twice.`);
    }
    keys.set(version, raw);
  }
  const current = Math.max(...keys.keys());
  return { current, keys };
}

/**
 * The owner, as bytes GCM will authenticate.
 *
 * A plain UTF-8 encoding of the id. It is not secret — it is already a column
 * on the row — and it does not need to be. What it needs to be is *bound*, so
 * that the pairing of ciphertext and owner cannot be changed after the fact.
 */
const aad = (owner: string): Buffer => Buffer.from(`org:${owner}`, "utf8");

export function seal(plaintext: string, owner: string, ring: KeyRing): SealedSecret {
  if (plaintext.length === 0) throw new SecretBoxError("Refusing to seal an empty secret.");
  if (owner.length === 0) throw new SecretBoxError("Refusing to seal without an owner to bind to.");

  const key = ring.keys.get(ring.current);
  if (!key) throw new SecretBoxError(`Key ring has no key for its own current version ${ring.current}.`);

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(owner));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { ciphertext, iv, authTag: cipher.getAuthTag(), keyVersion: ring.current };
}

/**
 * Opens a sealed secret, or throws.
 *
 * There is no "returns null on failure" variant on purpose. A caller that
 * gets null is one `if` away from treating an unopenable credential as an
 * absent one and falling back to some other key — which is the exact
 * confusion this module exists to make impossible.
 */
export function open(sealed: SealedSecret, owner: string, ring: KeyRing): string {
  const key = ring.keys.get(sealed.keyVersion);
  if (!key) {
    throw new SecretBoxError(
      `This secret was sealed with encryption key v${sealed.keyVersion}, which this process does not have.`,
    );
  }
  if (sealed.iv.length !== IV_BYTES) throw new SecretBoxError("Stored nonce is the wrong length.");
  if (sealed.authTag.length !== TAG_BYTES) throw new SecretBoxError("Stored authentication tag is the wrong length.");

  try {
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.iv);
    decipher.setAAD(aad(owner));
    decipher.setAuthTag(sealed.authTag);
    return Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]).toString("utf8");
  } catch (err) {
    // One message for every failure mode — wrong key, wrong owner, altered
    // ciphertext. Which of the three it was is useful to an attacker and to
    // nobody else; the operator needs to know it did not open.
    throw new SecretBoxError("This credential could not be decrypted.", { cause: err });
  }
}

/**
 * The last four characters, for telling two keys apart in an interface.
 *
 * Fewer than eight characters of a secret is not enough to attack and is
 * enough to recognise. A key shorter than that is not a real key, and the
 * caller validates length before it ever reaches here.
 */
export function lastFour(secret: string): string {
  return secret.slice(-4);
}

/** Constant-time comparison, for anywhere a secret is checked rather than used. */
export function secretsMatch(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
