import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { arr, email, nullable, num, obj, oneOf, orElse, parse, str, tryParse, uuid, withDefault, ValidationError } from "../src/lib/validate.ts";
import { createRateLimiter } from "../src/http/rate-limit.ts";
import { TooManyRequests } from "../src/lib/errors.ts";
import { createLogger, redact } from "../src/lib/log.ts";
import { describeConfig, loadConfig, misspelledPaystackKeys } from "../src/config.ts";

describe("request validation", () => {
  const body = obj({
    title: str({ min: 1, max: 10 }),
    count: num({ int: true, min: 0 }),
    tag: nullable(str()),
    mode: oneOf(["a", "b"] as const),
    extras: withDefault(arr(str()), []),
  });

  test("accepts a valid body and trims strings", () => {
    const out = parse(body, { title: "  hi  ", count: 2, tag: null, mode: "b" });
    assert.deepEqual(out, { title: "hi", count: 2, tag: null, mode: "b", extras: [] });
  });

  test("reports every problem at once rather than the first", () => {
    const out = tryParse(body, { title: "", count: 1.5, mode: "z" });
    assert.equal(out.ok, false);
    if (out.ok) return;
    const paths = out.issues.map((i) => i.path);
    assert.ok(paths.includes("title"));
    assert.ok(paths.includes("count"));
    assert.ok(paths.includes("mode"));
    assert.ok(out.issues.length >= 3);
  });

  test("a non-object still reports its missing fields", () => {
    const out = tryParse(body, "not an object");
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.ok(out.issues.some((i) => i.path === "$"));
    assert.ok(out.issues.some((i) => i.path === "title"));
  });

  test("nested paths are reported precisely", () => {
    const nested = obj({ items: arr(obj({ name: str({ min: 1 }) })) });
    const out = tryParse(nested, { items: [{ name: "ok" }, { name: "" }] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.equal(out.issues[0]?.path, "items[1].name");
  });

  test("parse throws ValidationError carrying the issues", () => {
    assert.throws(() => parse(body, {}), ValidationError);
  });

  test("email is lowercased and checked", () => {
    assert.equal(parse(email(), "  Person@Example.TEST "), "person@example.test");
    assert.equal(tryParse(email(), "not-an-email").ok, false);
  });

  test("uuid rejects anything that is not one", () => {
    assert.equal(tryParse(uuid(), "11111111-2222-3333-4444-555555555555").ok, true);
    assert.equal(tryParse(uuid(), "nope").ok, false);
    assert.equal(tryParse(uuid(), "11111111-2222-3333-4444").ok, false);
  });

  test("an oversized array is truncated and reported, not silently accepted", () => {
    const out = tryParse(arr(str(), { max: 2 }), ["a", "b", "c"]);
    assert.equal(out.ok, false);
  });

  test("orElse degrades instead of failing — for model output only", () => {
    assert.equal(parse(orElse(oneOf(["x", "y"] as const), "x"), "nonsense"), "x");
    // The strict form still fails, which is what request bodies use.
    assert.equal(tryParse(oneOf(["x", "y"] as const), "nonsense").ok, false);
  });
});

describe("rate limiting", () => {
  test("allows up to the limit then refuses", () => {
    const limiter = createRateLimiter({ max: 3, windowMs: 1000 });
    for (let i = 0; i < 3; i += 1) limiter.check("a");
    assert.throws(() => limiter.check("a"), TooManyRequests);
  });

  test("keys are independent", () => {
    const limiter = createRateLimiter({ max: 1, windowMs: 1000 });
    limiter.check("a");
    assert.doesNotThrow(() => limiter.check("b"));
    assert.throws(() => limiter.check("a"), TooManyRequests);
  });

  test("the window reopens", () => {
    let t = 0;
    const limiter = createRateLimiter({ max: 1, windowMs: 1000, now: () => t });
    limiter.check("a");
    assert.throws(() => limiter.check("a"), TooManyRequests);
    t = 1001;
    assert.doesNotThrow(() => limiter.check("a"));
  });

  test("the refusal says how long to wait", () => {
    let t = 0;
    const limiter = createRateLimiter({ max: 1, windowMs: 5000, now: () => t });
    limiter.check("a");
    t = 1000;
    try {
      limiter.check("a");
      assert.fail("expected a refusal");
    } catch (err) {
      assert.ok(err instanceof TooManyRequests);
      assert.equal(err.retryAfterSeconds, 4);
    }
  });
});

describe("logging keeps sensitive values out", () => {
  test("credential-shaped keys are redacted", () => {
    const out = redact({ password: "hunter2", token: "abc", apiKey: "k", api_key: "k2", nested: { secret: "s" } }) as Record<string, unknown>;
    assert.equal(out["password"], "[redacted]");
    assert.equal(out["token"], "[redacted]");
    assert.equal(out["apiKey"], "[redacted]");
    assert.equal(out["api_key"], "[redacted]");
    assert.deepEqual(out["nested"], { secret: "[redacted]" });
  });

  test("clinical fields are redacted — no patient-adjacent text reaches a log", () => {
    const out = redact({ output: "a clinical summary", content: "note body", prompt: "the question" }) as Record<string, unknown>;
    assert.equal(out["output"], "[redacted]");
    assert.equal(out["content"], "[redacted]");
    assert.equal(out["prompt"], "[redacted]");
  });

  test("ordinary fields survive, and long strings are truncated", () => {
    const out = redact({ evaluationId: "e1", note: "x".repeat(500) }) as Record<string, string>;
    assert.equal(out["evaluationId"], "e1");
    assert.ok((out["note"] ?? "").endsWith("[truncated]"));
  });

  test("a log line is one JSON object with a level and a timestamp", () => {
    const lines: string[] = [];
    const log = createLogger("info", { service: "test" }, (l) => lines.push(l));
    log.info("hello", { password: "nope", ok: 1 });
    const parsed = JSON.parse(lines[0] as string) as Record<string, unknown>;
    assert.equal(parsed["msg"], "hello");
    assert.equal(parsed["level"], "info");
    assert.equal(parsed["service"], "test");
    assert.equal(parsed["password"], "[redacted]");
    assert.equal(parsed["ok"], 1);
    assert.ok(typeof parsed["t"] === "string");
  });

  test("below the minimum level nothing is written", () => {
    const lines: string[] = [];
    const log = createLogger("warn", {}, (l) => lines.push(l));
    log.debug("quiet");
    log.info("also quiet");
    log.warn("loud");
    assert.equal(lines.length, 1);
  });
});

/**
 * A Paystack key under the wrong name.
 *
 * This is here because of a deployment that looked healthy and could not take
 * payment. The key was set as PAYSTACKSECRETKEY; the service reads
 * PAYSTACK_SECRET_KEY; and "no key" and "key under a name we ignore" produced
 * byte-for-byte the same behaviour — a clean boot, a passing health check, and
 * a 501 from checkout. Nothing anywhere said why.
 *
 * The detector exists to make those two states tell themselves apart. These
 * tests pin the part that matters: that it finds the near-miss, that it stays
 * quiet when configuration is correct, and above all that it is NOT a fallback.
 */
describe("a Paystack key set under a name the service does not read", () => {
  test("the real near-miss is found, by name only", () => {
    const found = misspelledPaystackKeys({ PAYSTACKSECRETKEY: "sk_test_abc" });
    assert.deepEqual(found, ["PAYSTACKSECRETKEY"]);
  });

  test("separators are ignored, so the usual manglings are all caught", () => {
    for (const name of ["PAYSTACKSECRETKEY", "paystack-secret-key", "Paystack.Secret.Key", "paystack_secretkey"]) {
      assert.deepEqual(
        misspelledPaystackKeys({ [name]: "sk_test_abc" }),
        [name],
        `${name} should be recognised as the key under the wrong name`,
      );
    }
  });

  test("the correct name is not reported as a mistake", () => {
    assert.deepEqual(misspelledPaystackKeys({ PAYSTACK_SECRET_KEY: "sk_test_abc" }), []);
  });

  test("an empty value is not a key", () => {
    // Railway and most dashboards keep a variable after its value is cleared.
    assert.deepEqual(misspelledPaystackKeys({ PAYSTACKSECRETKEY: "" }), []);
  });

  test("unrelated variables are left alone", () => {
    assert.deepEqual(
      misspelledPaystackKeys({ PAYSTACK_CALLBACK_URL: "https://example.test", GROQAPIKEY: "x" }),
      [],
      "the callback URL and other services' keys are not near-misses",
    );
  });

  test("it never returns a value, only a name", () => {
    const secret = "sk_test_this_must_not_escape";
    const found = misspelledPaystackKeys({ PAYSTACKSECRETKEY: secret });
    assert.ok(!JSON.stringify(found).includes(secret), "the detector must not carry the value anywhere");
  });

  /**
   * The load-bearing one.
   *
   * It would be a one-line kindness to accept the misspelling and move on, and
   * it would be wrong: two spellings that both authorise charges leave nobody
   * able to say which is in force, and a stale one outliving a rotation would
   * be invisible. The misspelling is reported and never honoured.
   */
  test("the misspelling is reported, never used as the key", () => {
    const config = loadConfigWith({ PAYSTACKSECRETKEY: "sk_test_abc" });
    assert.equal(config.billing.enabled, false, "a misnamed key does not turn billing on");
    assert.equal(config.billing.paystackSecretKey, null);
    assert.deepEqual(config.billing.misspelledKeyNames, ["PAYSTACKSECRETKEY"]);
  });

  test("the correct name turns billing on and reports no mistake", () => {
    const config = loadConfigWith({ PAYSTACK_SECRET_KEY: "sk_test_abc" });
    assert.equal(config.billing.enabled, true);
    assert.deepEqual(config.billing.misspelledKeyNames, []);
  });

  test("describeConfig says what is wrong without printing the key", () => {
    const described = describeConfig(loadConfigWith({ PAYSTACKSECRETKEY: "sk_test_abc" }));
    const billing = String(described["billing"]);
    assert.match(billing, /PAYSTACKSECRETKEY/, "it names the offending variable");
    assert.match(billing, /PAYSTACK_SECRET_KEY/, "and the name it should have");
    assert.ok(!JSON.stringify(described).includes("sk_test_abc"), "and never the value");
  });
});

/** Loads configuration with some extra environment, restoring it afterwards. */
function loadConfigWith(extra: Record<string, string>) {
  const saved = new Map<string, string | undefined>();
  for (const key of [...Object.keys(extra), "PAYSTACK_SECRET_KEY", "PAYSTACKSECRETKEY"]) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  const savedDb = process.env["DATABASE_URL"];
  process.env["DATABASE_URL"] ??= "postgres://unused:unused@127.0.0.1:1/unused";
  process.env["AI_PROVIDER"] ??= "mock";
  process.env["AI_MODEL"] ??= "mock-deterministic-v1";
  try {
    for (const [k, v] of Object.entries(extra)) process.env[k] = v;
    return loadConfig();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (savedDb === undefined) delete process.env["DATABASE_URL"];
  }
}
