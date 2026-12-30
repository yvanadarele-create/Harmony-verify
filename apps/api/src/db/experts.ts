/**
 * The expert side of the database.
 *
 * Kept apart from repositories.ts because the access model is genuinely
 * different, not merely a different set of tables. Everything in
 * repositories.ts is scoped to one customer organization by the tenant
 * policy. An expert belongs to no customer organization: their profile is
 * platform-level, and their reach into a customer's evaluation is granted one
 * assignment at a time.
 *
 * Every function here therefore goes through a SECURITY DEFINER door and
 * passes the acting user's id, which the function checks. None of them takes
 * an organization as an argument — the assignment supplies it — so a caller
 * cannot name a tenant they were not assigned to.
 */

import type { Queryable } from "./pool.ts";

export type ExpertStatus = "pending" | "approved" | "rejected" | "suspended" | "withdrawn";
export type CredentialStatus = "unverified" | "in-review" | "verified" | "rejected" | "expired";

export interface ExpertProfile {
  id: string;
  fullName: string;
  contactEmail: string;
  specialty: string;
  yearsExperience: number | null;
  areas: string[];
  bio: string | null;
  status: ExpertStatus;
  statusReason: string | null;
  createdAt: string;
  verifiedCredentials: number;
  pendingCredentials: number;
}

export async function findExpertByUser(tx: Queryable, userId: string): Promise<ExpertProfile | null> {
  const { rows } = await tx.query<Record<string, unknown>>(`SELECT * FROM expert_self($1)`, [userId]);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r["id"] as string,
    fullName: r["full_name"] as string,
    contactEmail: r["contact_email"] as string,
    specialty: r["specialty"] as string,
    yearsExperience: (r["years_experience"] as number | null) ?? null,
    areas: (r["areas"] as string[]) ?? [],
    bio: (r["bio"] as string | null) ?? null,
    status: r["status"] as ExpertStatus,
    statusReason: (r["status_reason"] as string | null) ?? null,
    createdAt: asIso(r["created_at"]),
    verifiedCredentials: r["verified_credentials"] as number,
    pendingCredentials: r["pending_credentials"] as number,
  };
}

export interface RegisterExpertInput {
  userId: string;
  fullName: string;
  contactEmail: string;
  specialty: string;
  yearsExperience: number | null;
  areas: readonly string[];
  bio: string | null;
}

/** Creates the profile. It lands `pending`; nothing here can approve it. */
export async function registerExpert(tx: Queryable, input: RegisterExpertInput): Promise<string> {
  const { rows } = await tx.query<{ register_expert: string }>(
    `SELECT register_expert($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [
      input.userId, input.fullName, input.contactEmail, input.specialty,
      input.yearsExperience, JSON.stringify(input.areas), input.bio,
    ],
  );
  return (rows[0] as { register_expert: string }).register_expert;
}

export interface CredentialRecord {
  id: string;
  kind: string;
  issuingBody: string;
  country: string | null;
  claimedIdentifier: string | null;
  claimedValidUntil: string | null;
  verificationStatus: CredentialStatus;
  verificationMethod: string | null;
  verificationNote: string | null;
  verifiedAt: string | null;
  createdAt: string;
}

export async function listOwnCredentials(tx: Queryable, userId: string): Promise<CredentialRecord[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM expert_own_credentials($1)`, [userId],
  );
  return rows.map((r) => ({
    id: r["id"] as string,
    kind: r["kind"] as string,
    issuingBody: r["issuing_body"] as string,
    country: (r["country"] as string | null) ?? null,
    claimedIdentifier: (r["claimed_identifier"] as string | null) ?? null,
    claimedValidUntil: asIsoOrNull(r["claimed_valid_until"]),
    verificationStatus: r["verification_status"] as CredentialStatus,
    verificationMethod: (r["verification_method"] as string | null) ?? null,
    verificationNote: (r["verification_note"] as string | null) ?? null,
    verifiedAt: asIsoOrNull(r["verified_at"]),
    createdAt: asIso(r["created_at"]),
  }));
}

export interface SubmitCredentialInput {
  userId: string;
  kind: string;
  issuingBody: string;
  country: string | null;
  claimedIdentifier: string | null;
  claimedValidUntil: string | null;
  documentRef: string | null;
}

/**
 * Records a claim. It lands `unverified` whatever the caller says, because
 * the status is not one of the arguments — uploading a document is not
 * evidence that the document is genuine.
 */
export async function submitCredential(tx: Queryable, input: SubmitCredentialInput): Promise<string> {
  const { rows } = await tx.query<{ submit_expert_credential: string }>(
    `SELECT submit_expert_credential($1, $2, $3, $4, $5, $6::date, $7)`,
    [
      input.userId, input.kind, input.issuingBody, input.country,
      input.claimedIdentifier, input.claimedValidUntil, input.documentRef,
    ],
  );
  return (rows[0] as { submit_expert_credential: string }).submit_expert_credential;
}

export interface AssignmentSummary {
  assignmentId: string;
  evaluationRequestId: string;
  organizationId: string;
  status: string;
  assignedAt: string;
  dueAt: string | null;
  evaluationTitle: string;
  systemUnderTest: string;
  reviewed: boolean;
}

export async function assignmentsForExpert(tx: Queryable, userId: string): Promise<AssignmentSummary[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM expert_assignments_for($1)`, [userId],
  );
  return rows.map((r) => ({
    assignmentId: r["assignment_id"] as string,
    evaluationRequestId: r["evaluation_request_id"] as string,
    organizationId: r["organization_id"] as string,
    status: r["status"] as string,
    assignedAt: asIso(r["assigned_at"]),
    dueAt: asIsoOrNull(r["due_at"]),
    evaluationTitle: r["evaluation_title"] as string,
    systemUnderTest: r["system_under_test"] as string,
    reviewed: r["reviewed"] as boolean,
  }));
}

export interface AssignmentDetail {
  evaluationRequestId: string;
  organizationId: string;
  title: string;
  systemUnderTest: string;
  taskContext: string;
  status: string;
  overallScore: number | null;
  overallBand: string | null;
  requiresHumanReview: boolean | null;
  items: { id: string; ordinal: number; prompt: string | null; output: string }[];
  findings: {
    id: string; dimension: string; severity: string; summary: string;
    detail: string; quote: string | null; source: string;
  }[];
  dimensions: {
    dimension: string; measurable: boolean; score: number | null;
    rationale: string; notMeasurableReason: string | null;
  }[];
}

/**
 * The evaluation behind one assignment.
 *
 * Returns null when the caller has no such assignment — rather than refusing,
 * so it cannot be used to find out which evaluations exist.
 */
export async function assignmentDetail(
  tx: Queryable,
  userId: string,
  assignmentId: string,
): Promise<AssignmentDetail | null> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM expert_assignment_detail($1, $2)`, [userId, assignmentId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    evaluationRequestId: r["evaluation_request_id"] as string,
    organizationId: r["organization_id"] as string,
    title: r["title"] as string,
    systemUnderTest: r["system_under_test"] as string,
    taskContext: r["task_context"] as string,
    status: r["status"] as string,
    overallScore: r["overall_score"] === null ? null : Number(r["overall_score"]),
    overallBand: (r["overall_band"] as string | null) ?? null,
    requiresHumanReview: (r["requires_human_review"] as boolean | null) ?? null,
    items: (r["items"] as AssignmentDetail["items"]) ?? [],
    findings: (r["findings"] as AssignmentDetail["findings"]) ?? [],
    dimensions: (r["dimensions"] as AssignmentDetail["dimensions"]) ?? [],
  };
}

export async function respondToAssignment(
  tx: Queryable,
  userId: string,
  assignmentId: string,
  response: "accepted" | "declined",
  reason: string | null,
): Promise<boolean> {
  const { rows } = await tx.query<{ expert_respond_to_assignment: boolean }>(
    `SELECT expert_respond_to_assignment($1, $2, $3, $4)`,
    [userId, assignmentId, response, reason],
  );
  return (rows[0] as { expert_respond_to_assignment: boolean }).expert_respond_to_assignment;
}

export interface FindingVerdict {
  findingId: string;
  verdict: "accept" | "reject" | "correct" | "comment";
  correctedSeverity?: string | null;
  comment?: string | null;
}

export interface SubmitReviewInput {
  userId: string;
  assignmentId: string;
  agreement: "agree" | "agree-with-reservations" | "disagree" | "cannot-judge";
  recommendedStatus: string | null;
  comment: string;
  minutesSpent: number | null;
  verdicts: readonly FindingVerdict[];
}

/**
 * Records a review beside the agent's assessment.
 *
 * The agent's own result is never touched. A reviewer who disagrees produces
 * a second record, and two reviewers who disagree with each other produce
 * two — which is a finding about the evaluation, not a conflict to resolve.
 */
export async function submitReview(tx: Queryable, input: SubmitReviewInput): Promise<string> {
  const { rows } = await tx.query<{ submit_expert_review: string }>(
    `SELECT submit_expert_review($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      input.userId, input.assignmentId, input.agreement, input.recommendedStatus,
      input.comment, input.minutesSpent, JSON.stringify(input.verdicts),
    ],
  );
  return (rows[0] as { submit_expert_review: string }).submit_expert_review;
}

/**
 * Asks for the evaluation's report to be rebuilt with this review in it.
 *
 * Carries no report content across the tenant boundary: it passes an
 * assignment id, the database checks that assignment belongs to the caller,
 * and a job is queued. The worker rebuilds inside the customer's own scope.
 *
 * Returns null when there is nothing to refresh — no report has been written
 * yet, or this review was already queued.
 */
export async function enqueueReportRefresh(
  tx: Queryable,
  userId: string,
  assignmentId: string,
  reviewId: string,
): Promise<string | null> {
  const { rows } = await tx.query<{ enqueue_report_refresh: string | null }>(
    `SELECT enqueue_report_refresh($1, $2, $3)`,
    [userId, assignmentId, reviewId],
  );
  return (rows[0] as { enqueue_report_refresh: string | null }).enqueue_report_refresh ?? null;
}

const asIso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const asIsoOrNull = (v: unknown): string | null =>
  v === null || v === undefined ? null : asIso(v);
