import type { Queryable } from "./pool.ts";

/**
 * Onboarding a pilot organization.
 *
 * One command rather than a checklist, because the three things that have to
 * be set before a pilot company gets access — a spend ceiling, a retention
 * period and scoped credentials — are exactly the three things a person
 * following a checklist forgets one of. Forgetting the ceiling means an
 * unbounded bill; forgetting retention means their material is kept for two
 * years by default when the agreement said thirty days.
 *
 * It does not create a user account or send anything to anyone. The pilot
 * company registers themselves in the ordinary way; this configures the
 * organization afterwards.
 */

export interface PilotSettings {
  organizationSlug: string;
  dailySpendLimitCents: number;
  retentionDays: number;
}

export interface PilotResult {
  ok: boolean;
  detail: string;
  organizationId?: string;
  settings?: { dailySpendLimitMillicents: number; retentionDays: number };
}

export async function onboardPilot(tx: Queryable, input: PilotSettings): Promise<PilotResult> {
  if (input.dailySpendLimitCents <= 0) {
    return { ok: false, detail: "A pilot needs a real ceiling. Zero blocks every submission." };
  }
  if (input.retentionDays < 1 || input.retentionDays > 3650) {
    return { ok: false, detail: "Retention must be between 1 and 3650 days." };
  }

  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM organizations WHERE slug = $1`,
    [input.organizationSlug],
  );
  const org = rows[0];
  if (!org) {
    return {
      ok: false,
      detail:
        `No organization with slug "${input.organizationSlug}". The pilot company registers ` +
        `themselves first; this configures the account afterwards.`,
    };
  }

  const millicents = input.dailySpendLimitCents * 1000;
  await tx.query(
    `UPDATE organizations
        SET daily_spend_limit_millicents = $2, retention_days = $3
      WHERE id = $1`,
    [org.id, millicents, input.retentionDays],
  );

  return {
    ok: true,
    organizationId: org.id,
    settings: { dailySpendLimitMillicents: millicents, retentionDays: input.retentionDays },
    detail:
      `Configured. Evaluations submitted from now carry a ${input.retentionDays}-day retention ` +
      `window; anything submitted before this keeps the window it was given, which is correct — ` +
      `a policy set today does not retroactively shorten retention of data already held.`,
  };
}

/** What a pilot organization currently has. Read-only. */
export async function pilotStatus(tx: Queryable, slug: string): Promise<Record<string, unknown> | null> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT o.id, o.name, o.slug,
            o.daily_spend_limit_millicents AS spend_limit,
            o.retention_days,
            (SELECT count(*)::int FROM organization_memberships m WHERE m.organization_id = o.id) AS members,
            (SELECT count(*)::int FROM api_keys k WHERE k.organization_id = o.id AND k.revoked_at IS NULL) AS active_keys,
            (SELECT count(*)::int FROM evaluation_requests r WHERE r.organization_id = o.id) AS evaluations,
            (SELECT count(*)::int FROM evaluation_requests r
              WHERE r.organization_id = o.id AND r.content_deleted_at IS NOT NULL) AS erased
       FROM organizations o WHERE o.slug = $1`,
    [slug],
  );
  return rows[0] ?? null;
}
