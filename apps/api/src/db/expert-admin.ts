/**
 * Operator actions on the expert network.
 *
 * These are Harmony Verify's own decisions, not a customer's and not an
 * expert's: approving someone into the network, verifying a credential
 * against its issuer, assigning a review. They run on the owner connection
 * through the CLI, deliberately, rather than behind an HTTP route.
 *
 * The reason is that there is no staff role yet. Inventing one here would
 * mean a new authentication surface, a new permission set and a new way for
 * a customer principal to reach an operator action — a lot of new attack
 * surface for a handful of operations that today are performed by two people
 * with database access. When there is a staff console, these functions are
 * what it should call.
 *
 * What none of them will do is approve anything implicitly. Verification
 * records who decided, when, and by what method, because the database
 * refuses a verified credential without all three.
 */

import type { Queryable } from "./pool.ts";

export type VerificationMethod =
  | "registry-lookup"
  | "issuer-contacted"
  | "document-inspected"
  | "colleague-attested";

/**
 * Records that a named person checked a credential and how.
 *
 * `method` is required by the database, not just by this signature. A
 * credential cannot become verified because someone uploaded a PDF.
 */
export async function verifyCredential(
  tx: Queryable,
  input: {
    credentialId: string;
    verifiedByUserId: string;
    method: VerificationMethod;
    note: string | null;
  },
): Promise<boolean> {
  const { rowCount } = await tx.query(
    `UPDATE expert_credentials
        SET verification_status = 'verified',
            verified_by_user_id = $2,
            verified_at = now(),
            verification_method = $3,
            verification_note = $4,
            updated_at = now()
      WHERE id = $1 AND verification_status IN ('unverified', 'in-review')`,
    [input.credentialId, input.verifiedByUserId, input.method, input.note],
  );
  return (rowCount ?? 0) === 1;
}

/** Records that a credential was checked and not accepted. Needs a reason. */
export async function rejectCredential(
  tx: Queryable,
  input: { credentialId: string; verifiedByUserId: string; note: string },
): Promise<boolean> {
  const { rowCount } = await tx.query(
    `UPDATE expert_credentials
        SET verification_status = 'rejected',
            verified_by_user_id = $2,
            verified_at = now(),
            verification_note = $3,
            updated_at = now()
      WHERE id = $1 AND verification_status IN ('unverified', 'in-review')`,
    [input.credentialId, input.verifiedByUserId, input.note],
  );
  return (rowCount ?? 0) === 1;
}

export interface ApprovalResult {
  changed: boolean;
  reason: string;
}

/**
 * Approves an expert into the network.
 *
 * Refuses unless at least one credential has actually been verified. This is
 * the rule the whole table exists for: an approved reviewer with nothing
 * checked is worse than no reviewer, because their review carries the weight
 * of the word "expert" without anything behind it.
 */
export async function approveExpert(
  tx: Queryable,
  input: { expertId: string; decidedByUserId: string; note: string | null },
): Promise<ApprovalResult> {
  const { rows } = await tx.query<{ verified: number; status: string }>(
    `SELECT (SELECT count(*)::int FROM expert_credentials c
              WHERE c.expert_id = e.id AND c.verification_status = 'verified') AS verified,
            e.status
       FROM experts e WHERE e.id = $1`,
    [input.expertId],
  );
  const found = rows[0];
  if (!found) return { changed: false, reason: "No expert with that id." };
  if (found.verified === 0) {
    return {
      changed: false,
      reason:
        "No credential of this expert has been verified. Approving a reviewer with nothing " +
        "checked gives their opinion the weight of the word 'expert' with nothing behind it.",
    };
  }
  if (found.status === "approved") return { changed: false, reason: "Already approved." };

  await tx.query(
    `UPDATE experts
        SET status = 'approved', status_reason = $3, status_changed_by = $2,
            status_changed_at = now(), updated_at = now()
      WHERE id = $1`,
    [input.expertId, input.decidedByUserId, input.note],
  );
  return { changed: true, reason: `Approved on ${found.verified} verified credential(s).` };
}

/** Rejects, suspends or withdraws an expert. Always with a reason. */
export async function setExpertStatus(
  tx: Queryable,
  input: {
    expertId: string;
    status: "rejected" | "suspended" | "withdrawn" | "pending";
    decidedByUserId: string;
    reason: string;
  },
): Promise<boolean> {
  const { rowCount } = await tx.query(
    `UPDATE experts
        SET status = $2, status_reason = $4, status_changed_by = $3,
            status_changed_at = now(), updated_at = now()
      WHERE id = $1`,
    [input.expertId, input.status, input.decidedByUserId, input.reason],
  );
  return (rowCount ?? 0) === 1;
}

/**
 * Assigns an evaluation to an expert for review.
 *
 * Refuses an unapproved expert. The assignment row is what grants access to
 * a customer's evaluation, so creating one for someone whose credentials
 * were never checked would hand clinical material to an unverified stranger.
 */
export async function assignReview(
  tx: Queryable,
  input: {
    expertId: string;
    evaluationRequestId: string;
    assignedByUserId: string | null;
    dueAt: string | null;
  },
): Promise<{ assignmentId: string } | { refused: string }> {
  const { rows: expert } = await tx.query<{ status: string }>(
    `SELECT status FROM experts WHERE id = $1`,
    [input.expertId],
  );
  const e = expert[0];
  if (!e) return { refused: "No expert with that id." };
  if (e.status !== "approved") {
    return {
      refused:
        `This expert is ${e.status}, not approved. An assignment is what grants access to a ` +
        `customer's clinical material; it is not given to an unverified reviewer.`,
    };
  }

  const { rows: evaluation } = await tx.query<{ organization_id: string; deleted: string | null }>(
    `SELECT organization_id, content_deleted_at AS deleted FROM evaluation_requests WHERE id = $1`,
    [input.evaluationRequestId],
  );
  const ev = evaluation[0];
  if (!ev) return { refused: "No evaluation with that id." };
  if (ev.deleted !== null) return { refused: "That evaluation's content has been erased." };

  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO expert_assignments
       (expert_id, evaluation_request_id, organization_id, assigned_by_user_id, due_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (expert_id, evaluation_request_id) DO NOTHING
     RETURNING id`,
    [input.expertId, input.evaluationRequestId, ev.organization_id, input.assignedByUserId, input.dueAt],
  );
  const created = rows[0];
  if (!created) return { refused: "That expert is already assigned to this evaluation." };
  return { assignmentId: created.id };
}

export interface PendingWork {
  experts: { id: string; fullName: string; specialty: string; status: string; verified: number; pending: number }[];
  credentials: { id: string; expertId: string; expertName: string; kind: string; issuingBody: string; status: string }[];
}

/** What is waiting for an operator's decision. */
export async function pendingExpertWork(tx: Queryable): Promise<PendingWork> {
  const { rows: experts } = await tx.query<Record<string, unknown>>(
    `SELECT e.id, e.full_name, e.specialty, e.status,
            (SELECT count(*)::int FROM expert_credentials c
              WHERE c.expert_id = e.id AND c.verification_status = 'verified') AS verified,
            (SELECT count(*)::int FROM expert_credentials c
              WHERE c.expert_id = e.id AND c.verification_status IN ('unverified','in-review')) AS pending
       FROM experts e
      WHERE e.status = 'pending'
      ORDER BY e.created_at`,
  );
  const { rows: credentials } = await tx.query<Record<string, unknown>>(
    `SELECT c.id, c.expert_id, e.full_name, c.kind, c.issuing_body, c.verification_status
       FROM expert_credentials c JOIN experts e ON e.id = c.expert_id
      WHERE c.verification_status IN ('unverified', 'in-review')
      ORDER BY c.created_at`,
  );
  return {
    experts: experts.map((r) => ({
      id: r["id"] as string,
      fullName: r["full_name"] as string,
      specialty: r["specialty"] as string,
      status: r["status"] as string,
      verified: r["verified"] as number,
      pending: r["pending"] as number,
    })),
    credentials: credentials.map((r) => ({
      id: r["id"] as string,
      expertId: r["expert_id"] as string,
      expertName: r["full_name"] as string,
      kind: r["kind"] as string,
      issuingBody: r["issuing_body"] as string,
      status: r["verification_status"] as string,
    })),
  };
}
