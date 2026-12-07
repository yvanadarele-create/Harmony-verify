/**
 * Membership.
 *
 * `users` is closed to the application role, so reading a member's name or
 * email goes through `organization_members()` (migration 019). Writes go
 * against `organization_memberships` directly, which the application role can
 * reach under its own tenant policy.
 *
 * The rule that an organization must keep an owner is NOT enforced here. It
 * lives in a trigger, so it holds for this module, for an admin tool written
 * next year, and for someone at a psql prompt during an incident. What this
 * module does is turn the trigger's exception into an error a customer can act
 * on, which is a different job.
 */

import type { OrgScope } from "./pool.ts";
import { Conflict, NotFound, ValidationFailed } from "../lib/errors.ts";

export const ROLE_KEYS = ["owner", "admin", "member", "viewer"] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export interface Member {
  userId: string;
  email: string;
  fullName: string | null;
  status: string;
  roleKey: RoleKey;
  lastLoginAt: string | null;
  joinedAt: string;
}

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

export async function listMembers(tx: OrgScope): Promise<Member[]> {
  const { rows } = await tx.query<{
    user_id: string;
    email: string;
    full_name: string | null;
    status: string;
    role_key: RoleKey;
    last_login_at: Date | null;
    joined_at: Date;
  }>(`SELECT * FROM organization_members()`);

  return rows.map((r) => ({
    userId: r.user_id,
    email: r.email,
    fullName: r.full_name,
    status: r.status,
    roleKey: r.role_key,
    lastLoginAt: iso(r.last_login_at),
    joinedAt: r.joined_at.toISOString(),
  }));
}

export interface OrganizationDetail {
  id: string;
  name: string;
  slug: string;
  retentionDays: number | null;
  dailySpendLimitMillicents: number | null;
  createdAt: string;
  memberCount: number;
  owners: number;
}

export async function organizationDetail(tx: OrgScope): Promise<OrganizationDetail> {
  const { rows } = await tx.query<{
    id: string;
    name: string;
    slug: string;
    retention_days: number | null;
    daily_spend_limit_millicents: number | null;
    created_at: Date;
  }>(
    `SELECT id, name, slug, retention_days, daily_spend_limit_millicents, created_at
       FROM organizations
      WHERE id = $1`,
    [tx.organizationId],
  );
  const org = rows[0];
  if (!org) throw new NotFound("No organization with that id.");

  const { rows: counts } = await tx.query<{ members: number; owners: number }>(
    `SELECT count(*)::int                                             AS members,
            count(*) FILTER (WHERE role_key = 'owner')::int           AS owners
       FROM organization_memberships
      WHERE organization_id = $1`,
    [tx.organizationId],
  );

  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    retentionDays: org.retention_days,
    dailySpendLimitMillicents: org.daily_spend_limit_millicents,
    createdAt: org.created_at.toISOString(),
    memberCount: counts[0]?.members ?? 0,
    owners: counts[0]?.owners ?? 0,
  };
}

/**
 * Translates the database's refusals into errors a customer can act on.
 *
 * Matched on the message the function raises, which is why those messages are
 * single bare tokens rather than prose: a sentence would get reworded and this
 * would start falling through to a 500.
 */
function rethrow(err: unknown): never {
  const message = err instanceof Error ? err.message : String(err);

  if (message.includes("no_such_user")) {
    throw new NotFound(
      "No account exists for that email address. Harmony Verify sends no invitation emails, so " +
        "the person has to register first and then be added here.",
    );
  }
  if (message.includes("already_a_member")) {
    throw new Conflict("That person is already a member of this organization.");
  }
  if (message.includes("no_such_role")) {
    throw new ValidationFailed([{ path: "roleKey", message: `Must be one of ${ROLE_KEYS.join(", ")}.` }]);
  }
  if (message.includes("last_owner")) {
    throw new Conflict(
      "An organization must keep at least one owner. Owner is the only role that can manage " +
        "members, billing and retention, so an organization with none could never be changed " +
        "again. Promote another member to owner first.",
    );
  }
  throw err;
}

export async function addMember(tx: OrgScope, email: string, roleKey: string): Promise<string> {
  try {
    const { rows } = await tx.query<{ add_organization_member: string }>(
      `SELECT add_organization_member($1, $2)`,
      [email, roleKey],
    );
    return (rows[0] as { add_organization_member: string }).add_organization_member;
  } catch (err) {
    return rethrow(err);
  }
}

export async function changeMemberRole(tx: OrgScope, userId: string, roleKey: string): Promise<Member> {
  if (!(ROLE_KEYS as readonly string[]).includes(roleKey)) {
    throw new ValidationFailed([{ path: "roleKey", message: `Must be one of ${ROLE_KEYS.join(", ")}.` }]);
  }
  try {
    const { rowCount } = await tx.query(
      `UPDATE organization_memberships
          SET role_key = $2, updated_at = now()
        WHERE organization_id = $1 AND user_id = $3`,
      [tx.organizationId, roleKey, userId],
    );
    if (rowCount === 0) throw new NotFound("That person is not a member of this organization.");
  } catch (err) {
    return rethrow(err);
  }

  const member = (await listMembers(tx)).find((m) => m.userId === userId);
  if (!member) throw new NotFound("That person is not a member of this organization.");
  return member;
}

export async function removeMember(tx: OrgScope, userId: string): Promise<void> {
  try {
    const { rowCount } = await tx.query(
      `DELETE FROM organization_memberships WHERE organization_id = $1 AND user_id = $2`,
      [tx.organizationId, userId],
    );
    if (rowCount === 0) throw new NotFound("That person is not a member of this organization.");
  } catch (err) {
    rethrow(err);
  }
}
