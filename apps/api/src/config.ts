/**
 * Runtime configuration, read once from the environment.
 *
 * Nothing in this file has a secret default. A missing secret is an error at
 * boot rather than a surprise at the first request, and `describe()` exists so
 * an operator can see what is configured without ever printing a value.
 */

function str(name: string, fallback?: string): string {
  const raw = process.env[name];
  if (raw !== undefined && raw !== "") return raw;
  if (fallback !== undefined) return fallback;
  throw new MissingConfig(name);
}

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) throw new Error(`${name} must be an integer, got ${JSON.stringify(raw)}`);
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw.toLowerCase() === "true";
}

export class MissingConfig extends Error {
  readonly variable: string;
  constructor(variable: string) {
    super(
      `Missing required environment variable ${variable}. ` +
        `Copy .env.example to .env and fill it in; never commit the result.`,
    );
    this.name = "MissingConfig";
    this.variable = variable;
  }
}

export type ProviderName = "anthropic" | "openai" | "mock";

const PROVIDERS: readonly ProviderName[] = ["anthropic", "openai", "mock"];

function providerName(): ProviderName {
  const raw = (process.env["AI_PROVIDER"] ?? "mock").toLowerCase();
  if ((PROVIDERS as readonly string[]).includes(raw)) return raw as ProviderName;
  throw new Error(`AI_PROVIDER must be one of ${PROVIDERS.join(", ")}, got ${JSON.stringify(raw)}`);
}

/**
 * Reads "1:base64,2:base64" into the key ring's entries.
 *
 * A malformed entry throws at startup. The alternative — skipping it — gives
 * a service that boots fine and cannot open half its customers' credentials,
 * discovered one failed evaluation at a time.
 */
export function encryptionKeys(raw: string | undefined): ReadonlyArray<{ version: number; base64: string }> {
  if (!raw || raw.trim() === "") return [];
  return raw.split(",").map((entry, i) => {
    const trimmed = entry.trim();

    // A single key with no version is the overwhelmingly common case — one
    // key, typed once, by hand. Demanding "1:" of it bought nothing and cost
    // a production outage: the key was pasted bare, the service refused to
    // boot, and the log said "database command failed" because config loads
    // inside the migration command. Base64 cannot contain a colon, so a key
    // without one is unambiguous, and version 1 is the only thing it could
    // mean. Rotation still needs explicit versions, and those stay strict.
    if (!trimmed.includes(":")) {
      if (trimmed === "") {
        throw new Error(`CREDENTIAL_ENCRYPTION_KEYS entry ${i + 1} is empty.`);
      }
      return { version: 1, base64: trimmed };
    }

    const [v, b64] = trimmed.split(":");
    const version = Number(v);
    if (!Number.isInteger(version) || version < 1 || !b64) {
      throw new Error(
        `CREDENTIAL_ENCRYPTION_KEYS entry ${i + 1} is not "version:base64" with a version of 1 or more. ` +
          `A single key may also be given on its own, with no version prefix.`,
      );
    }
    return { version, base64: b64 };
  });
}

export interface Config {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  host: string;
  databaseUrl: string;
  publicSiteUrl: string;
  /** Used only by `db:bootstrap`, which needs rights the app role does not have. */
  adminDatabaseUrl: string | null;
  sessionTtlHours: number;
  cookieSecure: boolean;
  worker: {
    enabled: boolean;
    pollIntervalMs: number;
    /** A job claimed longer ago than this is treated as abandoned and retried. */
    staleAfterSeconds: number;
  };
  ai: {
    provider: ProviderName;
    model: string;
    timeoutMs: number;
    maxAttempts: number;
    /** A single evaluation may never cost more than this. */
    maxCostCents: number;
    /**
     * Ceiling on provider spend per UTC day for an organization that has not
     * set its own. Deliberately low: a limit nobody chose should still be a
     * limit, and the failure mode of too low is a clear 429, while the failure
     * mode of too high is a bill.
     */
    orgDailySpendLimitCents: number;
    anthropicApiKey: string | null;
    anthropicBaseUrl: string;
    openaiApiKey: string | null;
    openaiBaseUrl: string;
    /**
     * Keys that seal customers' own provider credentials, newest last.
     *
     * `CREDENTIAL_ENCRYPTION_KEYS` is "version:base64,version:base64" — a list
     * so the encryption key can be rotated without a flag day: new credentials
     * seal with the highest version while older ones still open. Empty means
     * bring-your-own-key is off, and the routes say so rather than storing a
     * customer's API key in a column anyone with database access can read.
     */
    credentialEncryptionKeys: ReadonlyArray<{ version: number; base64: string }>;
  };
  rateLimit: {
    /** Requests per window, per principal or address, on protected public routes. */
    max: number;
    windowMs: number;
    /**
     * How many proxies sit in front of this service.
     *
     * 0 means none, and the X-Forwarded-For header is ignored entirely —
     * correct, because a header the caller writes is a header the caller can
     * forge. Behind one load balancer this is 1. Setting it too high is the
     * safe direction: reading past the start of the list yields nothing and
     * falls back to the socket address.
     */
    trustedProxyHops: number;
  };
  retention: {
    /**
     * How long an evaluation's content is kept, for an organization that has
     * not set its own. Content is erased after this; the evaluation, its
     * scores and its cost survive as a tombstone.
     */
    defaultDays: number;
    /** Whether the worker sweeps expired content. Off makes retention a
     *  stated policy that never runs, so it defaults on. */
    purgeEnabled: boolean;
    /** How many evaluations one sweep erases, so a backlog cannot stall the
     *  worker on its first tick after a long outage. */
    purgeBatch: number;
  };
  adam: {
    /**
     * What a verification costs, in cents. Recorded on every verification so
     * the price is measurable before anything is charged; no customer payment
     * collection exists in this service, and the database refuses to record a
     * payment (see migration 020).
     */
    basicPriceCents: number;
    multimediaPriceCents: number;
    /**
     * The largest file Adam will read. Deliberately modest: the detector only
     * reads a file's metadata segments, so a larger upload buys nothing and
     * costs memory. A refusal names this number.
     */
    maxUploadBytes: number;
  };
  billing: {
    /**
     * Whether this deployment can take payment at all.
     *
     * False — the default — means no Paystack secret is configured, so
     * checkout refuses with a 501 that says so, and Adam keeps recording
     * prices without collecting them. A deployment that half-enables billing
     * is worse than one that does not: a checkout that opens a session and
     * then cannot initialize leaves a customer looking at an error having
     * believed they were buying something.
     *
     * Derived, not set: it is true exactly when a secret key is present.
     */
    enabled: boolean;
    /**
     * Server-side only. This key can move real money: it is sent in one
     * Authorization header and appears in no log, no error and no response.
     */
    paystackSecretKey: string | null;
    /**
     * Paystack signs webhooks with the secret key unless a dedicated webhook
     * secret has been issued. Falling back to the secret key is Paystack's own
     * documented behaviour, not a shortcut.
     */
    paystackWebhookSecret: string | null;
    /** Where Paystack returns the customer after payment. */
    callbackUrl: string | null;
    /** How long a pending checkout stays payable. */
    checkoutTtlMinutes: number;
    /**
     * Whether Adam spends a paid allowance.
     *
     * Off by default so that turning billing on does not retroactively lock
     * out an organization that has been using Adam while it was free. When on,
     * a verification without an allowance is refused with a 402.
     */
    adamRequiresEntitlement: boolean;
    /**
     * Whether an evaluation spends a paid allowance.
     *
     * The counterpart of the flag above, and off for the same reason: an
     * organization already running evaluations must not start getting 402s
     * because a payment provider appeared in the environment. When on, a
     * submission with no allowance left is refused with a 402 and nothing is
     * created — which is what makes "fifty evaluations" a quantity rather than
     * a decoration on a catalogue row.
     */
    evaluationRequiresEntitlement: boolean;
    /**
     * Variables that look like a Paystack secret key under a name this service
     * does not read. Empty in a correctly configured deployment.
     *
     * This exists because of a real afternoon. A key was set on staging as
     * `PAYSTACKSECRETKEY`, the service reads `PAYSTACK_SECRET_KEY`, and the two
     * states — "no key configured" and "a key configured under the wrong name"
     * — were indistinguishable from outside. Everything booted, every health
     * check passed, and checkout answered 501 exactly as it does when nobody
     * has tried to turn payment on at all.
     *
     * Names only, and only ever names: the value is never read, logged or
     * carried anywhere.
     */
    misspelledKeyNames: string[];
  };
}

/**
 * Environment variables whose names are a Paystack key with the separators
 * rubbed off, or a plausible near-miss.
 *
 * Deliberately NOT used as a fallback. Accepting `PAYSTACKSECRETKEY` as though
 * it were the real name would mean two spellings both work, and then the
 * question "which of these two variables is authorising charges" has no answer
 * anyone can give by reading the code. A configuration name is a contract. What
 * this does instead is make breaking the contract loud.
 *
 * Matching is on the normalised name — letters and digits only, uppercased — so
 * PAYSTACKSECRETKEY, paystack-secret-key and Paystack.Secret.Key are all
 * caught, while the correct name is excluded by the caller before this runs.
 */
export function misspelledPaystackKeys(env: NodeJS.ProcessEnv = process.env): string[] {
  const targets = new Set(["PAYSTACKSECRETKEY", "PAYSTACKKEY", "PAYSTACKAPIKEY", "PAYSTACKSK"]);
  const found: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (name === "PAYSTACK_SECRET_KEY") continue;
    if (value === undefined || value === "") continue;
    if (targets.has(name.replace(/[^A-Za-z0-9]/g, "").toUpperCase())) found.push(name);
  }
  return found.sort();
}

export function loadConfig(): Config {
  const nodeEnv = str("NODE_ENV", "development");
  const provider = providerName();
  return {
    nodeEnv,
    isProduction: nodeEnv === "production",
    port: int("PORT", 4000),
    host: str("HOST", "127.0.0.1"),
    databaseUrl: str("DATABASE_URL"),
    /**
     * Where this deployment is reached by the public.
     *
     * Printed on certificates and encoded into their QR codes, so it has to
     * be the address a stranger can actually open — not the API's own host,
     * which is behind the site's proxy.
     */
    publicSiteUrl: str("PUBLIC_SITE_URL", "https://harmonyverify.org"),
    adminDatabaseUrl: process.env["ADMIN_DATABASE_URL"] || null,
    sessionTtlHours: int("SESSION_TTL_HOURS", 24 * 14),
    cookieSecure: bool("COOKIE_SECURE", nodeEnv === "production"),
    worker: {
      enabled: bool("WORKER_ENABLED", true),
      pollIntervalMs: int("WORKER_POLL_MS", 1000),
      staleAfterSeconds: int("WORKER_STALE_SECONDS", 300),
    },
    ai: {
      provider,
      model: str("AI_MODEL", provider === "mock" ? "mock-deterministic-v1" : ""),
      timeoutMs: int("AI_TIMEOUT_MS", 60_000),
      maxAttempts: int("AI_MAX_ATTEMPTS", 3),
      maxCostCents: int("AI_MAX_COST_CENTS", 100),
      orgDailySpendLimitCents: int("ORG_DAILY_SPEND_LIMIT_CENTS", 500),
      anthropicApiKey: process.env["ANTHROPIC_API_KEY"] || null,
      anthropicBaseUrl: str("ANTHROPIC_BASE_URL", "https://api.anthropic.com"),
      openaiApiKey: process.env["OPENAI_API_KEY"] || null,
      openaiBaseUrl: str("OPENAI_BASE_URL", "https://api.openai.com"),
      credentialEncryptionKeys: encryptionKeys(process.env["CREDENTIAL_ENCRYPTION_KEYS"]),
    },
    rateLimit: {
      max: int("RATE_LIMIT_MAX", 30),
      windowMs: int("RATE_LIMIT_WINDOW_MS", 60_000),
      trustedProxyHops: int("TRUSTED_PROXY_HOPS", 0),
    },
    retention: {
      // Two years. Long enough that a customer can come back to last year's
      // evidence, short enough to be a real limit. An organization with a
      // shorter obligation sets its own.
      defaultDays: int("RETENTION_DEFAULT_DAYS", 730),
      purgeEnabled: bool("RETENTION_PURGE_ENABLED", true),
      purgeBatch: int("RETENTION_PURGE_BATCH", 100),
    },
    adam: {
      basicPriceCents: int("ADAM_BASIC_PRICE_CENTS", 1000),
      multimediaPriceCents: int("ADAM_MULTIMEDIA_PRICE_CENTS", 2000),
      maxUploadBytes: int("ADAM_MAX_UPLOAD_BYTES", 25 * 1024 * 1024),
    },
    billing: (() => {
      const secret = process.env["PAYSTACK_SECRET_KEY"] || null;
      const nearMiss = secret === null ? misspelledPaystackKeys() : [];
      // A public pk_ key cannot authorise a charge, and accepting one here
      // would mean discovering it at the first checkout rather than at boot.
      if (secret !== null && !/^sk_(test|live)_/.test(secret)) {
        throw new Error(
          "PAYSTACK_SECRET_KEY must begin sk_test_ or sk_live_. A pk_ key is the public " +
            "key and cannot authorise a charge.",
        );
      }
      return {
        enabled: secret !== null,
        paystackSecretKey: secret,
        paystackWebhookSecret: process.env["PAYSTACK_WEBHOOK_SECRET"] || secret,
        callbackUrl: process.env["PAYSTACK_CALLBACK_URL"] || null,
        checkoutTtlMinutes: int("CHECKOUT_TTL_MINUTES", 60),
        adamRequiresEntitlement: bool("ADAM_REQUIRES_ENTITLEMENT", false),
        evaluationRequiresEntitlement: bool("EVALUATION_REQUIRES_ENTITLEMENT", false),
        misspelledKeyNames: nearMiss,
      };
    })(),
  };
}

/** Safe to log: says whether each secret is present, never what it is. */
export function describeConfig(c: Config): Record<string, string | number | boolean> {
  return {
    nodeEnv: c.nodeEnv,
    port: c.port,
    database: c.databaseUrl ? "configured" : "missing",
    aiProvider: c.ai.provider,
    aiModel: c.ai.model || "(unset)",
    anthropicKey: c.ai.anthropicApiKey ? "configured" : "absent",
    openaiKey: c.ai.openaiApiKey ? "configured" : "absent",
    bringYourOwnKey: c.ai.credentialEncryptionKeys.length > 0 ? "available" : "off",
    workerEnabled: c.worker.enabled,
    // Whether payment can be taken, never the key that would take it.
    billing: c.billing.enabled
      ? "enabled"
      : c.billing.misspelledKeyNames.length > 0
        ? `NOT CONFIGURED — but ${c.billing.misspelledKeyNames.join(", ")} is set, which this ` +
          `service does not read. Rename it to PAYSTACK_SECRET_KEY.`
        : "not configured",
    paystackKey: c.billing.paystackSecretKey ? "configured" : "absent",
  };
}
