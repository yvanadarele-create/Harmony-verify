import { hashPassword, WeakPassword } from "../../auth/passwords.ts";
import { newSessionToken } from "../../auth/tokens.ts";
import type { Principal } from "../../auth/principal.ts";
import { createSession, findUserByEmail, recordAudit } from "../../db/repositories.ts";
import type { Queryable } from "../../db/pool.ts";
import { BadRequest, Conflict, Forbidden, NotFound, Unauthorized, ValidationFailed } from "../../lib/errors.ts";
import { email as emailCheck, nullable, obj, str, tryParse } from "../../lib/validate.ts";
import {
  evaluate,
  InvalidAnswers,
  normaliseAnswers,
  publicAssignment,
  type Assignment,
  type Locale,
} from "../../learn/assignments.ts";
import { LEARN_ORGANIZATION_ID, LEARN_ORGANIZATION_SLUG } from "../../learn/platform.ts";
import { sessionCookie } from "../authenticate.ts";
import { clientAddress } from "../client-address.ts";
import { sendData } from "../respond.ts";
import type { RequestContext, Router } from "../router.ts";
import { readJsonBody } from "../router.ts";
import type { Deps } from "../deps.ts";

/**
 * The learner side of "De la direction à la création".
 *
 * What a learner may read and write is decided by the database (migration
 * 027): these handlers open a transaction pinned to the learner with
 * db.withLearner, and Postgres refuses paid content without an entitlement
 * and refuses anyone else's work, whatever the SQL below asks for. The
 * handlers add only what the database cannot know — the shape of an answer,
 * and whether it meets the assignment's checks.
 */

const registerBody = obj({
  email: emailCheck(),
  fullName: nullable(str({ max: 200 })),
  password: str({ min: 12, max: 1024, trim: false }),
});

const submissionBody = obj({
  locale: str({ pattern: /^(fr|en)$/ }),
  // Shape checked against the assignment, below.
  answers: (v: unknown) => v,
});

function parseBody<T>(check: Parameters<typeof tryParse<T>>[0], value: unknown): T {
  const out = tryParse(check, value);
  if (!out.ok) throw new ValidationFailed(out.issues);
  return out.value;
}

function localeOf(ctx: RequestContext): Locale {
  const l = ctx.query.get("locale") ?? "fr";
  if (l !== "fr" && l !== "en") throw new BadRequest("locale must be fr or en.");
  return l;
}

/** A signed-in person acting as a learner. Anyone signed in to another
 *  organization is not one here, and is told so rather than shown nothing. */
function learnerOf(principal: unknown): Principal | null {
  const p = principal as Principal | undefined;
  if (!p || p.actorType !== "user" || !p.userId) return null;
  return p.organizationId === LEARN_ORGANIZATION_ID ? p : null;
}

function requireLearner(principal: unknown): Principal & { userId: string } {
  const p = principal as Principal | undefined;
  if (!p) throw new Unauthorized("Sign in to continue.");
  const learner = learnerOf(p);
  if (!learner) {
    throw new Forbidden(
      `This session is for another organization. Sign in to "${LEARN_ORGANIZATION_SLUG}" to follow the course.`,
    );
  }
  return learner as Principal & { userId: string };
}

type LessonRow = {
  id: string;
  locale: Locale;
  position: number;
  stage: string;
  access: "free" | "paid";
  title: string;
  central_question: string;
  objective: string;
  duration_label: string | null;
  video_url: string | null;
  current_version: number;
};

const LESSON_COLUMNS = `id, locale, position, stage, access, title, central_question, objective,
                        duration_label, video_url, current_version`;

const lessonSummary = (l: LessonRow) => ({
  id: l.id,
  locale: l.locale,
  position: l.position,
  stage: l.stage,
  access: l.access,
  title: l.title,
  centralQuestion: l.central_question,
  objective: l.objective,
  duration: l.duration_label,
  videoAvailable: l.video_url !== null,
});

/** Lessons this person has completed: a submission whose server-side checks passed. */
async function completedLessons(tx: Queryable, locale: Locale): Promise<Set<string>> {
  const { rows } = await tx.query<{ lesson_id: string }>(
    `SELECT DISTINCT lesson_id FROM learn_submissions WHERE locale = $1 AND meets_criteria`, [locale]);
  return new Set(rows.map((r) => r.lesson_id));
}

/** Lesson ids whose CURRENT content this person can read. Asked of the
 *  database rather than worked out here, so "unlocked" in the catalogue can
 *  never disagree with what the lesson page will actually serve. */
async function readableLessons(tx: Queryable, locale: Locale): Promise<Set<string>> {
  const { rows } = await tx.query<{ lesson_id: string }>(
    `SELECT c.lesson_id FROM learn_lesson_contents c
       JOIN learn_lessons l ON l.id = c.lesson_id AND l.locale = c.locale AND l.current_version = c.version
      WHERE c.locale = $1`, [locale]);
  return new Set(rows.map((r) => r.lesson_id));
}

export function registerLearnRoutes(router: Router, deps: Deps): void {
  const ttlSeconds = deps.config.sessionTtlHours * 3600;

  /** Runs as the learner when there is one, otherwise with no person set —
   *  in which case the database shows free published content only. */
  const asReader = <T>(principal: unknown, fn: (tx: Queryable) => Promise<T>): Promise<T> => {
    const learner = learnerOf(principal);
    return learner ? deps.db.withLearner(learner.userId as string, fn) : deps.db.withSystem(fn);
  };

  router.post("/v1/learn/register", async (ctx) => {
    deps.limiter.check(`register:${clientAddress(ctx.req, deps.config.rateLimit)}`);
    const body = parseBody(registerBody, await readJsonBody(ctx.req));

    const existing = await deps.db.withSystem((tx) => findUserByEmail(tx, body.email));
    if (existing) throw new Conflict("That email already has an account. Sign in instead.");

    let stored;
    try {
      stored = await hashPassword(body.password);
    } catch (err) {
      if (err instanceof WeakPassword) throw new BadRequest(err.message);
      throw err;
    }

    const userId = await deps.db
      .withSystem(async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `SELECT learn_register_learner($1, $2, $3, $4) AS id`,
          [body.email, body.fullName, stored.hash, stored.salt]);
        return (rows[0] as { id: string }).id;
      })
      .catch((err: { code?: string }) => {
        // Two registrations racing for one address: the second loses here.
        if (err.code === "23505") throw new Conflict("That email already has an account. Sign in instead.");
        throw err;
      });

    const { token, tokenHash } = newSessionToken();
    await deps.db.withOrg(LEARN_ORGANIZATION_ID, async (tx) => {
      await createSession(tx, {
        userId,
        organizationId: LEARN_ORGANIZATION_ID,
        tokenHash,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      });
      await recordAudit(tx, {
        actorType: "user",
        actorId: userId,
        action: "learn.register",
        targetType: "user",
        targetId: userId,
        outcome: "allowed",
      });
    });

    sendData(ctx.res, 201, { userId, organizationSlug: LEARN_ORGANIZATION_SLUG, role: "learner" }, {
      "set-cookie": sessionCookie(token, ttlSeconds, deps.config.cookieSecure),
    });
  });

  router.get("/v1/learn/lessons", async (ctx) => {
    const locale = localeOf(ctx);
    const learner = learnerOf(ctx.principal);
    const data = await asReader(ctx.principal, async (tx) => {
      const { rows } = await tx.query<LessonRow>(
        `SELECT ${LESSON_COLUMNS} FROM learn_lessons
          WHERE locale = $1 AND status = 'published' ORDER BY position`, [locale]);
      const readable = await readableLessons(tx, locale);
      const done = learner ? await completedLessons(tx, locale) : new Set<string>();
      return rows.map((l) => ({
        ...lessonSummary(l),
        unlocked: readable.has(l.id),
        completed: done.has(l.id),
      }));
    });
    sendData(ctx.res, 200, { lessons: data, signedIn: learner !== null });
  });

  router.get("/v1/learn/lessons/:id", async (ctx) => {
    const locale = localeOf(ctx);
    const learner = learnerOf(ctx.principal);
    const data = await asReader(ctx.principal, async (tx) => {
      const { rows } = await tx.query<LessonRow>(
        `SELECT ${LESSON_COLUMNS} FROM learn_lessons
          WHERE id = $1 AND locale = $2 AND status = 'published'`, [ctx.params["id"], locale]);
      const lesson = rows[0];
      if (!lesson) throw new NotFound("No such lesson.");

      const content = await tx.query<{ body_md: string; assignment: Assignment; version: number }>(
        `SELECT body_md, assignment, version FROM learn_lesson_contents
          WHERE lesson_id = $1 AND locale = $2 AND version = $3`, [lesson.id, locale, lesson.current_version]);
      const c = content.rows[0];

      let latest = null;
      if (c && learner) {
        const s = await tx.query<{ revision: number; answers: unknown; meets_criteria: boolean; criteria_report: unknown; created_at: Date }>(
          `SELECT revision, answers, meets_criteria, criteria_report, created_at FROM learn_submissions
            WHERE lesson_id = $1 AND locale = $2 ORDER BY revision DESC LIMIT 1`, [lesson.id, locale]);
        const r = s.rows[0];
        if (r) latest = { revision: r.revision, answers: r.answers, meetsCriteria: r.meets_criteria, report: r.criteria_report, submittedAt: r.created_at };
      }

      return {
        ...lessonSummary(lesson),
        videoUrl: c ? lesson.video_url : null,
        // Locked means the database would not serve the content to this
        // person. The page offers sign-in or the programme instead.
        locked: !c,
        body: c ? c.body_md : null,
        assignment: c ? publicAssignment(c.assignment, locale) : null,
        contentVersion: c ? c.version : null,
        latestSubmission: latest,
      };
    });
    sendData(ctx.res, 200, data);
  });

  router.post("/v1/learn/lessons/:id/submissions", async (ctx) => {
    const learner = requireLearner(ctx.principal);
    const body = parseBody(submissionBody, await readJsonBody(ctx.req));
    const locale = body.locale as Locale;
    const lessonId = ctx.params["id"] as string;

    const result = await deps.db.withLearner(learner.userId, async (tx) => {
      const content = await tx.query<{ assignment: Assignment; version: number }>(
        `SELECT c.assignment, c.version FROM learn_lessons l
           JOIN learn_lesson_contents c ON c.lesson_id = l.id AND c.locale = l.locale AND c.version = l.current_version
          WHERE l.id = $1 AND l.locale = $2 AND l.status = 'published'`, [lessonId, locale]);
      const c = content.rows[0];
      if (!c) {
        const exists = await tx.query(
          `SELECT 1 FROM learn_lessons WHERE id = $1 AND locale = $2 AND status = 'published'`, [lessonId, locale]);
        if (exists.rowCount === 0) throw new NotFound("No such lesson.");
        throw new Forbidden("This lesson is part of the paid programme.");
      }

      let answers: Record<string, unknown>;
      try {
        answers = normaliseAnswers(c.assignment, body.answers);
      } catch (err) {
        if (err instanceof InvalidAnswers) throw new BadRequest(err.message);
        throw err;
      }
      const evaluation = evaluate(c.assignment, answers, locale);

      const prev = await tx.query<{ n: number | null }>(
        `SELECT max(revision) AS n FROM learn_submissions WHERE lesson_id = $1 AND locale = $2`, [lessonId, locale]);
      const revision = (prev.rows[0]?.n ?? 0) + 1;

      const inserted = await tx.query<{ id: string; created_at: Date }>(
        `INSERT INTO learn_submissions
           (lesson_id, locale, content_version, revision, answers, meets_criteria, criteria_report)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb)
         RETURNING id, created_at`,
        [lessonId, locale, c.version, revision, JSON.stringify(answers), evaluation.meetsCriteria,
         JSON.stringify(evaluation.report)]);
      const row = inserted.rows[0] as { id: string; created_at: Date };
      return {
        id: row.id,
        revision,
        meetsCriteria: evaluation.meetsCriteria,
        report: evaluation.report,
        submittedAt: row.created_at,
      };
    }).catch((err: { code?: string }) => {
      // Two tabs submitting at the same instant would claim the same revision.
      if (err.code === "23505") throw new Conflict("Another save landed at the same moment. Save again.");
      throw err;
    });

    sendData(ctx.res, 201, result);
  });

  router.get("/v1/learn/lessons/:id/submissions", async (ctx) => {
    const learner = requireLearner(ctx.principal);
    const locale = localeOf(ctx);
    const rows = await deps.db.withLearner(learner.userId, async (tx) => {
      const { rows } = await tx.query<{ id: string; revision: number; content_version: number; meets_criteria: boolean; created_at: Date }>(
        `SELECT id, revision, content_version, meets_criteria, created_at FROM learn_submissions
          WHERE lesson_id = $1 AND locale = $2 ORDER BY revision DESC`, [ctx.params["id"], locale]);
      return rows;
    });
    sendData(ctx.res, 200, {
      submissions: rows.map((r) => ({
        id: r.id, revision: r.revision, contentVersion: r.content_version,
        meetsCriteria: r.meets_criteria, submittedAt: r.created_at,
      })),
    });
  });

  router.get("/v1/learn/progress", async (ctx) => {
    const learner = requireLearner(ctx.principal);
    const locale = localeOf(ctx);
    const data = await deps.db.withLearner(learner.userId, async (tx) => {
      const lessons = await tx.query<{ id: string }>(
        `SELECT id FROM learn_lessons WHERE locale = $1 AND status = 'published' ORDER BY position`, [locale]);
      const done = await completedLessons(tx, locale);
      const unlocked = await readableLessons(tx, locale);
      return {
        total: lessons.rowCount,
        completed: lessons.rows.filter((l) => done.has(l.id)).length,
        lessons: lessons.rows.map((l) => ({ id: l.id, completed: done.has(l.id), unlocked: unlocked.has(l.id) })),
      };
    });
    sendData(ctx.res, 200, data);
  });
}
