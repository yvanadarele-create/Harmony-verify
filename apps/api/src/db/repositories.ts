import type { Principal } from "../auth/principal.ts";
import type { DimensionScore } from "../agent/scoring.ts";
import type { ParsedFinding } from "../agent/guards.ts";
import type { AgentOutcome } from "../agent/clinical-output-agent.ts";
import type { ReportDocument } from "../reports/build.ts";
import type { OrgScope, Queryable } from "./pool.ts";

/**
 * Every statement the application runs, in one file.
 *
 * Functions that take an `OrgScope` can only be called inside a transaction
 * whose tenant has already been pinned — the type says so, and row-level
 * security enforces it. Functions that take a plain `Queryable` are the
 * unscoped ones, and each is here because it must run before a tenant exists.
 */

/* ============================================================ identity == */

export interface RegisteredOrg {
  organizationId: string;
  userId: string;
  roleKey: string;
}

export async function registerOrganization(
  tx: Queryable,
  input: { orgName: string; orgSlug: string; email: string; fullName: string | null; passwordHash: string; passwordSalt: string },
): Promise<RegisteredOrg> {
  const { rows } = await tx.query<{ organization_id: string; user_id: string; role_key: string }>(
    `SELECT * FROM register_organization($1, $2, $3, $4, $5, $6)`,
    [input.orgName, input.orgSlug, input.email, input.fullName, input.passwordHash, input.passwordSalt],
  );
  const r = rows[0];
  if (!r) throw new Error("register_organization returned no row");
  return { organizationId: r.organization_id, userId: r.user_id, roleKey: r.role_key };
}

export interface UserCredentials {
  id: string;
  email: string;
  passwordHash: string | null;
  passwordSalt: string | null;
  status: string;
}

export async function findUserByEmail(tx: Queryable, email: string): Promise<UserCredentials | null> {
  // Through find_user_credentials, not a direct read. users has no tenant
  // column to write a policy against — one person can belong to several
  // organizations — so the audit found the application role able to read every
  // address in the table. The function answers the one question sign-in asks:
  // the credentials for a single address. The table itself is now closed to
  // this role entirely.
  const { rows } = await tx.query<{
    id: string; email: string; password_hash: string | null; password_salt: string | null; status: string;
  }>(`SELECT * FROM find_user_credentials($1)`, [email]);
  const r = rows[0];
  return r
    ? { id: r.id, email: r.email, passwordHash: r.password_hash, passwordSalt: r.password_salt, status: r.status }
    : null;
}

/** Stamps a successful sign-in. The other half of the users-table closure. */
export async function recordUserLogin(tx: Queryable, userId: string): Promise<void> {
  await tx.query(`SELECT record_user_login($1)`, [userId]);
}

export async function membershipsForUser(
  tx: Queryable,
  userId: string,
): Promise<{ organizationId: string; slug: string; roleKey: string }[]> {
  // Through list_memberships, not a direct read: organization_memberships is
  // tenant-scoped, and at sign-in there is no tenant yet — which is precisely
  // the question being asked. The function filters on the user id the caller
  // has already authenticated, so it widens nothing else.
  const { rows } = await tx.query<{ organization_id: string; slug: string; role_key: string }>(
    `SELECT * FROM list_memberships($1)`,
    [userId],
  );
  return rows.map((r) => ({ organizationId: r.organization_id, slug: r.slug, roleKey: r.role_key }));
}

export async function createSession(
  tx: Queryable,
  input: { userId: string; organizationId: string; tokenHash: string; expiresAt: Date },
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO sessions (user_id, organization_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [input.userId, input.organizationId, input.tokenHash, input.expiresAt],
  );
  return (rows[0] as { id: string }).id;
}

export interface ResolvedPrincipal {
  /** Agent ids this credential may run. Null means every agent. */
  agentScope?: string[] | null;
  sessionId: string | null;
  apiKeyId: string | null;
  userId: string | null;
  email: string | null;
  organizationId: string;
  organizationSlug: string;
  roleKey: string;
  permissions: string[];
  /** Only set for API keys, so the caller can compare in constant time. */
  tokenHash?: string;
}

export async function resolveSession(tx: Queryable, tokenHash: string): Promise<ResolvedPrincipal | null> {
  const { rows } = await tx.query<{
    session_id: string; user_id: string; email: string; organization_id: string;
    organization_slug: string; role_key: string; permissions: string[];
  }>(`SELECT * FROM resolve_session($1)`, [tokenHash]);
  const r = rows[0];
  if (!r) return null;
  return {
    sessionId: r.session_id,
    apiKeyId: null,
    userId: r.user_id,
    email: r.email,
    organizationId: r.organization_id,
    organizationSlug: r.organization_slug,
    roleKey: r.role_key,
    permissions: r.permissions,
  };
}

export async function resolveApiKey(tx: Queryable, prefix: string): Promise<ResolvedPrincipal | null> {
  const { rows } = await tx.query<{
    api_key_id: string; token_hash: string; organization_id: string;
    organization_slug: string; role_key: string; permissions: string[];
    agent_scope: string[] | null;
  }>(`SELECT * FROM resolve_api_key($1)`, [prefix]);
  const r = rows[0];
  if (!r) return null;
  return {
    sessionId: null,
    apiKeyId: r.api_key_id,
    userId: null,
    email: null,
    organizationId: r.organization_id,
    organizationSlug: r.organization_slug,
    roleKey: r.role_key,
    permissions: r.permissions,
    tokenHash: r.token_hash,
    agentScope: r.agent_scope,
  };
}

export async function touchSession(tx: Queryable, sessionId: string): Promise<void> {
  await tx.query(`UPDATE sessions SET last_seen_at = now() WHERE id = $1`, [sessionId]);
}

export async function revokeSession(tx: Queryable, sessionId: string): Promise<void> {
  await tx.query(`UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [sessionId]);
}

export async function touchApiKey(tx: Queryable, apiKeyId: string): Promise<void> {
  await tx.query(`UPDATE api_keys SET last_used_at = now() WHERE id = $1`, [apiKeyId]);
}

/* ============================================================ api keys == */

export interface ApiKeyRow {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  expiresAt: string | null;
  /** Agent ids this key may run. Null means every agent. */
  agentScope: string[] | null;
}

export async function listApiKeys(tx: OrgScope): Promise<ApiKeyRow[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT id, name, prefix, created_at, last_used_at, revoked_at, expires_at, agent_scope
       FROM api_keys ORDER BY created_at DESC`,
  );
  return rows.map((r) => ({
    id: r["id"] as string,
    name: r["name"] as string,
    prefix: r["prefix"] as string,
    createdAt: iso(r["created_at"] as string | null),
    lastUsedAt: r["last_used_at"] ? iso(r["last_used_at"] as string) : null,
    revokedAt: r["revoked_at"] ? iso(r["revoked_at"] as string) : null,
    expiresAt: r["expires_at"] ? iso(r["expires_at"] as string) : null,
    agentScope: (r["agent_scope"] as string[] | null) ?? null,
  }));
}

export async function createApiKey(
  tx: OrgScope,
  input: {
    name: string; prefix: string; tokenHash: string; createdBy: string | null;
    /** Agent ids this key may run. Null means every agent. */
    agentScope?: readonly string[] | null;
  },
): Promise<ApiKeyRow> {
  const scope = input.agentScope && input.agentScope.length > 0 ? [...input.agentScope] : null;
  const { rows } = await tx.query<Record<string, unknown>>(
    `INSERT INTO api_keys (organization_id, created_by, name, prefix, token_hash, agent_scope)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, name, prefix, created_at, last_used_at, revoked_at, expires_at, agent_scope`,
    [tx.organizationId, input.createdBy, input.name, input.prefix, input.tokenHash, scope],
  );
  const r = rows[0] as Record<string, unknown>;
  return {
    id: r["id"] as string,
    name: r["name"] as string,
    prefix: r["prefix"] as string,
    createdAt: iso(r["created_at"] as string | null),
    lastUsedAt: null,
    revokedAt: null,
    expiresAt: null,
    agentScope: (r["agent_scope"] as string[] | null) ?? null,
  };
}

export async function revokeApiKey(tx: OrgScope, id: string): Promise<boolean> {
  const { rowCount } = await tx.query(
    `UPDATE api_keys SET revoked_at = now(), updated_at = now() WHERE id = $1 AND revoked_at IS NULL`,
    [id],
  );
  return rowCount > 0;
}

/* =========================================================== rubrics == */

export async function upsertRubricVersion(
  tx: Queryable,
  input: { key: string; name: string; description: string; version: number; definition: unknown; contentHash: string },
): Promise<string> {
  const { rows: rubricRows } = await tx.query<{ id: string }>(
    `INSERT INTO rubrics (key, name, description) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, updated_at = now()
     RETURNING id`,
    [input.key, input.name, input.description],
  );
  const rubricId = (rubricRows[0] as { id: string }).id;

  const { rows } = await tx.query<{ id: string; content_hash: string }>(
    `INSERT INTO rubric_versions (rubric_id, version, definition, content_hash, published_at)
     VALUES ($1, $2, $3::jsonb, $4, now())
     ON CONFLICT (rubric_id, version) DO UPDATE SET rubric_id = EXCLUDED.rubric_id
     RETURNING id, content_hash`,
    [rubricId, input.version, JSON.stringify(input.definition), input.contentHash],
  );
  const r = rows[0] as { id: string; content_hash: string };
  if (r.content_hash !== input.contentHash) {
    // A published version is immutable; changing it would silently alter the
    // meaning of every score already recorded against it.
    throw new Error(
      `Rubric ${input.key} v${input.version} is already published with a different definition ` +
        `(stored ${r.content_hash.slice(0, 12)}, local ${input.contentHash.slice(0, 12)}). Publish a new version.`,
    );
  }
  return r.id;
}

export async function findRubricVersion(
  tx: Queryable,
  key: string,
  version: number,
): Promise<{ id: string; contentHash: string } | null> {
  const { rows } = await tx.query<{ id: string; content_hash: string }>(
    `SELECT v.id, v.content_hash FROM rubric_versions v
       JOIN rubrics r ON r.id = v.rubric_id
      WHERE r.key = $1 AND v.version = $2`,
    [key, version],
  );
  const r = rows[0];
  return r ? { id: r.id, contentHash: r.content_hash } : null;
}

export interface ModelProfileRow {
  id: string;
  provider: string;
  model: string;
  displayName: string;
  inputMillicentsPerMTok: number | null;
  outputMillicentsPerMTok: number | null;
}

export async function findModelProfile(
  tx: Queryable,
  provider: string,
  model: string,
): Promise<ModelProfileRow | null> {
  const { rows } = await tx.query<{
    id: string; provider: string; model: string; display_name: string;
    input_millicents_per_mtok: number | null; output_millicents_per_mtok: number | null;
  }>(
    `SELECT id, provider, model, display_name, input_millicents_per_mtok, output_millicents_per_mtok
       FROM model_profiles WHERE provider = $1 AND model = $2 AND active`,
    [provider, model],
  );
  const r = rows[0];
  return r
    ? {
        id: r.id,
        provider: r.provider,
        model: r.model,
        displayName: r.display_name,
        inputMillicentsPerMTok: r.input_millicents_per_mtok,
        outputMillicentsPerMTok: r.output_millicents_per_mtok,
      }
    : null;
}

/** For a NOT NULL timestamp column. Passing a null here yields the string
 *  "null", which is why the nullable form below exists. */
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

/** For a nullable timestamp column: null stays null rather than becoming the
 *  four characters n-u-l-l, which is what a customer would otherwise be
 *  served for a date that has not happened yet. */
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

/* ======================================================= evaluations == */

export interface NewEvaluationItem {
  ordinal: number;
  prompt: string | null;
  output: string;
  selfReportedConfidence: number | null;
  expectedReference: string | null;
  /** The customer's own outcome label. The only admissible calibration truth. */
  groundTruthCorrect: boolean | null;
}

export interface NewEvaluationReference {
  label: string;
  citation: string | null;
  content: string | null;
}

export interface CreateEvaluationInput {
  title: string;
  systemUnderTest: string;
  taskContext: string;
  rubricVersionId: string;
  modelProfileId: string;
  idempotencyKey: string | null;
  items: readonly NewEvaluationItem[];
  references: readonly NewEvaluationReference[];
  createdByUserId: string | null;
  createdByApiKeyId: string | null;
  /** The deployment default, used when the organization has set no policy. */
  retentionDefaultDays: number;
  /**
   * Agents this submission runs, fixed here from the key that made it.
   *
   * Written down rather than read from the key at run time: the worker runs
   * later with no principal, and re-reading the key would mean revoking or
   * re-scoping it afterwards retroactively changed what an already accepted
   * submission does.
   */
  agentScope?: readonly string[] | null;
}

export interface EvaluationRow {
  id: string;
  organizationId: string;
  title: string;
  systemUnderTest: string;
  taskContext: string;
  status: string;
  failureReason: string | null;
  rubricVersionId: string;
  modelProfileId: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  /** Agents this submission runs. Null means every agent. */
  agentScope: string[] | null;
}

/**
 * Creates the request, its outputs, its references and its job in one
 * transaction. The job in particular: enqueueing it here rather than after the
 * commit is what makes it impossible for an evaluation to exist that nothing
 * will ever pick up.
 */
export async function createEvaluation(tx: OrgScope, input: CreateEvaluationInput): Promise<EvaluationRow> {
  const { rows } = await tx.query<Record<string, unknown>>(
    // retention_until is set here, from the organization's own policy or the
    // deployment default, rather than computed at sweep time. Writing it down
    // at submission means a later change to the policy does not silently
    // shorten the retention of data already held under the old one.
    `INSERT INTO evaluation_requests
       (organization_id, created_by_user_id, created_by_api_key_id, idempotency_key,
        title, system_under_test, task_context, rubric_version_id, model_profile_id, status,
        retention_until, agent_scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'queued',
             now() + make_interval(days => COALESCE(
               (SELECT o.retention_days FROM organizations o WHERE o.id = $1), $10)),
             $11)
     RETURNING *`,
    [
      tx.organizationId, input.createdByUserId, input.createdByApiKeyId, input.idempotencyKey,
      input.title, input.systemUnderTest, input.taskContext, input.rubricVersionId, input.modelProfileId,
      input.retentionDefaultDays,
      input.agentScope && input.agentScope.length > 0 ? [...input.agentScope] : null,
    ],
  );
  const row = rows[0] as Record<string, unknown>;
  const id = row["id"] as string;

  for (const item of input.items) {
    await tx.query(
      `INSERT INTO evaluation_items
         (evaluation_request_id, organization_id, ordinal, prompt, output,
          self_reported_confidence, expected_reference, ground_truth_correct)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, tx.organizationId, item.ordinal, item.prompt, item.output,
       item.selfReportedConfidence, item.expectedReference, item.groundTruthCorrect],
    );
  }

  for (const ref of input.references) {
    await tx.query(
      `INSERT INTO evaluation_references (evaluation_request_id, organization_id, label, citation, content)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, tx.organizationId, ref.label, ref.citation, ref.content],
    );
  }

  await enqueueJob(tx, { evaluationRequestId: id, kind: "evaluate", dedupeKey: `evaluate:${id}` });

  return toEvaluationRow(row);
}

export async function findEvaluationByIdempotencyKey(tx: OrgScope, key: string): Promise<EvaluationRow | null> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM evaluation_requests WHERE idempotency_key = $1`,
    [key],
  );
  return rows[0] ? toEvaluationRow(rows[0]) : null;
}

export async function findEvaluation(tx: OrgScope, id: string): Promise<EvaluationRow | null> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM evaluation_requests WHERE id = $1`,
    [id],
  );
  return rows[0] ? toEvaluationRow(rows[0]) : null;
}

/**
 * Reads an evaluation and holds the row until the transaction ends.
 *
 * Cancellation and the worker both decide what to do based on the status they
 * read, and both then write. Without a lock those two decisions interleave:
 * the audit reproduced a cancel returning 200 while a worker, having read
 * `queued` a moment earlier, went on to call the provider and complete the
 * evaluation. The customer is billed for an evaluation they cancelled, and the
 * row ends up `completed` with a cancellation in the audit log.
 *
 * Taking the same row lock on both paths makes one of them wait for the other,
 * so whichever arrives second sees the first one's decision.
 */
export async function findEvaluationForUpdate(tx: OrgScope, id: string): Promise<EvaluationRow | null> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM evaluation_requests WHERE id = $1 FOR UPDATE`,
    [id],
  );
  return rows[0] ? toEvaluationRow(rows[0]) : null;
}

/** Whether a worker currently holds a job for this evaluation. */
export async function hasRunningJob(tx: OrgScope, evaluationId: string): Promise<boolean> {
  const { rows } = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM evaluation_jobs
      WHERE evaluation_request_id = $1 AND state = 'processing'`,
    [evaluationId],
  );
  return Number.parseInt((rows[0] as { n: string }).n, 10) > 0;
}

export async function listEvaluations(
  tx: OrgScope,
  opts: { limit: number; offset: number; status?: string | null },
): Promise<{ rows: EvaluationRow[]; total: number }> {
  const where = opts.status ? `WHERE status = $3` : ``;
  const params: unknown[] = [opts.limit, opts.offset];
  if (opts.status) params.push(opts.status);

  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM evaluation_requests ${where} ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
    params,
  );
  const { rows: countRows } = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM evaluation_requests ${opts.status ? "WHERE status = $1" : ""}`,
    opts.status ? [opts.status] : [],
  );
  return {
    rows: rows.map(toEvaluationRow),
    total: Number.parseInt((countRows[0] as { n: string }).n, 10),
  };
}

export async function loadEvaluationItems(tx: OrgScope, evaluationId: string) {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT id, ordinal, prompt, output, self_reported_confidence, expected_reference,
            ground_truth_correct
       FROM evaluation_items WHERE evaluation_request_id = $1 ORDER BY ordinal`,
    [evaluationId],
  );
  return rows.map((r) => ({
    id: r["id"] as string,
    ordinal: r["ordinal"] as number,
    prompt: (r["prompt"] as string | null) ?? null,
    output: r["output"] as string,
    selfReportedConfidence: (r["self_reported_confidence"] as number | null) ?? null,
    expectedReference: (r["expected_reference"] as string | null) ?? null,
    groundTruthCorrect: (r["ground_truth_correct"] as boolean | null) ?? null,
  }));
}

export async function loadEvaluationReferences(tx: OrgScope, evaluationId: string) {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT id, label, citation, content FROM evaluation_references
      WHERE evaluation_request_id = $1 ORDER BY created_at`,
    [evaluationId],
  );
  return rows.map((r) => ({
    id: r["id"] as string,
    label: r["label"] as string,
    citation: (r["citation"] as string | null) ?? null,
    content: (r["content"] as string | null) ?? null,
  }));
}

export async function setEvaluationStatus(
  tx: OrgScope,
  id: string,
  status: "queued" | "running" | "completed" | "failed" | "cancelled",
  failureReason: string | null = null,
): Promise<void> {
  await tx.query(
    `UPDATE evaluation_requests
        SET status = $2, failure_reason = $3, updated_at = now(),
            completed_at = CASE WHEN $2 IN ('completed','failed','cancelled') THEN now() ELSE completed_at END
      WHERE id = $1`,
    [id, status, failureReason],
  );
}

/* ============================================================== jobs == */

export interface ClaimedJob {
  id: string;
  evaluationRequestId: string;
  organizationId: string;
  kind: string;
  attempts: number;
  maxAttempts: number;
}

export async function enqueueJob(
  tx: OrgScope,
  input: { evaluationRequestId: string; kind: string; dedupeKey: string; runAfter?: Date },
): Promise<string | null> {
  // ON CONFLICT DO NOTHING on dedupe_key: enqueueing the same unit of work
  // twice is a no-op, which is what makes the submit endpoint safe to retry.
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO evaluation_jobs (evaluation_request_id, organization_id, kind, dedupe_key, run_after)
     VALUES ($1, $2, $3, $4, COALESCE($5, now()))
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id`,
    [input.evaluationRequestId, tx.organizationId, input.kind, input.dedupeKey, input.runAfter ?? null],
  );
  return rows[0]?.id ?? null;
}

/** Unscoped on purpose: claiming is the one operation that looks across
 *  tenants, and it runs through the single SECURITY DEFINER function. */
export async function claimJob(tx: Queryable, worker: string, staleSeconds: number): Promise<ClaimedJob | null> {
  const { rows } = await tx.query<{
    id: string; evaluation_request_id: string; organization_id: string;
    kind: string; attempts: number; max_attempts: number;
  }>(`SELECT * FROM claim_evaluation_job($1, $2)`, [worker, staleSeconds]);
  const r = rows[0];
  return r
    ? {
        id: r.id,
        evaluationRequestId: r.evaluation_request_id,
        organizationId: r.organization_id,
        kind: r.kind,
        attempts: r.attempts,
        maxAttempts: r.max_attempts,
      }
    : null;
}

export async function completeJob(tx: OrgScope, jobId: string): Promise<void> {
  await tx.query(
    `UPDATE evaluation_jobs
        SET state = 'completed', finished_at = now(), updated_at = now(), locked_at = NULL, locked_by = NULL
      WHERE id = $1`,
    [jobId],
  );
}

/** Retries with exponential backoff until max_attempts, then 'dead'. A dead
 *  job is never silently dropped: the evaluation is marked failed too. */
export async function failJob(
  tx: OrgScope,
  job: ClaimedJob,
  error: string,
): Promise<{ state: "pending" | "dead"; runAfter: Date | null }> {
  const exhausted = job.attempts >= job.maxAttempts;
  if (exhausted) {
    await tx.query(
      `UPDATE evaluation_jobs
          SET state = 'dead', last_error = $2, finished_at = now(), updated_at = now(),
              locked_at = NULL, locked_by = NULL
        WHERE id = $1`,
      [job.id, error.slice(0, 4000)],
    );
    return { state: "dead", runAfter: null };
  }
  const backoffSeconds = 5 * 2 ** (job.attempts - 1);
  const runAfter = new Date(Date.now() + backoffSeconds * 1000);
  await tx.query(
    `UPDATE evaluation_jobs
        SET state = 'pending', last_error = $2, run_after = $3, updated_at = now(),
            locked_at = NULL, locked_by = NULL
      WHERE id = $1`,
    [job.id, error.slice(0, 4000), runAfter],
  );
  return { state: "pending", runAfter };
}

export async function jobStats(tx: Queryable): Promise<Record<string, number>> {
  const { rows } = await tx.query<{ state: string; n: string }>(
    `SELECT state, count(*)::text AS n FROM evaluation_jobs GROUP BY state`,
  );
  const out: Record<string, number> = { pending: 0, processing: 0, completed: 0, failed: 0, dead: 0 };
  for (const r of rows) out[r.state] = Number.parseInt(r.n, 10);
  return out;
}

/* ============================================================ results == */

export async function saveResult(
  tx: OrgScope,
  evaluationId: string,
  rubricVersionId: string,
  outcome: AgentOutcome,
  referenceIdByLabel: ReadonlyMap<string, string>,
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO evaluation_results
       (evaluation_request_id, organization_id, rubric_version_id, overall_score, overall_band,
        overall_calculable, overall_withheld_reason, requires_human_review, human_review_reasons,
        evaluator_provider, evaluator_model, evaluator_model_version, agent_version,
        input_tokens, output_tokens, cost_millicents, execution_mode)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING id`,
    [
      evaluationId, tx.organizationId, rubricVersionId,
      outcome.overall.score, outcome.overall.band, outcome.overall.calculable, outcome.overall.withheldReason,
      outcome.escalation.required, JSON.stringify(outcome.escalation.reasons),
      outcome.provider, outcome.model, outcome.modelVersion, outcome.agentVersion,
      outcome.usage.inputTokens, outcome.usage.outputTokens, outcome.costMillicents,
      // Recorded from the outcome, never from configuration: a row has to say
      // how it was actually produced.
      outcome.executionMode,
    ],
  );
  const resultId = (rows[0] as { id: string }).id;

  for (const d of outcome.dimensionScores) {
    await tx.query(
      `INSERT INTO evaluation_dimension_scores
         (evaluation_result_id, organization_id, dimension, measurable, not_measurable_reason,
          score, weight, confidence, rationale, execution_mode)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [resultId, tx.organizationId, d.dimension, d.measurable, d.notMeasurableReason,
       d.score, d.weight, d.confidence, d.rationale,
       // Per dimension, because one run mixes the modes: a mock's invented
       // number and calibration's arithmetic cannot share a label.
       d.executionMode],
    );
  }

  for (const f of outcome.findings) {
    const { rows: fr } = await tx.query<{ id: string }>(
      `INSERT INTO evaluation_findings
         (evaluation_result_id, organization_id, evaluation_item_id, dimension, severity,
          summary, detail, quote, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [resultId, tx.organizationId, f.itemId, f.dimension, f.severity, f.summary, f.detail, f.quote, f.source],
    );
    const findingId = (fr[0] as { id: string }).id;
    const refId =
      f.evidence.kind === "supplied-reference" && f.evidence.referenceId
        ? (referenceIdByLabel.get(f.evidence.referenceId) ?? f.evidence.referenceId)
        : null;
    await tx.query(
      `INSERT INTO evaluation_evidence (finding_id, organization_id, kind, reference_id, locator, note)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [findingId, tx.organizationId, f.evidence.kind, refId, f.evidence.locator, f.evidence.note],
    );
  }

  return resultId;
}

export async function findResult(tx: OrgScope, evaluationId: string) {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM evaluation_results WHERE evaluation_request_id = $1`,
    [evaluationId],
  );
  const r = rows[0];
  if (!r) return null;

  const { rows: dims } = await tx.query<Record<string, unknown>>(
    `SELECT dimension, measurable, not_measurable_reason, score, weight, confidence, rationale,
            execution_mode
       FROM evaluation_dimension_scores WHERE evaluation_result_id = $1 ORDER BY weight DESC, dimension`,
    [r["id"]],
  );
  const { rows: finds } = await tx.query<Record<string, unknown>>(
    `SELECT f.id, f.dimension, f.severity, f.summary, f.detail, f.quote, f.source,
            f.verified_at, e.kind AS evidence_kind, e.locator AS evidence_locator, e.note AS evidence_note
       FROM evaluation_findings f
       LEFT JOIN evaluation_evidence e ON e.finding_id = f.id
      WHERE f.evaluation_result_id = $1
      ORDER BY CASE f.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2
                               WHEN 'low' THEN 3 ELSE 4 END, f.created_at`,
    [r["id"]],
  );

  return {
    id: r["id"] as string,
    overallScore: (r["overall_score"] as number | null) ?? null,
    overallBand: (r["overall_band"] as string | null) ?? null,
    overallCalculable: r["overall_calculable"] as boolean,
    overallWithheldReason: (r["overall_withheld_reason"] as string | null) ?? null,
    requiresHumanReview: r["requires_human_review"] as boolean,
    humanReviewReasons: (r["human_review_reasons"] as string[]) ?? [],
    executionMode: r["execution_mode"] as "mock" | "deterministic" | "real_provider",
    evaluatorProvider: r["evaluator_provider"] as string,
    evaluatorModel: r["evaluator_model"] as string,
    evaluatorModelVersion: (r["evaluator_model_version"] as string | null) ?? null,
    agentVersion: r["agent_version"] as string,
    inputTokens: (r["input_tokens"] as number | null) ?? null,
    outputTokens: (r["output_tokens"] as number | null) ?? null,
    costMillicents: (r["cost_millicents"] as number | null) ?? null,
    createdAt: iso(r["created_at"]),
    dimensions: dims.map((d) => ({
      dimension: d["dimension"] as string,
      measurable: d["measurable"] as boolean,
      notMeasurableReason: (d["not_measurable_reason"] as string | null) ?? null,
      score: (d["score"] as number | null) ?? null,
      weight: d["weight"] as number,
      confidence: (d["confidence"] as number | null) ?? null,
      rationale: d["rationale"] as string,
    })),
    findings: finds.map((f) => ({
      id: f["id"] as string,
      dimension: f["dimension"] as string,
      severity: f["severity"] as string,
      summary: f["summary"] as string,
      detail: f["detail"] as string,
      quote: (f["quote"] as string | null) ?? null,
      source: f["source"] as string,
      verified: f["verified_at"] !== null && f["verified_at"] !== undefined,
      evidence: {
        kind: (f["evidence_kind"] as string | null) ?? "absent",
        locator: (f["evidence_locator"] as string | null) ?? null,
        note: (f["evidence_note"] as string | null) ?? "",
      },
    })),
  };
}

/**
 * Stores a report as a new version.
 *
 * Reports used to be upserted, so regenerating one destroyed the document a
 * customer had already been sent. Now the current report is superseded and a
 * new version is appended, which is what makes a quoted reference reliable:
 * the reader gets the report they were given, not today's rendering of the
 * same evaluation.
 */
export async function saveReport(
  tx: OrgScope,
  evaluationId: string,
  doc: ReportDocument,
  renderedText: string,
): Promise<number> {
  await tx.query(`SELECT supersede_reports($1)`, [evaluationId]);
  const { rows } = await tx.query<{ version: number }>(
    `INSERT INTO evaluation_reports
       (evaluation_request_id, organization_id, format_version, document, rendered_text, report_id, version)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6,
             COALESCE((SELECT max(version) + 1 FROM evaluation_reports WHERE evaluation_request_id = $1), 1))
     RETURNING version`,
    [evaluationId, tx.organizationId, doc.formatVersion, JSON.stringify(doc), renderedText, doc.reportId],
  );
  return (rows[0] as { version: number }).version;
}

/** The current report: the version that has not been superseded. */
export async function findReport(tx: OrgScope, evaluationId: string) {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT format_version, document, rendered_text, generated_at, version, report_id
       FROM evaluation_reports
      WHERE evaluation_request_id = $1 AND superseded_at IS NULL`,
    [evaluationId],
  );
  const r = rows[0];
  return r
    ? {
        formatVersion: r["format_version"] as string,
        document: r["document"] as ReportDocument,
        renderedText: r["rendered_text"] as string,
        generatedAt: iso(r["generated_at"]),
        version: r["version"] as number,
        reportId: r["report_id"] as string,
      }
    : null;
}

/* ============================================================= audit == */

export interface AuditInput {
  actorType: "user" | "api_key" | "system";
  actorId: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  outcome: "allowed" | "denied" | "error";
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

export async function recordAudit(tx: OrgScope, input: AuditInput): Promise<void> {
  await tx.query(
    `INSERT INTO audit_events
       (organization_id, actor_type, actor_id, action, target_type, target_id, outcome, reason, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
    [
      tx.organizationId, input.actorType, input.actorId, input.action,
      input.targetType ?? null, input.targetId ?? null, input.outcome,
      input.reason ?? null, JSON.stringify(input.metadata ?? {}),
    ],
  );
}

export async function auditFromPrincipal(
  tx: OrgScope,
  principal: Principal,
  input: Omit<AuditInput, "actorType" | "actorId">,
): Promise<void> {
  await recordAudit(tx, { ...input, actorType: principal.actorType, actorId: principal.actorId });
}

export async function listAudit(tx: OrgScope, limit: number) {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT id, actor_type, actor_id, action, target_type, target_id, outcome, reason, created_at
       FROM audit_events ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
  return rows.map((r) => ({
    id: String(r["id"]),
    actorType: r["actor_type"] as string,
    actorId: (r["actor_id"] as string | null) ?? null,
    action: r["action"] as string,
    targetType: (r["target_type"] as string | null) ?? null,
    targetId: (r["target_id"] as string | null) ?? null,
    outcome: r["outcome"] as string,
    reason: (r["reason"] as string | null) ?? null,
    createdAt: iso(r["created_at"]),
  }));
}

function toEvaluationRow(r: Record<string, unknown>): EvaluationRow {
  return {
    id: r["id"] as string,
    organizationId: r["organization_id"] as string,
    title: r["title"] as string,
    systemUnderTest: r["system_under_test"] as string,
    taskContext: r["task_context"] as string,
    status: r["status"] as string,
    failureReason: (r["failure_reason"] as string | null) ?? null,
    rubricVersionId: r["rubric_version_id"] as string,
    modelProfileId: r["model_profile_id"] as string,
    createdAt: iso(r["created_at"]),
    updatedAt: iso(r["updated_at"]),
    completedAt: r["completed_at"] ? iso(r["completed_at"]) : null,
    agentScope: (r["agent_scope"] as string[] | null) ?? null,
  };
}

// Referenced by saveResult's signature; kept exported for the worker's use.
export type { DimensionScore, ParsedFinding };

// --------------------------------------------------------------- spending --

export interface SpendToday {
  /** Provider cost already recorded for this organization today, in millicents. */
  spentMillicents: number;
  /** The organization's own ceiling, or null when it uses the default. */
  limitMillicents: number | null;
}

/**
 * Today's provider spend for the organization in scope, and its ceiling.
 *
 * Cost was recorded from the first evaluation and never once consulted. The
 * only thing in front of the bill was a per-evaluation estimate, so a
 * submission loop — or any evaluation whose actual token count ran well past
 * the forecast — had nothing to stop it.
 *
 * Both reads are tenant-scoped, so this is spend for the caller's organization
 * and no one else's. The window is the UTC day, which is the same window the
 * column comment documents and the same one a customer can reconcile against.
 */
export async function spendToday(tx: OrgScope): Promise<SpendToday> {
  const { rows } = await tx.query<{ spent: string | null; limit: string | null }>(
    `SELECT
       (SELECT COALESCE(sum(cost_millicents), 0)::text
          FROM (
            -- Scored results, plus spend on attempts that produced nothing.
            -- Leaving the second term out made the ceiling read a figure
            -- lower than the bill, which is the only direction that matters.
            SELECT cost_millicents, created_at FROM evaluation_results
            UNION ALL
            SELECT wasted_cost_millicents, created_at FROM evaluation_requests
          ) AS all_spend
         WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC')) AS spent,
       (SELECT daily_spend_limit_millicents::text FROM organizations LIMIT 1) AS limit`,
  );
  const r = rows[0];
  return {
    spentMillicents: Number.parseInt(r?.spent ?? "0", 10),
    limitMillicents: r?.limit == null ? null : Number.parseInt(r.limit, 10),
  };
}

/**
 * Adds provider spend that produced no scored result to this request's tally.
 *
 * Additive rather than assigning: a job may be retried, so the second attempt
 * must not erase what the first one cost. Called from the worker's failure
 * path and from the success path when earlier attempts were billed.
 */
export async function addWastedSpend(tx: OrgScope, evaluationId: string, millicents: number): Promise<void> {
  if (millicents <= 0) return;
  await tx.query(
    `UPDATE evaluation_requests
        SET wasted_cost_millicents = wasted_cost_millicents + $2, updated_at = now()
      WHERE id = $1`,
    [evaluationId, millicents],
  );
}

/** Every version of an evaluation's report, newest first. */
export async function listReportVersions(
  tx: OrgScope,
  evaluationId: string,
): Promise<{ version: number; reportId: string; formatVersion: string; generatedAt: string; supersededAt: string | null }[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT version, report_id, format_version, generated_at, superseded_at
       FROM evaluation_reports WHERE evaluation_request_id = $1
      ORDER BY version DESC`,
    [evaluationId],
  );
  return rows.map((r) => ({
    version: r["version"] as number,
    reportId: r["report_id"] as string,
    formatVersion: r["format_version"] as string,
    generatedAt: iso(r["generated_at"]) as string,
    supersededAt: isoOrNull(r["superseded_at"]),
  }));
}

/** One specific version, for a customer holding an older reference. */
export async function findReportVersion(tx: OrgScope, evaluationId: string, version: number) {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT format_version, document, rendered_text, generated_at, version, report_id
       FROM evaluation_reports WHERE evaluation_request_id = $1 AND version = $2`,
    [evaluationId, version],
  );
  const r = rows[0];
  return r
    ? {
        formatVersion: r["format_version"] as string,
        document: r["document"] as ReportDocument,
        renderedText: r["rendered_text"] as string,
        generatedAt: iso(r["generated_at"]) as string,
        version: r["version"] as number,
        reportId: r["report_id"] as string,
      }
    : null;
}

export interface UsageSummary {
  total: number;
  byStatus: Record<string, number>;
  /** Submitted today, UTC — the same window the spend ceiling uses. */
  submittedToday: number;
  lastSubmittedAt: string | null;
}

/** Counts for the organization in scope. Tenant-scoped like everything else. */
export async function usageSummary(tx: OrgScope): Promise<UsageSummary> {
  const { rows } = await tx.query<{ status: string; n: string; today: string; last: unknown }>(
    `SELECT status,
            count(*)::text AS n,
            count(*) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC'))::text AS today,
            max(created_at) AS last
       FROM evaluation_requests
      GROUP BY status`,
  );
  const byStatus: Record<string, number> = {};
  let total = 0;
  let submittedToday = 0;
  let last: string | null = null;
  for (const r of rows) {
    const n = Number.parseInt(r.n, 10);
    byStatus[r.status] = n;
    total += n;
    submittedToday += Number.parseInt(r.today, 10);
    const at = isoOrNull(r.last);
    if (at !== null && (last === null || at > last)) last = at;
  }
  return { total, byStatus, submittedToday, lastSubmittedAt: last };
}

/* ======================================================= erasure ====== */

export interface ErasureOutcome {
  erased: boolean;
  items: number;
  references: number;
  reports: number;
}

/**
 * Erases an evaluation's content, keeping the tombstone.
 *
 * Through `erase_evaluation_content`, which runs as the owner because it has
 * to reach `evaluation_reports` — append-only to this role by design. The
 * organization is passed explicitly and checked inside the function: row-level
 * security does not constrain a definer function, so without that check it
 * would erase any evaluation in the deployment for a caller that knew an id.
 */
export async function eraseEvaluationContent(
  tx: OrgScope,
  evaluationId: string,
  reason: "customer-request" | "retention-policy",
): Promise<ErasureOutcome> {
  const { rows } = await tx.query<{ erased: boolean; items: number; references_: number; reports: number }>(
    `SELECT * FROM erase_evaluation_content($1, $2, $3)`,
    [evaluationId, tx.organizationId, reason],
  );
  const r = rows[0] as { erased: boolean; items: number; references_: number; reports: number };
  return { erased: r.erased, items: r.items, references: r.references_, reports: r.reports };
}

/** Evaluations whose retention window has passed, oldest first. */
export async function expiredEvaluations(
  tx: Queryable,
  limit: number,
): Promise<{ id: string; organizationId: string; retentionUntil: string }[]> {
  // Through expired_evaluation_content, not a direct read. This runs with no
  // tenant context — it is a sweep across every organization — and
  // evaluation_requests carries a tenant policy, so a direct SELECT here saw
  // an empty table and the sweep reported success having erased nothing.
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM expired_evaluation_content($1)`,
    [limit],
  );
  return rows.map((r) => ({
    id: r["id"] as string,
    organizationId: r["organization_id"] as string,
    retentionUntil: iso(r["retention_until"]),
  }));
}

/**
 * Gives a retention date to rows submitted before retention existed.
 *
 * Without this they would sit with a NULL retention_until forever and never
 * be swept — a retention policy that silently exempts everything older than
 * itself is not a policy.
 */
export async function backfillRetention(tx: Queryable, defaultDays: number): Promise<number> {
  // Same reason as above: an unscoped UPDATE would match nothing.
  const { rows } = await tx.query<{ backfill_retention_until: number }>(
    `SELECT backfill_retention_until($1)`,
    [defaultDays],
  );
  return (rows[0] as { backfill_retention_until: number }).backfill_retention_until;
}

/* ================================================ expert reviews ====== */

export interface ExpertReviewSummary {
  reviewId: string;
  agreement: string;
  recommendedStatus: string | null;
  comment: string;
  submittedAt: string;
  /** What was verified about the reviewer at the moment they reviewed. */
  reviewerCredentials: { kind: string; issuingBody: string; country: string | null; verifiedAt: string | null }[];
  /**
   * Per-finding verdicts, carrying the finding's own dimension and summary.
   *
   * The id alone is not enough for the report: a report document is built
   * from the agent's outcome, whose findings have no database id yet — ids
   * exist only once persisted, and a review can only arrive afterwards. The
   * dimension and summary are what both sides can see, so they are what the
   * two are matched on.
   */
  findings: {
    findingId: string;
    dimension: string;
    summary: string;
    verdict: string;
    correctedSeverity: string | null;
    comment: string | null;
  }[];
}

/**
 * Expert reviews of one evaluation, for the customer who owns it.
 *
 * Tenant-scoped like everything else here. The reviewer is not named: what a
 * customer needs is what was judged and by someone with what credentials,
 * not which individual clinician. Naming them invites pressure on the
 * reviewer and tells a customer nothing they can act on.
 */
export async function reviewsForEvaluation(
  tx: OrgScope,
  evaluationId: string,
): Promise<ExpertReviewSummary[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT v.id, v.agreement, v.recommended_status, v.comment, v.submitted_at,
            v.credentials_snapshot,
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'findingId', rf.finding_id, 'verdict', rf.verdict,
                        'dimension', ef.dimension, 'summary', ef.summary,
                        'correctedSeverity', rf.corrected_severity, 'comment', rf.comment)
                        ORDER BY rf.created_at)
                        FROM expert_review_findings rf
                        JOIN evaluation_findings ef ON ef.id = rf.finding_id
                       WHERE rf.review_id = v.id), '[]'::jsonb) AS findings
       FROM expert_reviews v
      WHERE v.evaluation_request_id = $1
      ORDER BY v.submitted_at`,
    [evaluationId],
  );
  return rows.map((r) => ({
    reviewId: r["id"] as string,
    agreement: r["agreement"] as string,
    recommendedStatus: (r["recommended_status"] as string | null) ?? null,
    comment: r["comment"] as string,
    submittedAt: iso(r["submitted_at"]),
    reviewerCredentials: (r["credentials_snapshot"] as ExpertReviewSummary["reviewerCredentials"]) ?? [],
    findings: (r["findings"] as ExpertReviewSummary["findings"]) ?? [],
  }));
}
