import type { OrgScope } from "../db/pool.ts";
import { recordAudit } from "../db/repositories.ts";
import { SERIES_PRODUCT } from "./platform.ts";

/**
 * Granting access by hand.
 *
 * Until payments are connected, the only way to give someone the paid
 * programme is an administrator's action from the command line, run as the
 * database owner. It is never silent: it names who granted it and why, and it
 * writes an audit line. The application itself has no way to create an
 * entitlement (migration 027 revokes the privilege), so a request from a
 * browser — or a "payment succeeded" message from one — can never unlock
 * anything.
 */

export class GrantError extends Error {}

async function userIdForEmail(tx: OrgScope, email: string): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(`SELECT id FROM users WHERE lower(email) = lower($1)`, [email]);
  const row = rows[0];
  if (!row) throw new GrantError(`No account with the email ${email}.`);
  return row.id;
}

export async function grantEntitlement(
  tx: OrgScope,
  input: { email: string; grantedBy: string; reason: string; product?: string },
): Promise<{ userId: string; entitlementId: string; alreadyHad: boolean }> {
  if (!input.grantedBy.trim()) throw new GrantError("Say who is granting access.");
  if (!input.reason.trim()) throw new GrantError("Give a reason; it is kept with the grant.");
  const product = input.product ?? SERIES_PRODUCT;
  const userId = await userIdForEmail(tx, input.email);
  // The entitlement policy only lets a row be written for the person the
  // transaction is pinned to, the owner included.
  await tx.query("SELECT set_config('harmony.user_id', $1, true)", [userId]);

  const live = await tx.query<{ id: string }>(
    `SELECT id FROM learn_entitlements WHERE user_id = $1 AND product = $2 AND revoked_at IS NULL`, [userId, product]);
  if (live.rows[0]) return { userId, entitlementId: live.rows[0].id, alreadyHad: true };

  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO learn_entitlements (user_id, product, source, reference, granted_by)
     VALUES ($1, $2, 'admin_grant', $3, $4) RETURNING id`,
    [userId, product, input.reason.trim(), input.grantedBy.trim()]);
  const entitlementId = (rows[0] as { id: string }).id;
  await recordAudit(tx, {
    actorType: "user",
    actorId: userId,
    action: "learn.entitlement.grant",
    targetType: "learn_entitlement",
    targetId: entitlementId,
    outcome: "allowed",
    reason: input.reason.trim(),
    metadata: { grantedBy: input.grantedBy.trim(), product, source: "admin_grant" },
  });
  return { userId, entitlementId, alreadyHad: false };
}

export async function revokeEntitlement(
  tx: OrgScope,
  input: { email: string; revokedBy: string; reason: string; product?: string },
): Promise<{ revoked: number }> {
  if (!input.revokedBy.trim() || !input.reason.trim()) throw new GrantError("Say who is revoking access and why.");
  const product = input.product ?? SERIES_PRODUCT;
  const userId = await userIdForEmail(tx, input.email);
  await tx.query("SELECT set_config('harmony.user_id', $1, true)", [userId]);
  const r = await tx.query<{ id: string }>(
    `UPDATE learn_entitlements SET revoked_at = now(), revoked_reason = $3
      WHERE user_id = $1 AND product = $2 AND revoked_at IS NULL RETURNING id`,
    [userId, product, `${input.reason.trim()} (by ${input.revokedBy.trim()})`]);
  for (const row of r.rows) {
    await recordAudit(tx, {
      actorType: "user",
      actorId: userId,
      action: "learn.entitlement.revoke",
      targetType: "learn_entitlement",
      targetId: row.id,
      outcome: "allowed",
      reason: input.reason.trim(),
      metadata: { revokedBy: input.revokedBy.trim(), product },
    });
  }
  return { revoked: r.rowCount };
}
