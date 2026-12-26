/**
 * Sitting an assessment and claiming the credential it earns.
 *
 * Every call goes to a SECURITY DEFINER function from 028_certification.sql;
 * the application role cannot read the answer key or write an attempt any
 * other way. This module only translates: it turns rows into objects and the
 * database's refusals into errors a learner can act on.
 *
 * What it deliberately does not return: which questions were right. A learner
 * gets a score and a pass or fail. Per-question marking after every attempt
 * would let anyone with a few attempts reconstruct the answer key, and the
 * key is what makes the credential mean something.
 */

import type { Db } from "./pool.ts";
import { BadRequest, Conflict, Forbidden, NotFound } from "../lib/errors.ts";

export interface ProgrammeSummary {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly level: string;
  readonly passingScore: number;
  readonly maxAttempts: number | null;
  readonly validityMonths: number | null;
}

export interface AssessmentQuestion {
  readonly questionId: string;
  readonly ordinal: number;
  readonly prompt: string;
  readonly kind: "single" | "multiple";
  readonly options: unknown;
  readonly points: number;
}

export interface AttemptResult {
  readonly attemptId: string;
  readonly attemptNumber: number;
  readonly score: number;
  readonly passed: boolean;
  readonly pointsAwarded: number;
  readonly pointsPossible: number;
}

export interface AttemptHistoryRow {
  readonly attemptId: string;
  readonly moduleKey: string | null;
  readonly attemptNumber: number;
  readonly score: number;
  readonly passed: boolean;
  readonly submittedAt: string;
}

export interface Response {
  readonly questionId: string;
  readonly keys: readonly string[];
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

/**
 * The database raises with SQLSTATE codes chosen in 028; each maps to one
 * answer. Anything else is a genuine fault and is rethrown untouched.
 */
function translate(err: unknown): never {
  const code = (err as { code?: string }).code;
  const message = (err as { message?: string }).message ?? "";
  if (code === "P0002") throw new NotFound(message || "Not found.");
  if (code === "22004") throw new BadRequest("Add your full name to your account first. It is the name the certificate will carry.");
  if (code === "23514") throw new Forbidden("You have used every attempt this programme allows.");
  if (code === "42501") throw new Forbidden("There is no passing final assessment on your record for this programme.");
  // Two submissions raced for the same attempt number; one was recorded.
  if (code === "23505") throw new Conflict("Another submission for this assessment was being recorded at the same moment. Check your attempts and try again.");
  throw err;
}

/** Published programmes only: an unpublished one does not exist to a learner. */
export async function findProgramme(db: Db, key: string): Promise<ProgrammeSummary | null> {
  const { rows } = await db.withSystem((tx) =>
    tx.query<Record<string, unknown>>(
      `SELECT key, name, description, level, passing_score, max_attempts, validity_months
         FROM certification_programmes WHERE key = $1 AND published`,
      [key]));
  const r = rows[0];
  if (!r) return null;
  return {
    key: r["key"] as string,
    name: r["name"] as string,
    description: r["description"] as string,
    level: r["level"] as string,
    passingScore: Number(r["passing_score"]),
    maxAttempts: r["max_attempts"] === null ? null : Number(r["max_attempts"]),
    validityMonths: r["validity_months"] === null ? null : Number(r["validity_months"]),
  };
}

/** The questions, without the answer key: `correct` is not a column the function returns. */
export async function questionsFor(db: Db, programmeKey: string, moduleKey: string | null): Promise<AssessmentQuestion[]> {
  const { rows } = await db.withSystem((tx) =>
    tx.query<Record<string, unknown>>(`SELECT * FROM assessment_questions_for($1, $2)`, [programmeKey, moduleKey]));
  return rows.map((r) => ({
    questionId: r["question_id"] as string,
    ordinal: Number(r["ordinal"]),
    prompt: r["prompt"] as string,
    kind: r["kind"] as "single" | "multiple",
    options: r["options"],
    points: Number(r["points"]),
  }));
}

export async function submitAttempt(
  db: Db,
  userId: string,
  programmeKey: string,
  moduleKey: string | null,
  responses: readonly Response[],
): Promise<AttemptResult> {
  try {
    const { rows } = await db.withSystem((tx) =>
      tx.query<Record<string, unknown>>(
        `SELECT * FROM grade_assessment($1, $2, $3, $4::jsonb)`,
        [userId, programmeKey, moduleKey, JSON.stringify(responses)]));
    const r = rows[0] as Record<string, unknown>;
    return {
      attemptId: r["attempt_id"] as string,
      attemptNumber: Number(r["attempt_number"]),
      score: Number(r["score"]),
      passed: r["passed"] === true,
      pointsAwarded: Number(r["points_awarded"]),
      pointsPossible: Number(r["points_possible"]),
    };
  } catch (err) {
    translate(err);
  }
}

export async function attemptHistory(db: Db, userId: string, programmeKey: string): Promise<AttemptHistoryRow[]> {
  const { rows } = await db.withSystem((tx) =>
    tx.query<Record<string, unknown>>(`SELECT * FROM assessment_history_for($1, $2)`, [userId, programmeKey]));
  return rows.map((r) => ({
    attemptId: r["attempt_id"] as string,
    moduleKey: (r["module_key"] as string | null) ?? null,
    attemptNumber: Number(r["attempt_number"]),
    score: Number(r["score"]),
    passed: r["passed"] === true,
    submittedAt: iso(r["submitted_at"]),
  }));
}

export interface IssuedCredential {
  readonly credentialId: string;
  readonly publicId: string;
  /** False when the learner already held this credential: issuing is idempotent. */
  readonly newlyIssued: boolean;
}

/**
 * The name printed on a certificate comes from the learner's account, read
 * inside the database (migration 032), never from the request: a name field
 * here would let anyone put someone else's name on a credential they earned.
 */
export async function claimCredential(db: Db, userId: string, programmeKey: string): Promise<IssuedCredential> {
  try {
    const { rows } = await db.withSystem((tx) =>
      tx.query<Record<string, unknown>>(`SELECT * FROM issue_credential_from_account($1, $2)`, [userId, programmeKey]));
    const r = rows[0] as Record<string, unknown>;
    return {
      credentialId: r["credential_id"] as string,
      publicId: r["public_id"] as string,
      newlyIssued: r["issued"] === true,
    };
  } catch (err) {
    translate(err);
  }
}

/* ------------------------------------------------- the public curriculum -- */

export interface CurriculumModuleView {
  readonly key: string;
  readonly position: number;
  readonly title: string;
  readonly objectives: readonly string[];
  readonly body: string;
  readonly questionCount: number;
}

export interface CurriculumView {
  readonly programme: ProgrammeSummary;
  readonly modules: readonly CurriculumModuleView[];
  /**
   * How many questions the final examination holds; 0 when there is none.
   *
   * The website needs this to know whether a credential is reachable at all.
   * It used to assume, from a hard-coded count of planned modules, which went
   * stale the moment the course was finished. A number read from the database
   * can only be wrong if the database is.
   */
  readonly finalQuestionCount: number;
}

/**
 * The whole published course, lesson text included, for anyone.
 *
 * No principal is taken because none is needed. This is the material the
 * programme gives away; the credential is what requires an account. Returns
 * null for a programme that does not exist or is still a draft — the same
 * answer for both, so an unpublished key cannot be distinguished from a
 * missing one.
 */
export async function curriculumFor(db: Db, programmeKey: string): Promise<CurriculumView | null> {
  const { rows } = await db.withSystem((tx) =>
    tx.query<Record<string, unknown>>(`SELECT * FROM certification_curriculum($1)`, [programmeKey]));
  const first = rows[0];
  if (!first) return null;
  return {
    programme: {
      key: first["programme_key"] as string,
      name: first["programme_name"] as string,
      description: first["description"] as string,
      level: first["level"] as string,
      passingScore: Number(first["passing_score"]),
      maxAttempts: first["max_attempts"] === null ? null : Number(first["max_attempts"]),
      validityMonths: first["validity_months"] === null ? null : Number(first["validity_months"]),
    },
    modules: rows.map((r) => ({
      key: r["module_key"] as string,
      position: Number(r["ordinal"]),
      title: r["title"] as string,
      objectives: (r["objectives"] as string[] | null) ?? [],
      body: r["body"] as string,
      questionCount: Number(r["question_count"]),
    })),
    finalQuestionCount: Number(first["final_question_count"]),
  };
}
