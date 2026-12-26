/**
 * Seeding curriculum content, without destroying what learners have done.
 *
 * The content lives in source (src/certification/curriculum.ts) and is pushed
 * into the database on every seed run. That makes the obvious implementation —
 * delete the programme's questions and insert them again — quietly
 * catastrophic: assessment_answers cascades from assessment_questions, so each
 * deploy would erase the answers behind every attempt anyone had ever made.
 *
 * So everything here is an upsert matched on a stable key, and two things are
 * refused outright rather than overwritten:
 *
 *   1. `published`. Whoever publishes a programme is making a decision; a
 *      deploy must not unmake it by shipping the draft flag again.
 *   2. An answer key with graded answers behind it. Changing which option
 *      scores, after attempts have been marked against the old one, rewrites
 *      what those learners were told they got right. If the question is
 *      genuinely wrong it needs a new key and a decision about the attempts,
 *      not a silent correction.
 *
 * Runs as the owner: the certification tables are closed to the application
 * role entirely.
 */

import type { Curriculum, CurriculumQuestion } from "../certification/curriculum.ts";
import type { Queryable } from "./pool.ts";

export interface CurriculumSeedResult {
  readonly programmeKey: string;
  readonly created: boolean;
  readonly published: boolean;
  readonly modules: number;
  readonly questionsInserted: number;
  readonly questionsUpdated: number;
  /** Questions left as they were because marked answers depend on the old key. */
  readonly answerKeysRefused: readonly string[];
}

export async function upsertCurriculum(tx: Queryable, c: Curriculum): Promise<CurriculumSeedResult> {
  /*
   * `published` moves in one direction only: OR, never assignment.
   *
   * A deploy may OPEN a programme the source marks published — that is how a
   * course goes live, from a reviewed commit rather than from someone typing
   * UPDATE against production. A deploy may never CLOSE one. Taking a public
   * course down is a deliberate act with people mid-way through it, and it
   * should take a deliberate hand, not a stale constant in a branch somebody
   * forgot to rebase.
   */
  const programme = await tx.query<{ id: string; published: boolean; inserted: boolean }>(
    `INSERT INTO certification_programmes
       (key, name, description, level, passing_score, max_attempts, validity_months, published)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (key) DO UPDATE SET
       name            = EXCLUDED.name,
       description     = EXCLUDED.description,
       level           = EXCLUDED.level,
       passing_score   = EXCLUDED.passing_score,
       max_attempts    = EXCLUDED.max_attempts,
       validity_months = EXCLUDED.validity_months,
       published       = certification_programmes.published OR EXCLUDED.published,
       updated_at      = now()
     RETURNING id, published, (xmax = 0) AS inserted`,
    [c.key, c.name, c.description, c.level, c.passingScore, c.maxAttempts, c.validityMonths, c.published],
  );
  const row = programme.rows[0] as { id: string; published: boolean; inserted: boolean };
  const programmeId = row.id;

  const refused: string[] = [];
  let inserted = 0;
  let updated = 0;

  for (const m of c.modules) {
    const mod = await tx.query<{ id: string }>(
      `INSERT INTO certification_modules (programme_id, key, position, title, objectives, body)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (programme_id, key) DO UPDATE SET
         position   = EXCLUDED.position,
         title      = EXCLUDED.title,
         objectives = EXCLUDED.objectives,
         body       = EXCLUDED.body
       RETURNING id`,
      [programmeId, m.key, m.position, m.title, [...m.objectives], m.body],
    );
    const moduleId = (mod.rows[0] as { id: string }).id;

    for (const q of m.questions) {
      const outcome = await upsertQuestion(tx, programmeId, moduleId, q);
      if (outcome === "inserted") inserted += 1;
      else if (outcome === "updated") updated += 1;
      else refused.push(q.key);
    }
  }

  for (const q of c.finalQuestions) {
    const outcome = await upsertQuestion(tx, programmeId, null, q);
    if (outcome === "inserted") inserted += 1;
    else if (outcome === "updated") updated += 1;
    else refused.push(q.key);
  }

  return {
    programmeKey: c.key,
    created: row.inserted,
    published: row.published,
    modules: c.modules.length,
    questionsInserted: inserted,
    questionsUpdated: updated,
    answerKeysRefused: refused,
  };
}

type QuestionOutcome = "inserted" | "updated" | "answer-key-refused";

async function upsertQuestion(
  tx: Queryable,
  programmeId: string,
  moduleId: string | null,
  q: CurriculumQuestion,
): Promise<QuestionOutcome> {
  const existing = await tx.query<{ id: string; correct: unknown; marked: string }>(
    `SELECT q.id, q.correct,
            (SELECT count(*) FROM assessment_answers a WHERE a.question_id = q.id) AS marked
       FROM assessment_questions q
      WHERE q.programme_id = $1 AND q.key = $2`,
    [programmeId, q.key],
  );

  const options = JSON.stringify(q.options);
  const correct = JSON.stringify([...q.correct]);

  const found = existing.rows[0];
  if (!found) {
    await tx.query(
      `INSERT INTO assessment_questions
         (programme_id, module_id, key, position, prompt, kind, options, correct, explanation, points)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)`,
      [programmeId, moduleId, q.key, q.position, q.prompt, q.kind, options, correct, q.explanation, q.points],
    );
    return "inserted";
  }

  // Compared as sorted sets: ["a","b"] and ["b","a"] are the same answer key,
  // and a reordering is not a change worth refusing over.
  const storedKey = [...(found.correct as string[])].sort().join(",");
  const newKey = [...q.correct].sort().join(",");
  const changesAnswerKey = storedKey !== newKey;
  const hasMarkedAnswers = Number(found.marked) > 0;

  if (changesAnswerKey && hasMarkedAnswers) {
    /*
     * The answer key is held back, because that is what previous attempts
     * were marked against — and `options` is held back WITH it, because the
     * two are one fact.
     *
     * This nearly shipped the other way. The first version updated the
     * options and kept the old `correct`, on the reasoning that a clearer
     * wording helps the next learner. Then the course's answers were
     * redistributed across the four letters — the texts moved between keys,
     * which is exactly an options change paired with a `correct` change — and
     * applying one without the other would have left production serving the
     * new arrangement and marking against the old key: every learner wrong on
     * every question, with no error anywhere to say so.
     *
     * The prompt and the explanation are still updated. They describe the
     * question rather than decide it, so a better wording costs nobody a mark.
     */
    await tx.query(
      `UPDATE assessment_questions
          SET module_id = $2, position = $3, prompt = $4, kind = $5,
              explanation = $6, points = $7
        WHERE id = $1`,
      [found.id, moduleId, q.position, q.prompt, q.kind, q.explanation, q.points],
    );
    return "answer-key-refused";
  }

  await tx.query(
    `UPDATE assessment_questions
        SET module_id = $2, position = $3, prompt = $4, kind = $5,
            options = $6::jsonb, correct = $7::jsonb, explanation = $8, points = $9
      WHERE id = $1`,
    [found.id, moduleId, q.position, q.prompt, q.kind, options, correct, q.explanation, q.points],
  );
  return "updated";
}
