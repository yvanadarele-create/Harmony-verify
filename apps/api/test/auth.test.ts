import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { hashPassword, needsRehash, verifyPassword, WeakPassword, assertPasswordAcceptable, MIN_PASSWORD_LENGTH } from "../src/auth/passwords.ts";
import { newApiKey, newSessionToken, readApiKeyPrefix, sha256, hashesMatch } from "../src/auth/tokens.ts";
import { can, type Principal } from "../src/auth/principal.ts";
import { slugFromName } from "../src/http/routes/auth.ts";

describe("password hashing", () => {
  test("a hash verifies against its own password", async () => {
    const stored = await hashPassword("correct horse battery staple");
    assert.equal(await verifyPassword("correct horse battery staple", stored), true);
  });

  test("a wrong password does not verify", async () => {
    const stored = await hashPassword("correct horse battery staple");
    assert.equal(await verifyPassword("correct horse battery stapler", stored), false);
  });

  test("two hashes of the same password differ — the salt is per user", async () => {
    const a = await hashPassword("the same password twice");
    const b = await hashPassword("the same password twice");
    assert.notEqual(a.hash, b.hash);
    assert.notEqual(a.salt, b.salt);
    assert.equal(await verifyPassword("the same password twice", a), true);
    assert.equal(await verifyPassword("the same password twice", b), true);
  });

  test("the stored form records its own parameters", async () => {
    const stored = await hashPassword("a sufficiently long password");
    assert.match(stored.hash, /^scrypt\$32768\$8\$1\$/);
  });

  test("a user with no password set never verifies", async () => {
    assert.equal(await verifyPassword("anything at all", { hash: null, salt: null }), false);
  });

  test("a malformed stored hash returns false rather than throwing", async () => {
    assert.equal(await verifyPassword("x", { hash: "not-a-hash", salt: "c2FsdA==" }), false);
    assert.equal(await verifyPassword("x", { hash: "bcrypt$1$2$3$4", salt: "c2FsdA==" }), false);
    assert.equal(await verifyPassword("x", { hash: "scrypt$abc$8$1$zzz", salt: "c2FsdA==" }), false);
  });

  test("absurd parameters in a tampered row are refused, not allocated on", async () => {
    const huge = `scrypt$${2 ** 24}$64$32$${Buffer.from("x".repeat(64)).toString("base64")}`;
    assert.equal(await verifyPassword("x", { hash: huge, salt: "c2FsdA==" }), false);
  });

  test("short passwords are refused", () => {
    assert.throws(() => assertPasswordAcceptable("short"), WeakPassword);
    assert.throws(() => assertPasswordAcceptable("a".repeat(MIN_PASSWORD_LENGTH - 1)), WeakPassword);
    assert.doesNotThrow(() => assertPasswordAcceptable("abcdefghijkl1"));
  });

  test("a single repeated character is refused however long", () => {
    assert.throws(() => assertPasswordAcceptable("a".repeat(40)), WeakPassword);
  });

  test("needsRehash is true for a missing or weaker hash", () => {
    assert.equal(needsRehash(null), true);
    assert.equal(needsRehash("scrypt$16384$8$1$abc"), true);
    assert.equal(needsRehash("scrypt$32768$8$1$abc"), false);
  });

  test("unicode passwords normalise, so the same keystrokes always verify", async () => {
    const composed = "café-password-2026";          // é as one code point
    const decomposed = "café-password-2026";  // e + combining acute
    const stored = await hashPassword(composed);
    assert.equal(await verifyPassword(decomposed, stored), true);
  });
});

describe("session tokens and API keys", () => {
  test("a session token is never stored, only its hash", () => {
    const { token, tokenHash } = newSessionToken();
    assert.notEqual(token, tokenHash);
    assert.equal(tokenHash, sha256(token));
    assert.ok(token.length >= 40);
  });

  test("two tokens are never the same", () => {
    const seen = new Set(Array.from({ length: 200 }, () => newSessionToken().token));
    assert.equal(seen.size, 200);
  });

  test("an API key carries a readable prefix and a secret", () => {
    const key = newApiKey("test");
    assert.ok(key.token.startsWith(key.prefix));
    assert.match(key.prefix, /^hv_test_/);
    assert.equal(key.tokenHash, sha256(key.token));
    // The prefix alone must not be enough to authenticate.
    assert.notEqual(sha256(key.prefix), key.tokenHash);
  });

  test("the prefix can be read back from a presented key", () => {
    const key = newApiKey("live");
    assert.equal(readApiKeyPrefix(key.token), key.prefix);
    assert.equal(readApiKeyPrefix(`  ${key.token}  `), key.prefix);
  });

  test("the prefix never contains the separator, so the split is unambiguous", () => {
    // A base64url prefix can contain "_", which made readApiKeyPrefix split at
    // the wrong underscore and fail authentication at random.
    for (let i = 0; i < 300; i += 1) {
      const key = newApiKey(i % 2 === 0 ? "live" : "test");
      assert.equal(key.prefix.split("_").length, 3, `ambiguous prefix: ${key.prefix}`);
      assert.equal(readApiKeyPrefix(key.token), key.prefix);
    }
  });

  test("malformed keys yield no prefix rather than a partial match", () => {
    assert.equal(readApiKeyPrefix("hv_live_tooshort"), null);
    assert.equal(readApiKeyPrefix("bearer something"), null);
    assert.equal(readApiKeyPrefix(""), null);
    assert.equal(readApiKeyPrefix("sk_live_abcdefghijkl_0123456789abcdef0123"), null);
  });

  test("hash comparison rejects a different hash and accepts an identical one", () => {
    const a = sha256("one");
    assert.equal(hashesMatch(a, sha256("one")), true);
    assert.equal(hashesMatch(a, sha256("two")), false);
    assert.equal(hashesMatch(a, "short"), false);
  });
});

describe("permissions", () => {
  const principal = (perms: string[]): Principal => ({
    actorType: "user",
    actorId: "u1",
    userId: "u1",
    email: "a@example.test",
    organizationId: "org1",
    organizationSlug: "org",
    roleKey: "member",
    permissions: new Set(perms),
    sessionId: "s1",
    apiKeyId: null,
    agentScope: null,
  });

  test("a held permission is granted and an absent one is not", () => {
    const p = principal(["evaluation:read"]);
    assert.equal(can(p, "evaluation:read"), true);
    assert.equal(can(p, "evaluation:create"), false);
    assert.equal(can(p, "apikey:manage"), false);
  });
});

/**
 * The workspace address made from whatever the customer typed.
 *
 * Signing up used to require the customer to invent a URL slug for an
 * organization that did not have one yet — a question nobody outside software
 * can answer, standing between a cold prospect and their first result. The
 * server makes one now. These tests cover the names this company will
 * actually meet, which carry accents and apostrophes.
 */
describe("the workspace address derived from an organization name", () => {
  test("an ordinary name becomes an ordinary slug", () => {
    assert.equal(slugFromName("Acme Clinic"), "acme-clinic");
    assert.equal(slugFromName("ACME   CLINIC"), "acme-clinic");
  });

  test("accents and apostrophes survive as letters, not as separators", () => {
    // The browser form used to send "clinique-m-dicale" for this, because it
    // treated é as a character to cut at rather than one to fold.
    assert.equal(slugFromName("Clinique Médicale"), "clinique-medicale");
    assert.equal(slugFromName("Clinique Médicale d'Abidjan"), "clinique-medicale-d-abidjan");
    assert.equal(slugFromName("Hôpital Général"), "hopital-general");
  });

  test("punctuation and edges never leak into the address", () => {
    assert.equal(slugFromName("  --Acme, Inc.--  "), "acme-inc");
    assert.doesNotMatch(slugFromName("Acme!!!"), /^-|-$/);
  });

  test("a name this cannot transliterate still yields a usable address", () => {
    // Better a generic address than a signup that fails: the slug is plumbing.
    assert.equal(slugFromName("診療所"), "org");
    assert.equal(slugFromName("!!!"), "org");
  });

  test("the result always satisfies the column's own rule", () => {
    const pattern = /^[a-z0-9][a-z0-9-]{1,62}$/;
    for (const name of [
      "Acme Clinic", "Clinique Médicale d'Abidjan", "診療所", "A B",
      "The Very Long Name Of A Hospital That Goes On And On And On And On Forever",
    ]) {
      assert.match(slugFromName(name), pattern, name);
    }
  });
});
