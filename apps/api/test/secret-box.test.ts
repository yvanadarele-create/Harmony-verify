import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { createKeyRing, seal, open, lastFour, SecretBoxError } from "../src/lib/secret-box.ts";
import { encryptionKeys } from "../src/config.ts";

const k = (n: number) => ({ version: n, base64: randomBytes(32).toString("base64") });
const ORG_A = "11111111-1111-1111-1111-111111111111";
const ORG_B = "22222222-2222-2222-2222-222222222222";
const KEY = "sk-ant-api03-REAL-LOOKING-SECRET-VALUE-xyz9";

describe("sealing a provider credential", () => {
  test("a sealed secret opens back to itself", () => {
    const ring = createKeyRing([k(1)]);
    assert.equal(open(seal(KEY, ORG_A, ring), ORG_A, ring), KEY);
  });

  test("the ciphertext does not contain the plaintext", () => {
    const ring = createKeyRing([k(1)]);
    const sealed = seal(KEY, ORG_A, ring);
    assert.ok(!sealed.ciphertext.toString("utf8").includes("sk-ant"));
    assert.ok(!sealed.ciphertext.toString("latin1").includes("SECRET"));
  });

  test("sealing the same secret twice gives different ciphertext", () => {
    // A fresh nonce each time. Equal ciphertexts would leak that two
    // organizations had pasted the same key.
    const ring = createKeyRing([k(1)]);
    const a = seal(KEY, ORG_A, ring);
    const b = seal(KEY, ORG_A, ring);
    assert.notDeepEqual(a.ciphertext, b.ciphertext);
    assert.notDeepEqual(a.iv, b.iv);
  });

  /**
   * The guard this module exists for. If row-level security is ever
   * misapplied, a row read in the wrong tenant's context must not decrypt
   * into a working credential — it must fail.
   */
  test("a credential sealed for one organization cannot be opened by another", () => {
    const ring = createKeyRing([k(1)]);
    const sealed = seal(KEY, ORG_A, ring);
    assert.throws(() => open(sealed, ORG_B, ring), SecretBoxError);
  });

  test("an altered ciphertext fails rather than decrypting to something else", () => {
    const ring = createKeyRing([k(1)]);
    const sealed = seal(KEY, ORG_A, ring);
    const flipped = Buffer.from(sealed.ciphertext);
    flipped.writeUInt8(flipped.readUInt8(0) ^ 0x01, 0);
    assert.throws(() => open({ ...sealed, ciphertext: flipped }, ORG_A, ring), SecretBoxError);
  });

  test("an altered authentication tag fails", () => {
    const ring = createKeyRing([k(1)]);
    const sealed = seal(KEY, ORG_A, ring);
    const flipped = Buffer.from(sealed.authTag);
    flipped.writeUInt8(flipped.readUInt8(0) ^ 0x01, 0);
    assert.throws(() => open({ ...sealed, authTag: flipped }, ORG_A, ring), SecretBoxError);
  });

  test("a different encryption key cannot open it", () => {
    const sealed = seal(KEY, ORG_A, createKeyRing([k(1)]));
    assert.throws(() => open(sealed, ORG_A, createKeyRing([k(1)])), SecretBoxError);
  });

  test("every failure gives the same message, whatever went wrong", () => {
    // Which of wrong-key, wrong-owner or tampering it was is useful to an
    // attacker and to nobody else.
    const ring = createKeyRing([k(1)]);
    const sealed = seal(KEY, ORG_A, ring);
    const badBytes = Buffer.from(sealed.ciphertext);
    badBytes.writeUInt8(badBytes.readUInt8(0) ^ 0xff, 0);
    const bad = { ...sealed, ciphertext: badBytes };
    const wrongOwner = (() => { try { open(sealed, ORG_B, ring); } catch (e) { return (e as Error).message; } })();
    const tampered = (() => { try { open(bad, ORG_A, ring); } catch (e) { return (e as Error).message; } })();
    assert.equal(wrongOwner, tampered);
  });
});

describe("rotating the encryption key", () => {
  test("a secret sealed with v1 still opens after v2 is added", () => {
    const one = k(1);
    const v1 = createKeyRing([one]);
    const sealed = seal(KEY, ORG_A, v1);
    const both = createKeyRing([one, k(2)]);
    assert.equal(open(sealed, ORG_A, both), KEY);
  });

  test("new secrets seal with the newest version", () => {
    const ring = createKeyRing([k(1), k(2), k(5)]);
    assert.equal(seal(KEY, ORG_A, ring).keyVersion, 5);
  });

  test("a secret whose key has been retired says so plainly", () => {
    const sealed = seal(KEY, ORG_A, createKeyRing([k(1)]));
    const without = createKeyRing([{ version: 2, base64: randomBytes(32).toString("base64") }]);
    assert.throws(() => open(sealed, ORG_A, without), /encryption key v1, which this process does not have/);
  });
});

describe("the key ring refuses to start wrong", () => {
  test("no keys at all", () => {
    assert.throws(() => createKeyRing([]), /No credential encryption key is configured/);
  });
  test("a key of the wrong length", () => {
    assert.throws(
      () => createKeyRing([{ version: 1, base64: randomBytes(16).toString("base64") }]),
      /must be 32 bytes, got 16/,
    );
  });
  test("the same version twice", () => {
    const b = randomBytes(32).toString("base64");
    assert.throws(() => createKeyRing([{ version: 1, base64: b }, { version: 1, base64: b }]), /defined twice/);
  });
});

describe("displaying a key without revealing it", () => {
  test("lastFour returns four characters", () => {
    assert.equal(lastFour(KEY), "xyz9");
    assert.equal(lastFour(KEY).length, 4);
  });
});

/* ------------------------------------------------ key ring parsing -- */


/**
 * How the key ring is written in an environment variable.
 *
 * These exist because the strict form took production down. The key was
 * pasted without its "1:" prefix, the service refused to start, and the only
 * log line said "database command failed" — because config is loaded inside
 * the migration command, so a config error wears the migration's label.
 *
 * Base64 cannot contain a colon, so a key without one is unambiguous. The
 * strictness is kept exactly where it buys something: an explicit version,
 * which rotation depends on, and the key's length, which the cipher depends
 * on.
 */
test("a single key with no version prefix is accepted as version 1", () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  const ring = encryptionKeys(key);
  assert.equal(ring.length, 1);
  assert.equal(ring[0]?.version, 1);
  assert.equal(ring[0]?.base64, key);
});

test("an explicit version is still read as given", () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  assert.equal(encryptionKeys(`3:${key}`)[0]?.version, 3);
});

test("several versioned keys still parse for rotation", () => {
  const a = Buffer.alloc(32, 1).toString("base64");
  const b = Buffer.alloc(32, 2).toString("base64");
  assert.deepEqual(encryptionKeys(`1:${a},2:${b}`).map((k) => k.version), [1, 2]);
});

test("a version of zero or less is still refused", () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  assert.throws(() => encryptionKeys(`0:${key}`), /version of 1 or more/);
});

test("a key of the wrong length is still refused, by the cipher", () => {
  // The parser does not check length; the key ring does, and must, because a
  // 31-byte key would otherwise fail at the first encryption rather than at
  // startup.
  const ring = encryptionKeys(Buffer.alloc(31, 7).toString("base64"));
  assert.throws(() => createKeyRing(ring), /must be 32 bytes/);
});

/* --------------------------------------------------- key encodings -- */

test("a hex key is accepted and is the same key as its base64 form", () => {
  // `openssl rand -hex 32` is as ordinary as `-base64 32`, and 64 hex
  // characters are all valid base64 — so taking only base64 decoded a hex key
  // into 48 bytes of nonsense and refused to boot. That cost an outage.
  const bytes = randomBytes(32);
  const fromHex = createKeyRing([{ version: 1, base64: bytes.toString("hex") }]);
  const fromB64 = createKeyRing([{ version: 1, base64: bytes.toString("base64") }]);
  assert.deepEqual(fromHex.keys.get(1), fromB64.keys.get(1));

  // And the two rings really are interchangeable: sealed with one, opened
  // with the other.
  const sealed = seal("sk-secret-value", "org:abc", fromHex);
  assert.equal(open(sealed, "org:abc", fromB64), "sk-secret-value");
});

test("hex of the wrong length is still refused", () => {
  assert.throws(
    () => createKeyRing([{ version: 1, base64: randomBytes(16).toString("hex") }]),
    /must be 32 bytes/,
  );
});

test("the length error names both commands that produce a usable key", () => {
  try {
    createKeyRing([{ version: 1, base64: randomBytes(48).toString("base64") }]);
    assert.fail("should have thrown");
  } catch (err) {
    const message = String(err);
    assert.match(message, /openssl rand -base64 32/);
    assert.match(message, /openssl rand -hex 32/);
  }
});
