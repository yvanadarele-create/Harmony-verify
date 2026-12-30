import type { OrgScope, Queryable } from "./pool.ts";
import type { ContentKind, NotChecked, Outcome, Signal, VerificationResult } from "../adam/types.ts";
import type { StatementVerdict } from "../adam/detectors/statement.ts";

/**
 * Every statement Adam runs.
 *
 * Split from repositories.ts because Adam is a separate product with its own
 * two tables, and because a reader asking "what does Adam write" should not
 * have to find it among the evaluation platform's ninety queries.
 *
 * THE LIFECYCLE IS DELIBERATELY TWO TRANSACTIONS, not one. The row is created
 * as `processing`, the detector then runs outside any transaction, and a
 * second transaction completes or fails it. Doing it in one would be shorter
 * and would lose the thing that matters: a detector that throws on a crafted
 * file leaves a row saying so, instead of rolling back and leaving the
 * customer with a 500 and no record that they ever submitted anything.
 */

export type PriceTier = "basic" | "multimedia" | "enterprise";
export type VerificationStatus = "queued" | "processing" | "completed" | "failed";

export interface VerificationRow {
  id: string;
  kind: ContentKind;
  status: VerificationStatus;
  /** Null once retention or a deletion request has erased the content. */
  contentSha256: string | null;
  byteSize: number | null;
  mediaType: string | null;
  originalFilename: string | null;
  pixelWidth: number | null;
  pixelHeight: number | null;
  outcome: Outcome | null;
  /**
   * A statement's answer. Null on media rows, and `outcome` is null on
   * statement rows — the database enforces that one of the two is set, never
   * both (migration 024, `verdict_matches_the_kind`).
   *
   * This was written at completion and never read back for two weeks: the
   * statement endpoint returned prose and no machine-readable answer, so a
   * customer calling the API could not act on it without parsing English.
   */
  statementVerdict: StatementVerdict | null;
  summary: string | null;
  limits: readonly string[];
  notChecked: readonly NotChecked[];
  detectorVersion: string | null;
  failureReason: string | null;
  priceCents: number;
  priceTier: PriceTier;
  paymentState: string;
  /** Which allowance paid for it, once Adam is metered. Null when none did. */
  entitlementId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  retentionUntil: string | null;
  contentDeletedAt: string | null;
  contentDeletedReason: string | null;
}

export interface SignalRow {
  ordinal: number;
  code: string;
  strength: Signal["strength"];
  direction: Signal["direction"];
  summary: string;
  locator: string;
  observed: string | null;
}

export interface CreateVerificationInput {
  kind: ContentKind;
  contentSha256: string | null;
  byteSize: number | null;
  mediaType: string | null;
  originalFilename: string | null;
  pixelWidth: number | null;
  pixelHeight: number | null;
  priceCents: number;
  priceTier: PriceTier;
  idempotencyKey: string | null;
  createdByUserId: string | null;
  createdByApiKeyId: string | null;
  retentionDefaultDays: number;
}

/* ============================================================== writes == */

export async function createVerification(
  tx: OrgScope,
  input: CreateVerificationInput,
): Promise<VerificationRow> {
  const { rows } = await tx.query<Record<string, unknown>>(
    // retention_until is written at submission from the organization's own
    // policy, the same way an evaluation's is, so a later change to the
    // deployment default cannot retroactively shorten what is already held.
    `INSERT INTO adam_verifications
       (organization_id, kind, status, content_sha256, byte_size, media_type, original_filename,
        pixel_width, pixel_height, price_cents, price_tier, idempotency_key,
        created_by_user_id, created_by_api_key_id, retention_until)
     VALUES ($1, $2, 'processing', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
             now() + make_interval(days => COALESCE(
               (SELECT o.retention_days FROM organizations o WHERE o.id = $1), $14)))
     RETURNING *`,
    [
      tx.organizationId, input.kind, input.contentSha256, input.byteSize, input.mediaType,
      input.originalFilename, input.pixelWidth, input.pixelHeight, input.priceCents,
      input.priceTier, input.idempotencyKey, input.createdByUserId, input.createdByApiKeyId,
      input.retentionDefaultDays,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error("adam_verifications insert returned no row");
  return toVerificationRow(row);
}

/**
 * Writes the verdict and its evidence.
 *
 * The signals are inserted in the order the detector reported them, which is
 * strongest first. Ordinal is stored rather than relied upon implicitly:
 * "the third signal" has to mean the same thing on every read, including
 * after a retention sweep has removed some of them.
 */
/**
 * Completes a statement verification.
 *
 * Separate from completeVerification because the two write different
 * columns: a statement has a verdict and no outcome, and the database
 * refuses a row carrying both (see migration 024). One function writing
 * either would have to decide which column to leave null on every call,
 * which is the mistake the constraint exists to catch.
 */
export async function completeStatementVerification(
  tx: OrgScope,
  id: string,
  result: {
    verdict: string;
    summary: string;
    limits: readonly string[];
    notChecked: readonly unknown[];
    signals: readonly {
      code: string; strength: string; direction: string;
      summary: string; locator: string; observed?: string;
    }[];
    detectorVersion: string;
  },
  statementText: string,
  sourceUrl: string | null,
): Promise<void> {
  await tx.query(
    `UPDATE adam_verifications
        SET status = 'completed', statement_verdict = $2, summary = $3,
            limits = $4::jsonb, not_checked = $5::jsonb, detector_version = $6,
            statement_text = $7, source_url = $8,
            completed_at = now(), updated_at = now()
      WHERE id = $1`,
    [
      id, result.verdict, result.summary,
      JSON.stringify(result.limits), JSON.stringify(result.notChecked), result.detectorVersion,
      statementText, sourceUrl,
    ],
  );

  for (const [ordinal, signal] of result.signals.entries()) {
    await tx.query(
      `INSERT INTO adam_signals
         (verification_id, organization_id, ordinal, code, strength, direction, summary, locator, observed)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id, tx.organizationId, ordinal, signal.code, signal.strength,
        signal.direction, signal.summary, signal.locator, signal.observed ?? null,
      ],
    );
  }
}

export async function completeVerification(
  tx: OrgScope,
  id: string,
  result: VerificationResult,
): Promise<void> {
  await tx.query(
    `UPDATE adam_verifications
        SET status = 'completed', outcome = $2, summary = $3,
            limits = $4::jsonb, not_checked = $5::jsonb, detector_version = $6,
            completed_at = now(), updated_at = now()
      WHERE id = $1`,
    [
      id, result.outcome, result.summary,
      JSON.stringify(result.limits), JSON.stringify(result.notChecked), result.detectorVersion,
    ],
  );

  for (const [ordinal, signal] of result.signals.entries()) {
    await tx.query(
      `INSERT INTO adam_signals
         (verification_id, organization_id, ordinal, code, strength, direction, summary, locator, observed)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id, tx.organizationId, ordinal, signal.code, signal.strength, signal.direction,
        signal.summary, signal.locator, signal.observed ?? null,
      ],
    );
  }
}

export async function failVerification(tx: OrgScope, id: string, reason: string): Promise<void> {
  await tx.query(
    `UPDATE adam_verifications
        SET status = 'failed', failure_reason = $2, updated_at = now()
      WHERE id = $1`,
    [id, reason.slice(0, 2000)],
  );
}

/* =============================================================== reads == */

export async function findVerificationByIdempotencyKey(
  tx: OrgScope,
  key: string,
): Promise<VerificationRow | null> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM adam_verifications WHERE idempotency_key = $1`,
    [key],
  );
  const row = rows[0];
  return row ? toVerificationRow(row) : null;
}

export async function findVerification(tx: OrgScope, id: string): Promise<VerificationRow | null> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM adam_verifications WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  return row ? toVerificationRow(row) : null;
}

export async function loadSignals(tx: OrgScope, id: string): Promise<SignalRow[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT ordinal, code, strength, direction, summary, locator, observed
       FROM adam_signals WHERE verification_id = $1 ORDER BY ordinal`,
    [id],
  );
  return rows.map((r) => ({
    ordinal: r["ordinal"] as number,
    code: r["code"] as string,
    strength: r["strength"] as Signal["strength"],
    direction: r["direction"] as Signal["direction"],
    summary: r["summary"] as string,
    locator: r["locator"] as string,
    observed: (r["observed"] as string | null) ?? null,
  }));
}

export interface ListOptions {
  limit: number;
  offset: number;
  kind: string | null;
  outcome: string | null;
}

export async function listVerifications(
  tx: OrgScope,
  opts: ListOptions,
): Promise<{ rows: VerificationRow[]; total: number }> {
  // The filters are compared against the column rather than concatenated into
  // the SQL, so no caller-supplied string ever reaches the statement. The page
  // and the total share one predicate, built once: two copies of it is how a
  // list ends up disagreeing with its own count.
  const filter = (a: number, b: number): string =>
    `($${String(a)}::text IS NULL OR kind = $${String(a)}) ` +
    `AND ($${String(b)}::text IS NULL OR outcome = $${String(b)})`;

  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM adam_verifications
      WHERE ${filter(3, 4)}
      ORDER BY created_at DESC
      LIMIT $1 OFFSET $2`,
    [opts.limit, opts.offset, opts.kind, opts.outcome],
  );
  // Its own parameter list: Postgres refuses a bind that supplies more
  // parameters than the statement references.
  const counted = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM adam_verifications WHERE ${filter(1, 2)}`,
    [opts.kind, opts.outcome],
  );
  return { rows: rows.map(toVerificationRow), total: counted.rows[0]?.n ?? 0 };
}

/**
 * What this organization has used Adam for.
 *
 * Counts only. There is no revenue figure here and will not be one until
 * money actually changes hands: `priceCents` sums what these verifications
 * would have cost, and the route that serves it says so in those words.
 */
export interface UsageSummary {
  verifications: number;
  byOutcome: Record<string, number>;
  byKind: Record<string, number>;
  wouldHaveCostCents: number;
  firstAt: string | null;
  lastAt: string | null;
}

export async function adamUsage(tx: OrgScope, sinceDays: number): Promise<UsageSummary> {
  const { rows } = await tx.query<{
    kind: string; outcome: string | null; n: number; cents: number;
    first_at: string | null; last_at: string | null;
  }>(
    `SELECT kind, outcome, count(*)::int AS n, COALESCE(sum(price_cents), 0)::int AS cents,
            min(created_at)::text AS first_at, max(created_at)::text AS last_at
       FROM adam_verifications
      WHERE created_at >= now() - make_interval(days => $1)
      GROUP BY kind, outcome`,
    [Math.max(1, Math.min(sinceDays, 3650))],
  );

  const summary: UsageSummary = {
    verifications: 0,
    byOutcome: {},
    byKind: {},
    wouldHaveCostCents: 0,
    firstAt: null,
    lastAt: null,
  };
  for (const r of rows) {
    summary.verifications += r.n;
    summary.wouldHaveCostCents += r.cents;
    summary.byKind[r.kind] = (summary.byKind[r.kind] ?? 0) + r.n;
    const outcome = r.outcome ?? "not-completed";
    summary.byOutcome[outcome] = (summary.byOutcome[outcome] ?? 0) + r.n;
    if (r.first_at !== null && (summary.firstAt === null || r.first_at < summary.firstAt)) {
      summary.firstAt = r.first_at;
    }
    if (r.last_at !== null && (summary.lastAt === null || r.last_at > summary.lastAt)) {
      summary.lastAt = r.last_at;
    }
  }
  return summary;
}

/* =========================================================== retention == */

export async function eraseVerificationContent(
  tx: OrgScope | Queryable,
  id: string,
  actorUserId: string | null,
  reason: string,
): Promise<{ erased: boolean; signals: number }> {
  const { rows } = await tx.query<{ erased: boolean; signals: number }>(
    `SELECT * FROM erase_adam_verification_content($1, $2, $3)`,
    [id, actorUserId, reason],
  );
  const r = rows[0];
  return { erased: r?.erased ?? false, signals: r?.signals ?? 0 };
}

/** Unscoped on purpose: the sweep runs across every tenant. Read-only. */
export async function expiredAdamContent(
  tx: Queryable,
  limit: number,
): Promise<{ id: string; organizationId: string; retentionUntil: string }[]> {
  const { rows } = await tx.query<{ id: string; organization_id: string; retention_until: string }>(
    `SELECT * FROM expired_adam_content($1)`,
    [limit],
  );
  return rows.map((r) => ({
    id: r.id,
    organizationId: r.organization_id,
    retentionUntil: r.retention_until,
  }));
}

/* ============================================================= mapping == */

function toVerificationRow(r: Record<string, unknown>): VerificationRow {
  return {
    id: r["id"] as string,
    kind: r["kind"] as ContentKind,
    status: r["status"] as VerificationStatus,
    contentSha256: (r["content_sha256"] as string | null) ?? null,
    byteSize: (r["byte_size"] as number | null) ?? null,
    mediaType: (r["media_type"] as string | null) ?? null,
    originalFilename: (r["original_filename"] as string | null) ?? null,
    pixelWidth: (r["pixel_width"] as number | null) ?? null,
    pixelHeight: (r["pixel_height"] as number | null) ?? null,
    outcome: (r["outcome"] as Outcome | null) ?? null,
    statementVerdict: (r["statement_verdict"] as StatementVerdict | null) ?? null,
    summary: (r["summary"] as string | null) ?? null,
    limits: (r["limits"] as readonly string[] | null) ?? [],
    notChecked: (r["not_checked"] as readonly NotChecked[] | null) ?? [],
    detectorVersion: (r["detector_version"] as string | null) ?? null,
    failureReason: (r["failure_reason"] as string | null) ?? null,
    priceCents: r["price_cents"] as number,
    priceTier: r["price_tier"] as PriceTier,
    paymentState: r["payment_state"] as string,
    entitlementId: (r["entitlement_id"] as string | null) ?? null,
    createdAt: isoOf(r["created_at"]),
    updatedAt: isoOf(r["updated_at"]),
    completedAt: r["completed_at"] ? isoOf(r["completed_at"]) : null,
    retentionUntil: r["retention_until"] ? isoOf(r["retention_until"]) : null,
    contentDeletedAt: r["content_deleted_at"] ? isoOf(r["content_deleted_at"]) : null,
    contentDeletedReason: (r["content_deleted_reason"] as string | null) ?? null,
  };
}

const isoOf = (v: unknown): string =>
  v instanceof Date ? v.toISOString() : String(v);
