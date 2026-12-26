/**
 * Reading credentials, through the doors that exist for them.
 *
 * Every call here goes to a SECURITY DEFINER function rather than to a table.
 * The certification tables are closed to the application role entirely — a
 * learner's attempts, answers and credentials are personal records — so there
 * is no query to write even if someone wanted to.
 */

import type { Db } from "./pool.ts";

export interface PublicCredential {
  readonly publicId: string;
  readonly recipientName: string;
  readonly programmeName: string;
  readonly level: string;
  readonly issuedAt: string;
  readonly expiresAt: string | null;
  /** Computed at read time: a lapsed credential reads expired immediately. */
  readonly status: "valid" | "expired" | "revoked" | "suspended";
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

/**
 * One credential, as a stranger may see it.
 *
 * The lookup also records that a verification happened, which is why it is
 * not a plain read: an issuer should be able to see a credential being
 * checked. Who checked it is not recorded — a verification is usually
 * anonymous and should stay that way.
 */
export async function verifyCredential(
  db: Db,
  publicId: string,
  source: string,
): Promise<PublicCredential | null> {
  // A malformed id is simply not found. Validating the shape separately would
  // tell a caller which ids are well-formed, which is a hint they do not need.
  const { rows } = await db.withSystem((tx) =>
    tx.query<Record<string, unknown>>(`SELECT * FROM verify_credential($1, $2)`, [publicId, source]));
  const r = rows[0];
  if (!r) return null;
  return {
    publicId: r["public_id"] as string,
    recipientName: r["recipient_name"] as string,
    programmeName: r["programme_name"] as string,
    level: r["level"] as string,
    issuedAt: iso(r["issued_at"]),
    expiresAt: r["expires_at"] === null ? null : iso(r["expires_at"]),
    status: r["status"] as PublicCredential["status"],
    // The exam score is deliberately NOT returned. This is what a stranger
    // sees, and an examination result is the holder's private record: the
    // credential says they passed, which is all a verifier needs. The holder
    // still sees their own score through credentialsForUser.
  };
}

export interface LearnerCredential extends PublicCredential {
  readonly programmeKey: string;
  /** The holder's own result. Never part of the public view. */
  readonly score: number | null;
}

export async function credentialsForUser(db: Db, userId: string | null): Promise<LearnerCredential[]> {
  if (userId === null) return [];
  const { rows } = await db.withSystem((tx) =>
    tx.query<Record<string, unknown>>(`SELECT * FROM credentials_for($1)`, [userId]));
  return rows.map((r) => ({
    publicId: r["public_id"] as string,
    programmeKey: r["programme_key"] as string,
    recipientName: "",
    programmeName: r["programme_name"] as string,
    level: r["level"] as string,
    issuedAt: iso(r["issued_at"]),
    expiresAt: r["expires_at"] === null ? null : iso(r["expires_at"]),
    status: r["status"] as PublicCredential["status"],
    score: r["score"] === null ? null : Number(r["score"]),
  }));
}
