/**
 * Deployment preflight.
 *
 * Every property here is one this codebase already claims somewhere — in a
 * migration comment, a README section, a test. The difference is that a test
 * proves it on a database the tests built, and this proves it on the database
 * you are about to point at real customers.
 *
 * The two are not the same thing. A migration that was never run, a GRANT
 * someone issued by hand during an incident, a DATABASE_URL pointing at the
 * owner role because that was what was in the shell history — none of those
 * fail a test suite, and all of them silently remove tenant isolation.
 *
 * Run it against staging before using staging, and against production before
 * anything is allowed near it. It only reads.
 */

import type { Db } from "./pool.ts";
import type { Config } from "../config.ts";

export type Severity = "blocker" | "warning" | "note";

export interface Check {
  id: string;
  title: string;
  severity: Severity;
  passed: boolean;
  detail: string;
  /** What to do about it, when it failed. */
  remedy?: string;
}

export interface PreflightReport {
  checks: Check[];
  blockers: number;
  warnings: number;
  /** True only when no blocker failed. Never a judgement about readiness. */
  safeToProceed: boolean;
}

/** Tables that must carry the tenant policy. Listed, not discovered: a table
 *  added later without a policy should fail this, not be excused by it. */
const TENANT_TABLES = [
  "evaluation_requests", "evaluation_items", "evaluation_references",
  "evaluation_results", "evaluation_dimension_scores", "evaluation_findings",
  "evaluation_evidence", "evaluation_reports", "evaluation_jobs",
  "api_keys", "sessions", "organization_memberships", "audit_events",
  "expert_assignments", "expert_reviews", "expert_review_findings",
  "agent_runs", "agent_steps",
  // Migration 021. Per-agent cost records carry an organization's evaluation
  // history; an unforced policy here would expose what one customer evaluates
  // and what it cost to every other.
  "agent_executions",
  // Migration 020. Adam's two tables. Added here on the day they were created:
  // migration 018 forced row-level security on the tables that existed then,
  // so a table added later and left unforced has no isolation from the owner
  // role at all, silently. This list is what makes that a blocked deployment
  // rather than a discovery.
  "adam_verifications", "adam_signals",
  // Migration 021. The four billing tables that carry a tenant. Same reason,
  // and more pressing: these hold what each organization paid and what it is
  // allowed to use, so a missing policy here leaks one customer's purchases to
  // another. billing_products and billing_price_history are deliberately NOT
  // in this list — they are global reference data, read by everyone, and are
  // covered by READ_ONLY_TABLES below instead.
  "checkout_sessions", "payment_transactions", "entitlements", "entitlement_usage",
];

/** Tables the application must not be able to write. */
const READ_ONLY_TABLES = [
  "rubrics", "rubric_versions", "model_profiles", "schema_migrations",
  "organizations", "roles", "permissions", "role_permissions",
  "datasets", "dataset_items", "dataset_approvals",
  // Migration 021. The catalogue is the price the customer is charged, and
  // platform_administrators is who may change it — so an application role with
  // UPDATE on either is the same failure migration 010 fixed on organizations:
  // the limited party able to raise its own limit. Every write goes through a
  // definer function that re-checks the grant.
  "billing_products", "billing_price_history", "platform_administrators",
  // And the four tenant tables: money arriving and allowances changing are the
  // two things a handler must never be able to do with a bare UPDATE.
  "checkout_sessions", "payment_transactions", "entitlements", "entitlement_usage",
];

/** Tables the application must not be able to reach at all. */
const CLOSED_TABLES = [
  "users", "experts", "expert_credentials",
  // Migration 028. A learner's attempts, answers and credentials are
  // personal records, and the answer key is the integrity of the assessment
  // itself. All reached only through definer functions.
  "assessment_questions", "assessment_attempts", "assessment_answers",
  "credentials", "credential_revocations", "credential_verifications",
];

/** The complete set of privileged doors. A new one is a review, not a detail. */
const EXPECTED_DEFINERS = [
  "backfill_retention_until", "claim_evaluation_job", "erase_evaluation_content",
  "expert_assignment_detail", "expert_assignments_for", "expert_own_credentials",
  "expert_respond_to_assignment", "expert_self", "expired_evaluation_content",
  "find_user_credentials", "list_memberships", "record_user_login",
  "register_expert", "register_organization", "resolve_api_key", "resolve_session",
  "submit_expert_credential", "submit_expert_review", "supersede_reports",
  // Migration 019.
  "organization_members",
  "add_organization_member",
  // Migration 027. An expert is not a member of the customer's organization,
  // so queueing the report rebuild that their review makes necessary needs a
  // door. It is deliberately the narrowest one here: it takes an assignment
  // id, checks the assignment belongs to the caller, and inserts a job. No
  // report content passes through it, and the worker does the rebuilding
  // inside the customer's own scope.
  "enqueue_report_refresh",
  // Migration 033. The one read of the teaching material, and deliberately
  // public: a free course nobody can open without an account is a brochure.
  // It touches no table that holds a person's record and never joins
  // assessment_questions, so the answer key is not merely filtered out of the
  // result — it is not in the query.
  "certification_curriculum",
  // Migration 028. Certification: a learner is a person rather than a
  // customer organization, so these are doors keyed on the acting user
  // rather than policies keyed on a tenant. Grading lives behind one of them
  // on purpose — the answer key never leaves the database.
  "assessment_questions_for", "grade_assessment", "issue_credential",
  "verify_credential", "revoke_credential", "credentials_for",
  "assessment_history_for",
  // Migration 032. A learner claiming their own credential: the name comes
  // from their account, read here, because the application role cannot read
  // `users` and must not take the name from the request.
  "issue_credential_from_account",
  // Migration 020. Adam's erasure is privileged because the retention sweep
  // calls it with no tenant set; expired_adam_content is the sweep's
  // cross-tenant read, and like its evaluation counterpart it only reports
  // what is due and erases nothing.
  "erase_adam_verification_content",
  "expired_adam_content",
  // Migration 021. Billing is privileged throughout, because every one of
  // these is either money, a price, or an allowance — and the application role
  // is granted no direct write to any of the tables they touch. Grouped by
  // what each one guards:
  //
  //   the grant itself          harmony_is_platform_admin
  //   who may change a price    set_product_price, set_product_availability,
  //                             upsert_product
  //   what a thing costs        open_checkout_session  (reads the price; takes
  //                                                     no amount parameter)
  //   whether money arrived     settle_checkout_session (refuses an unverified
  //                                                      payment)
  //   what an allowance is      consume_entitlement, grant_entitlement,
  //                             revoke_entitlement, renew_entitlement,
  //                             bind_entitlement_to_api_key
  //   cross-tenant reads        admin_recent_transactions,
  //                             admin_entitlement_overview
  "harmony_is_platform_admin",
  "set_product_price",
  "set_product_availability",
  "upsert_product",
  "open_checkout_session",
  "attach_checkout_authorization",
  "settle_checkout_session",
  "bind_entitlement_to_api_key",
  "consume_entitlement",
  "revoke_entitlement",
  "renew_entitlement",
  "grant_entitlement",
  "expire_stale_checkout_sessions",
  "admin_recent_transactions",
  "admin_entitlement_overview",
];

export async function runPreflight(deps: { db: Db; config: Config }): Promise<PreflightReport> {
  const { db, config } = deps;
  const checks: Check[] = [];
  const add = (c: Check): void => void checks.push(c);

  /* ---------------------------------------------------- the connection */

  const identity = await db.withSystem((tx) =>
    tx.query<{ role: string; superuser: boolean; bypassrls: boolean; db: string }>(
      `SELECT current_user AS role,
              r.rolsuper AS superuser,
              r.rolbypassrls AS bypassrls,
              current_database() AS db
         FROM pg_roles r WHERE r.rolname = current_user`));
  const who = identity.rows[0] as { role: string; superuser: boolean; bypassrls: boolean; db: string };

  add({
    id: "db.role.not-superuser",
    title: "The application does not connect as a superuser",
    severity: "blocker",
    passed: !who.superuser,
    detail: `Connected as "${who.role}" to "${who.db}".`,
    remedy:
      "Point DATABASE_URL at harmony_app. Row-level security does not apply to a superuser, so " +
      "every policy in the schema is inert on this connection and tenants are not isolated.",
  });

  add({
    id: "db.role.no-bypassrls",
    title: "The application role cannot bypass row-level security",
    severity: "blocker",
    passed: !who.bypassrls,
    detail: who.bypassrls ? `"${who.role}" has BYPASSRLS.` : `"${who.role}" has no BYPASSRLS.`,
    remedy: `ALTER ROLE ${who.role} NOBYPASSRLS;`,
  });

  const owns = await db.withSystem((tx) =>
    tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND pg_get_userbyid(c.relowner) = current_user`));
  const owned = (owns.rows[0] as { n: number }).n;
  add({
    id: "db.role.not-owner",
    title: "The application role does not own the tables",
    severity: "blocker",
    passed: owned === 0,
    detail: owned === 0 ? "It owns none of them." : `It owns ${owned} table(s).`,
    remedy:
      "Policies do not apply to a table's owner unless FORCE ROW LEVEL SECURITY is set. Run " +
      "migrations as the owner role and the application as harmony_app.",
  });

  /* ------------------------------------------------------- migrations */

  const applied = await db.withSystem((tx) =>
    tx.query<{ version: number }>(`SELECT max(version)::int AS version FROM schema_migrations`));
  const latest = (applied.rows[0] as { version: number | null }).version ?? 0;
  add({
    id: "db.migrations.applied",
    title: "Migrations have been applied",
    severity: "blocker",
    passed: latest > 0,
    detail: `Highest applied version: ${latest}.`,
    remedy: "Run db:migrate with ADMIN_DATABASE_URL set to the owner role.",
  });

  /* -------------------------------------------------- tenant isolation */

  const policies = await db.withSystem((tx) =>
    tx.query<{ tablename: string; n: number }>(
      `SELECT c.relname AS tablename, count(p.polname)::int AS n
         FROM pg_class c
         JOIN pg_namespace ns ON ns.oid = c.relnamespace
         LEFT JOIN pg_policy p ON p.polrelid = c.oid
        WHERE ns.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
        GROUP BY c.relname`));
  const withPolicy = new Map(policies.rows.map((r) => [r.tablename, r.n]));
  const missing = TENANT_TABLES.filter((t) => (withPolicy.get(t) ?? 0) === 0);
  add({
    id: "db.rls.enabled",
    title: "Every tenant table has row-level security and a policy",
    severity: "blocker",
    passed: missing.length === 0,
    detail: missing.length === 0
      ? `${TENANT_TABLES.length} tables checked, all protected.`
      : `Unprotected: ${missing.join(", ")}.`,
    remedy: "A tenant table without a policy is readable across organizations. Add one before deploying.",
  });

  // The policy is only worth something if an unset tenant yields nothing.
  const leak = await db.withSystem((tx) =>
    tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM evaluation_requests`));
  add({
    id: "db.rls.default-deny",
    title: "With no tenant set, no customer row is visible",
    severity: "blocker",
    passed: (leak.rows[0] as { n: number }).n === 0,
    detail: `An unscoped read returned ${(leak.rows[0] as { n: number }).n} evaluation row(s).`,
    remedy:
      "The safe default must be nothing. If an unscoped connection can read evaluations, a bug " +
      "that forgets to set the tenant exposes every customer rather than none.",
  });

  /* -------------------------------------------------------- privileges */

  for (const [label, tables, want] of [
    ["read-only", READ_ONLY_TABLES, "write"],
    ["closed", CLOSED_TABLES, "read"],
  ] as const) {
    const bad: string[] = [];
    for (const t of tables) {
      const { rows } = await db.withSystem((tx) =>
        tx.query<{ ok: boolean }>(
          want === "write"
            ? `SELECT (has_table_privilege(current_user, $1, 'INSERT')
                    OR has_table_privilege(current_user, $1, 'UPDATE')
                    OR has_table_privilege(current_user, $1, 'DELETE')) AS ok`
            : `SELECT has_table_privilege(current_user, $1, 'SELECT') AS ok`,
          [t]));
      if ((rows[0] as { ok: boolean }).ok) bad.push(t);
    }
    add({
      id: `db.privileges.${label}`,
      title: want === "write"
        ? "Reference data is read-only to the application"
        : "Tables with no tenant column are closed to the application",
      severity: "blocker",
      passed: bad.length === 0,
      detail: bad.length === 0 ? `${tables.length} tables checked.` : `Still writable/readable: ${bad.join(", ")}.`,
      remedy:
        want === "write"
          ? "A role that can rewrite a published rubric or a model price can rewrite history. REVOKE it."
          : "These have no tenant policy to protect them, so the only protection is the absence of a grant.",
    });
  }

  const appendOnly = ["audit_events", "evaluation_reports", "expert_reviews", "expert_review_findings"];
  const writable: string[] = [];
  for (const t of appendOnly) {
    const { rows } = await db.withSystem((tx) =>
      tx.query<{ ok: boolean }>(
        `SELECT (has_table_privilege(current_user, $1, 'UPDATE')
              OR has_table_privilege(current_user, $1, 'DELETE')) AS ok`, [t]));
    if ((rows[0] as { ok: boolean }).ok) writable.push(t);
  }
  add({
    id: "db.privileges.append-only",
    title: "The audit log, reports and reviews cannot be edited or deleted",
    severity: "blocker",
    passed: writable.length === 0,
    detail: writable.length === 0 ? `${appendOnly.length} tables checked.` : `Editable: ${writable.join(", ")}.`,
    remedy: "These are records of what happened and what was said. The service may add to them and nothing else.",
  });

  /* ---------------------------------------------- the privileged doors */

  const definers = await db.withSystem((tx) =>
    tx.query<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef ORDER BY p.proname`));
  const found = [...new Set(definers.rows.map((r) => r.proname))];
  const unexpected = found.filter((f) => !EXPECTED_DEFINERS.includes(f));
  const absent = EXPECTED_DEFINERS.filter((f) => !found.includes(f));
  add({
    id: "db.definers.expected",
    title: "The privileged functions are exactly the expected ones",
    severity: unexpected.length > 0 ? "blocker" : "warning",
    passed: unexpected.length === 0 && absent.length === 0,
    detail:
      `${found.length} SECURITY DEFINER function(s).` +
      (unexpected.length > 0 ? ` Unexpected: ${unexpected.join(", ")}.` : "") +
      (absent.length > 0 ? ` Missing: ${absent.join(", ")}.` : ""),
    remedy:
      "A definer function runs as the owner and ignores every policy. An unexpected one is the " +
      "single highest-value thing to review in this schema.",
  });

  /* ------------------------------------------------------ the settings */

  add({
    id: "config.provider",
    title: "The configured evaluator",
    severity: "note",
    passed: true,
    detail:
      config.ai.provider === "mock"
        ? "mock — deterministic, no network call, no cost. Its scores are fixtures and must never " +
          "be shown to anyone as an evaluation result."
        : `${config.ai.provider} / ${config.ai.model}.`,
  });

  add({
    id: "config.cookie-secure",
    title: "Session cookies are marked Secure",
    severity: config.isProduction ? "blocker" : "warning",
    passed: config.cookieSecure,
    detail: config.cookieSecure ? "Secure is set." : "Secure is not set.",
    remedy: "Set COOKIE_SECURE=true. Without it a session cookie travels over plain HTTP.",
  });

  add({
    id: "config.spend-limit",
    title: "A daily spend ceiling is configured",
    severity: "warning",
    passed: config.ai.orgDailySpendLimitCents > 0,
    detail: `${config.ai.orgDailySpendLimitCents} cents per organization per day by default.`,
    remedy: "A limit of zero blocks everything; no limit bills everything. Set a real one.",
  });

  /*
   * Billing is either off or on, and never accidentally off.
   *
   * A deployment with no Paystack key is a legitimate, supported state: the
   * catalogue still reports prices and checkout answers 501. What is not
   * legitimate is a key that is present but named something this service does
   * not read — the deployment then looks exactly like the supported state, and
   * the person who set the key has no way to tell the difference. That is a
   * blocker rather than a warning: somebody intended to take payment and this
   * deployment silently will not.
   */
  add({
    id: "config.billing-key-name",
    title: "No Paystack key is set under a name this service does not read",
    severity: "blocker",
    passed: config.billing.misspelledKeyNames.length === 0,
    detail: config.billing.misspelledKeyNames.length === 0
      ? config.billing.enabled
        ? "Billing is configured."
        : "Billing is off, and nothing suggests it was meant to be on."
      : `${config.billing.misspelledKeyNames.join(", ")} is set; this service reads ` +
        `PAYSTACK_SECRET_KEY. Checkout is answering 501 as though no key existed.`,
    remedy:
      "Rename the variable to PAYSTACK_SECRET_KEY. The value does not change. The spelling is " +
      "not accepted as an alias on purpose: two names that both authorise charges would leave " +
      "nobody able to say which one is in force.",
  });

  add({
    id: "config.retention",
    title: "Retention is configured and the sweep is enabled",
    severity: "warning",
    passed: config.retention.purgeEnabled && config.retention.defaultDays > 0,
    detail: config.retention.purgeEnabled
      ? `${config.retention.defaultDays} days, sweep enabled.`
      : "The sweep is disabled.",
    remedy: "A retention policy that never runs is a sentence in a contract that is false.",
  });

  // The one thing a preflight can check about secrets without reading them.
  const weak = ["harmony", "harmony_app", "postgres", "password", "changeme"];
  const url = config.databaseUrl;
  const password = /:\/\/[^:]+:([^@]+)@/.exec(url)?.[1] ?? "";
  add({
    id: "config.db-password",
    title: "The database password is not a development default",
    severity: config.isProduction ? "blocker" : "warning",
    passed: password.length >= 16 && !weak.includes(password),
    detail: password === "" ? "No password in DATABASE_URL." : `Length ${password.length}.`,
    remedy: "Rotate it. The development defaults are in the repository's README.",
  });

  add({
    id: "config.rate-limit",
    title: "Rate limiting is configured",
    severity: "warning",
    passed: config.rateLimit.max > 0 && config.rateLimit.max < 10_000,
    detail: `${config.rateLimit.max} requests per ${config.rateLimit.windowMs}ms.`,
    remedy: "A very high limit is effectively none.",
  });

  // M4. Nothing here can tell whether a proxy is actually in front, so what
  // it checks is that the deployment has been told — and warns loudly when a
  // production deployment has not, because the default is to ignore the
  // header and that is wrong behind a load balancer.
  add({
    id: "config.trusted-proxy-hops",
    title: "The number of proxies in front of the service is configured",
    severity: config.isProduction ? "blocker" : "note",
    passed: !config.isProduction || config.rateLimit.trustedProxyHops > 0,
    detail:
      config.rateLimit.trustedProxyHops === 0
        ? "TRUSTED_PROXY_HOPS is 0: forwarded headers are ignored and rate limits key on the " +
          "socket address."
        : `TRUSTED_PROXY_HOPS is ${config.rateLimit.trustedProxyHops}.`,
    remedy:
      "Behind a load balancer the socket address is the balancer's and every caller shares one " +
      "rate-limit bucket. Set it to the number of proxies actually in front. Too high is the " +
      "safe direction: it falls back to the socket rather than trusting an entry the caller wrote.",
  });

  // M7. Forcing it is what makes the policies apply to the table owner.
  const forced = await db.withSystem((tx) =>
    tx.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
          AND c.relrowsecurity AND NOT c.relforcerowsecurity`));
  add({
    id: "db.rls.forced",
    title: "Row-level security is forced, so it applies to the table owner too",
    severity: "blocker",
    passed: forced.rowCount === 0,
    detail: forced.rowCount === 0
      ? "Every table with a policy forces it."
      : `Not forced: ${forced.rows.map((r) => r.relname).join(", ")}.`,
    remedy:
      "Without FORCE, a policy does not apply to the owner, and a DATABASE_URL pointed at the " +
      "owner role has no tenant isolation at all.",
  });

  // ...and forcing it is worth nothing if the owner is a superuser, which
  // bypasses row-level security whether or not it is forced.
  const owners = await db.withSystem((tx) =>
    tx.query<{ rolname: string; rolsuper: boolean }>(
      `SELECT DISTINCT r.rolname, r.rolsuper
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_roles r ON r.oid = c.relowner
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity`));
  const superOwners = owners.rows.filter((r) => r.rolsuper).map((r) => r.rolname);
  add({
    id: "db.owner.not-superuser",
    title: "The role that owns the tables is not a superuser",
    severity: config.isProduction ? "blocker" : "warning",
    passed: superOwners.length === 0,
    detail: superOwners.length === 0
      ? `Owned by ${owners.rows.map((r) => r.rolname).join(", ")}, none a superuser.`
      : `Superuser owner(s): ${superOwners.join(", ")}.`,
    remedy:
      "A superuser bypasses row-level security whether or not it is forced, so every policy in " +
      "the schema is inert against that role. Create the owner as an ordinary role: " +
      "CREATE ROLE harmony LOGIN NOSUPERUSER NOBYPASSRLS; and let a DBA own the cluster.",
  });

  // The privileged functions must be owned by the role that exists for them,
  // or they stop working under FORCE — silently, in the cross-tenant cases.
  const strays = await db.withSystem((tx) =>
    tx.query<{ proname: string; owner: string }>(
      `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef
          AND pg_get_userbyid(p.proowner) <> 'harmony_definer'`));
  add({
    id: "db.definers.owned",
    title: "Every privileged function is owned by harmony_definer",
    severity: "blocker",
    passed: strays.rowCount === 0,
    detail: strays.rowCount === 0
      ? "All of them."
      : `Owned by someone else: ${strays.rows.map((r) => `${r.proname} (${r.owner})`).join(", ")}.`,
    remedy:
      "Under FORCE, a definer function owned by the table owner is subject to the policies and " +
      "its cross-tenant queries return nothing — without an error. harmony_definer is the role " +
      "that may cross a boundary, and its owned functions are the complete list of doors.",
  });

  add({
    id: "known.audit-not-chained",
    title: "Known limitation: the audit log is not tamper-evident",
    severity: "warning",
    passed: false,
    detail:
      "Append-only to the application role, but the table owner and any superuser can still alter " +
      "rows, and there is no hash chain that would make such a change detectable.",
    remedy: "Audit finding R6, open.",
  });

  /* --- The agent execution trace --------------------------------------- */

  /* The worker writes one agent_runs row and one agent_steps row per decision
     for every evaluation, and `databaseTraceSink` deliberately swallows a
     write failure: an audit record is not worth failing a completed evaluation
     over. The cost of that choice is that a deployment where the application
     role cannot write these tables loses its entire audit trail silently, with
     only a log line to say so. This is the check that makes it loud. */
  const traceWritable = await db.withSystem(async (tx) => {
    const { rows } = await tx.query<{ relname: string; insertable: boolean }>(
      `SELECT c.relname,
              has_table_privilege(current_user, c.oid, 'INSERT') AS insertable
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname IN ('agent_runs', 'agent_steps')
        ORDER BY c.relname`,
    );
    return rows;
  });

  const missingTraceTables = ["agent_runs", "agent_steps"].filter(
    (t) => !traceWritable.some((r) => r.relname === t),
  );
  const unwritable = traceWritable.filter((r) => !r.insertable).map((r) => r.relname);

  add({
    id: "agents.trace.writable",
    title: "The agent execution trace can be written",
    severity: "warning",
    passed: missingTraceTables.length === 0 && unwritable.length === 0,
    detail:
      missingTraceTables.length > 0
        ? `Missing table(s): ${missingTraceTables.join(", ")}.`
        : unwritable.length > 0
          ? `The application role cannot INSERT into ${unwritable.join(", ")}.`
          : "Both tables exist and the application role can insert into them.",
    remedy:
      "Run the migrations, then GRANT INSERT ON agent_runs, agent_steps TO harmony_app. Without " +
      "this, every evaluation still completes and scores normally, but no execution trace is " +
      "recorded: GET /v1/evaluations/:id/trace returns nothing and there is no record of which " +
      "agent produced which finding.",
  });

  const blockers = checks.filter((c) => c.severity === "blocker" && !c.passed).length;
  const warnings = checks.filter((c) => c.severity === "warning" && !c.passed).length;
  return { checks, blockers, warnings, safeToProceed: blockers === 0 };
}

/** Prints the report. Returns the exit code a deployment script should use. */
export function printPreflight(report: PreflightReport, write: (s: string) => void): number {
  write("\nHARMONY VERIFY — DEPLOYMENT PREFLIGHT\n");
  write("=".repeat(72) + "\n\n");

  for (const c of report.checks) {
    const mark = c.passed ? "pass " : c.severity === "blocker" ? "BLOCK" : c.severity === "warning" ? "warn " : "note ";
    write(`${mark}  ${c.title}\n`);
    write(`       ${c.detail}\n`);
    if (!c.passed && c.remedy !== undefined) write(`       → ${c.remedy}\n`);
    write("\n");
  }

  write("-".repeat(72) + "\n");
  write(`${report.checks.filter((c) => c.passed).length} of ${report.checks.length} checks passed; `);
  write(`${report.blockers} blocker(s), ${report.warnings} warning(s).\n\n`);

  if (report.blockers > 0) {
    write("Do not deploy. Each blocker above removes a protection this service relies on.\n\n");
    return 1;
  }
  write(
    "No blockers. This is not a statement that the deployment is production ready: it means the\n" +
    "properties this script can check from here are holding. The warnings are real and are\n" +
    "tracked in the audit report.\n\n",
  );
  return 0;
}
