/**
 * The certification content, checked against the product it describes.
 *
 * A course is a claim about how something behaves, published under the
 * founder's name and attached to a certificate someone shows an employer. The
 * dangerous failure mode is not a typo — it is the course staying confidently
 * correct about a product that has since changed, and teaching people to say
 * things about Adam that are no longer true.
 *
 * So the lesson is compared with the code wherever the code can be consulted:
 * the outcomes it names, the signal strengths it defines, and the limits every
 * result carries. Change what Adam does without changing the course and this
 * file fails.
 *
 * The rest is integrity of the assessment itself — an answer that is not among
 * the options, a question whose key never reaches a learner, a re-seed that
 * would erase what learners have already done.
 */

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { announceSkip } from "./needs-database.ts";
import { ADAM_FOUNDATIONS, CURRICULA, type Curriculum } from "../src/certification/curriculum.ts";
import { OUTCOMES, SIGNAL_STRENGTHS } from "../src/adam/types.ts";
import { LIMITS } from "../src/adam/verify.ts";
import { upsertCurriculum } from "../src/db/curriculum.ts";
import { createDb, type Db } from "../src/db/pool.ts";
import { silentLogger } from "../src/lib/log.ts";

const MODULE_1 = ADAM_FOUNDATIONS.modules[0]!;
const ALL_QUESTIONS = CURRICULA.flatMap((c) => [
  ...c.modules.flatMap((m) => m.questions),
  ...c.finalQuestions,
]);

/* ================================================ the course vs the code == */

describe("what the course teaches matches what Adam does", () => {
  test("every outcome the lesson names is one the detector can actually reach", () => {
    // Pulled out of the prose by shape, so a renamed outcome is caught even
    // where it appears in a sentence nobody thought to update.
    const named = new Set(
      [...MODULE_1.body.matchAll(/`([a-z]+(?:-[a-z]+)+)`/g)].map((m) => m[1] as string),
    );
    const outcomeShaped = [...named].filter((n) => n.includes("indicator") || n.includes("evidence"));

    assert.ok(outcomeShaped.length >= 4, `expected the lesson to name the outcomes; found ${outcomeShaped}`);
    for (const n of outcomeShaped) {
      assert.ok(
        (OUTCOMES as readonly string[]).includes(n),
        `the lesson teaches an outcome "${n}" that the detector cannot produce`,
      );
    }
  });

  test("all four outcomes are taught, not just the comfortable ones", () => {
    for (const outcome of OUTCOMES) {
      assert.ok(
        MODULE_1.body.includes(outcome),
        `module 1 never mentions "${outcome}" — a practitioner would not recognise it in a result`,
      );
    }
  });

  test("the signal strengths named in the lesson are the ones the code defines", () => {
    // The lesson lists them in one sentence; this asserts that list is whole
    // and contains nothing invented.
    for (const strength of SIGNAL_STRENGTHS) {
      assert.ok(MODULE_1.body.includes(strength), `module 1 omits the "${strength}" strength`);
    }
    for (const invented of ["definitive", "probable", "certain", "likely-generated"]) {
      assert.ok(
        !new RegExp(`strength[^.]{0,40}${invented}`, "i").test(MODULE_1.body),
        `module 1 describes a strength "${invented}" that does not exist`,
      );
    }
  });

  test("the three limits it teaches are the three every result carries", () => {
    /*
     * Compared on the substance rather than the exact sentence, because the
     * lesson restates them in its own voice. Each limit contributes a phrase
     * that must survive any rewording on either side.
     */
    assert.equal(LIMITS.length, 3, "the limits changed shape; module 1 teaches exactly three");

    const body = MODULE_1.body.toLowerCase();
    const required: [string, readonly string[]][] = [
      ["who created the content", ["does not establish who created the content"]],
      ["whether what it depicts is true", ["whether what the content depicts is true"]],
      ["absence is not authenticity", ["absence of a marker is not evidence of authenticity"]],
    ];
    for (const [label, phrases] of required) {
      assert.ok(
        phrases.some((p) => body.includes(p.toLowerCase())),
        `module 1 does not teach the limit: ${label}`,
      );
    }

    /*
     * And the reverse direction: each limit the product actually carries must
     * be represented, so adding a fourth limit without teaching it fails here.
     *
     * Compared on the clause rather than the sentence. The result says "This
     * does not establish…" and the lesson says "It does not establish…" — the
     * leading pronoun is voice, not substance, and matching on it would make
     * this guard fire on a rewrite that changed nothing that matters.
     */
    for (const limit of LIMITS) {
      const clause = limit
        .toLowerCase()
        .split(":")[0]!
        .replace(/^(this|it)\s+/, "")
        .replace(/[.]/g, "")
        .trim()
        .slice(0, 44);
      assert.ok(body.includes(clause), `the result carries a limit module 1 never mentions: "${limit}"`);
    }
  });

  test("the lesson states that the absence of a marker is not authenticity, emphatically", () => {
    // The single most expensive misreading in this work, and the reason the
    // module exists. If a rewrite ever softens it, this fails.
    const body = MODULE_1.body.toLowerCase();
    assert.ok(body.includes("not a finding of authenticity"));
    assert.ok(body.includes("absence of a marker is not evidence of authenticity"));
  });
});

/* ======================================================== honesty guards == */

describe("the course does not overclaim", () => {
  test("it quotes no accuracy or confidence percentage", () => {
    /*
     * An honesty guard. No labelled corpus has been run against this
     * detector, so any percentage in the teaching material would be invented —
     * and a course that invents its numbers teaches people to accept invented
     * numbers.
     */
    const prose = [MODULE_1.body, ...MODULE_1.objectives, ADAM_FOUNDATIONS.description].join("\n");
    for (const m of prose.matchAll(/(\d+(?:\.\d+)?)\s*%/g)) {
      const around = prose.slice(Math.max(0, m.index - 90), m.index + 40);
      // The one legitimate use is quoting the invented figure in order to
      // refuse it, and the passing mark.
      assert.ok(
        /invent|would imply|do not have|passing|pass mark|"8\d%"|85% likely/i.test(around),
        `module 1 quotes "${m[0]}" as if it were measured: …${around.trim()}…`,
      );
    }
  });

  test("it claims no accreditation or official recognition", () => {
    const prose = [MODULE_1.body, ADAM_FOUNDATIONS.description, ADAM_FOUNDATIONS.name].join("\n").toLowerCase();
    for (const word of ["accredited by", "approved by", "recognised by", "endorsed by", "certified by"]) {
      assert.ok(!prose.includes(word), `the course claims recognition it does not have: "${word}"`);
    }
  });

  test("it does not teach that Adam identifies people", () => {
    const body = MODULE_1.body.toLowerCase();
    assert.ok(body.includes("does not identify a speaker from their voice"));
    assert.ok(!/identifies the (creator|speaker|author)/.test(body));
  });

  test("the programme ships as a draft, so nobody can be awarded from it yet", () => {
    /*
     * One module of ten. `grade_assessment` refuses an unpublished programme,
     * so this flag is what stops an incomplete course issuing credentials —
     * and issuance additionally needs a passing FINAL attempt, which cannot
     * happen while there are no final questions.
     */
    assert.equal(ADAM_FOUNDATIONS.published, false);
    assert.equal(ADAM_FOUNDATIONS.finalQuestions.length, 0);
  });
});

/* ================================================== assessment integrity == */

describe("the assessment is answerable and marked fairly", () => {
  test("every correct key is one of the options offered", () => {
    for (const q of ALL_QUESTIONS) {
      const keys = new Set(q.options.map((o) => o.key));
      for (const c of q.correct) {
        assert.ok(keys.has(c), `question "${q.key}" marks "${c}" correct, which is not an option`);
      }
    }
  });

  test("a single-answer question has one answer and a multiple has more than one", () => {
    for (const q of ALL_QUESTIONS) {
      if (q.kind === "single") {
        assert.equal(q.correct.length, 1, `"${q.key}" is single but has ${q.correct.length} answers`);
      } else {
        assert.ok(q.correct.length >= 2, `"${q.key}" is multiple but has one answer — it is a single`);
      }
    }
  });

  test("no question can be passed by selecting everything", () => {
    // Grading is an exact set match, so selecting all options never scores.
    // Asserted anyway: a question whose answer IS every option would make that
    // strategy work.
    for (const q of ALL_QUESTIONS) {
      assert.notEqual(q.correct.length, q.options.length, `"${q.key}" marks every option correct`);
    }
  });

  test("every question explains itself, so a wrong answer teaches something", () => {
    for (const q of ALL_QUESTIONS) {
      assert.ok(q.explanation.length > 40, `"${q.key}" has no real explanation`);
    }
  });

  test("question keys are unique and positions do not collide", () => {
    const keys = ALL_QUESTIONS.map((q) => q.key);
    assert.equal(new Set(keys).size, keys.length, "two questions share a key; seeding would overwrite one");
    for (const c of CURRICULA) {
      for (const m of c.modules) {
        const positions = m.questions.map((q) => q.position);
        assert.equal(new Set(positions).size, positions.length, `module "${m.key}" has colliding positions`);
      }
    }
  });

  test("the pass mark is reachable and is not a formality", () => {
    const total = MODULE_1.questions.reduce((n, q) => n + q.points, 0);
    assert.ok(total > 0);
    const needed = Math.ceil((ADAM_FOUNDATIONS.passingScore / 100) * total);
    assert.ok(needed > total / 2, "a pass mark at or below half is not a demonstration of competence");
    assert.ok(needed < total, "requiring every mark leaves no room for one misread question");
  });

  test("the module states what it is for", () => {
    assert.ok(MODULE_1.objectives.length >= 3);
    for (const o of MODULE_1.objectives) assert.ok(o.length > 30, `thin objective: "${o}"`);
    assert.ok(MODULE_1.body.length > 3000, "module 1 is too short to teach anything");
  });
});

/* ====================================================== seeding behaviour == */

const ADMIN = process.env["ADMIN_DATABASE_URL"];
const describeDb = ADMIN ? describe : describe.skip;
if (!ADMIN) announceSkip("curriculum seeding");

describeDb("seeding curriculum content", () => {
  let db: Db;
  let key: string;
  let draft: Curriculum;

  const programmeId = () =>
    db.withSystem(async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `SELECT id FROM certification_programmes WHERE key = $1`, [key]);
      return (rows[0] as { id: string }).id;
    });

  const questionCount = async () =>
    db.withSystem(async (tx) => {
      const { rows } = await tx.query<{ n: string }>(
        `SELECT count(*) AS n FROM assessment_questions WHERE programme_id = $1`, [await programmeId()]);
      return Number((rows[0] as { n: string }).n);
    });

  before(async () => {
    db = createDb(ADMIN as string, silentLogger, 4);
    // The real content under a throwaway key, so these tests exercise the
    // actual curriculum without touching the real programme's rows.
    key = `curriculum-test-${randomUUID().slice(0, 8)}`;
    draft = { ...ADAM_FOUNDATIONS, key };
    await db.withSystem((tx) => upsertCurriculum(tx, draft));
  });

  after(async () => {
    await db.withSystem((tx) => tx.query(`DELETE FROM certification_programmes WHERE key = $1`, [key]));
    await db.close();
  });

  test("a second run changes nothing and duplicates nothing", async () => {
    const before = await questionCount();
    const again = await db.withSystem((tx) => upsertCurriculum(tx, draft));
    assert.equal(again.created, false);
    assert.equal(again.questionsInserted, 0);
    assert.equal(again.questionsUpdated, MODULE_1.questions.length);
    assert.equal(await questionCount(), before);
  });

  test("re-seeding does not erase what a learner has already done", async () => {
    /*
     * The reason this file exists at all. assessment_answers cascades from
     * assessment_questions, so a seed implemented as delete-and-reinsert would
     * destroy every recorded answer on every deploy — silently, and with no
     * way to get them back.
     */
    const pid = await programmeId();
    const learner = randomUUID();
    await db.withSystem(async (tx) => {
      await tx.query(
        `INSERT INTO users (id, email, password_hash, full_name) VALUES ($1, $2, 'x', 'Seed Learner')`,
        [learner, `${learner}@example.test`]);
      await tx.query(`UPDATE certification_programmes SET published = true WHERE id = $1`, [pid]);
    });

    const moduleKey = MODULE_1.key;
    const questions = await db.withSystem((tx) =>
      tx.query<{ question_id: string }>(`SELECT * FROM assessment_questions_for($1, $2)`, [key, moduleKey]));
    const responses = questions.rows.map((r) => ({ questionId: r.question_id, keys: ["a"] }));
    await db.withSystem((tx) =>
      tx.query(`SELECT * FROM grade_assessment($1, $2, $3, $4::jsonb)`,
        [learner, key, moduleKey, JSON.stringify(responses)]));

    const answersBefore = await db.withSystem(async (tx) => {
      const { rows } = await tx.query<{ n: string }>(
        `SELECT count(*) AS n FROM assessment_answers a
           JOIN assessment_attempts t ON t.id = a.attempt_id WHERE t.user_id = $1`, [learner]);
      return Number((rows[0] as { n: string }).n);
    });
    assert.ok(answersBefore > 0, "the fixture did not record any answers");

    await db.withSystem((tx) => upsertCurriculum(tx, draft));

    const answersAfter = await db.withSystem(async (tx) => {
      const { rows } = await tx.query<{ n: string }>(
        `SELECT count(*) AS n FROM assessment_answers a
           JOIN assessment_attempts t ON t.id = a.attempt_id WHERE t.user_id = $1`, [learner]);
      return Number((rows[0] as { n: string }).n);
    });
    assert.equal(answersAfter, answersBefore, "re-seeding destroyed recorded answers");
  });

  test("an answer key with marked answers behind it is not rewritten", async () => {
    // By this point the previous test has marked answers against every
    // question. Changing what scores would rewrite what those learners were
    // told they got right.
    const first = MODULE_1.questions[0]!;
    const tampered: Curriculum = {
      ...draft,
      modules: [{
        ...MODULE_1,
        questions: [
          { ...first, correct: ["a"], prompt: `${first.prompt} (reworded)` },
          ...MODULE_1.questions.slice(1),
        ],
      }],
    };

    const result = await db.withSystem((tx) => upsertCurriculum(tx, tampered));
    assert.ok(result.answerKeysRefused.includes(first.key), "the answer key was silently changed");

    const stored = await db.withSystem(async (tx) => {
      const { rows } = await tx.query<{ correct: string[]; prompt: string }>(
        `SELECT correct, prompt FROM assessment_questions WHERE programme_id = $1 AND key = $2`,
        [await programmeId(), first.key]);
      return rows[0] as { correct: string[]; prompt: string };
    });
    assert.deepEqual([...stored.correct].sort(), [...first.correct].sort(), "the answer key moved");
    // The wording still improves: only `correct` is held back.
    assert.match(stored.prompt, /\(reworded\)$/);
  });

  test("a deploy cannot unpublish a programme someone published", async () => {
    // The previous test published this one. Seeding the draft again must not
    // take it back down.
    const again = await db.withSystem((tx) => upsertCurriculum(tx, draft));
    assert.equal(draft.published, false, "fixture should be seeding a draft");
    assert.equal(again.published, true, "re-seeding reverted a published programme to a draft");
  });

  test("the answer key never leaves the database", async () => {
    /*
     * The route a learner's client calls reads this function, and it has no
     * `correct` column at all — so the key cannot be leaked by a careless
     * serialiser, because it is never in the result set to begin with.
     */
    const { rows } = await db.withSystem((tx) =>
      tx.query<Record<string, unknown>>(`SELECT * FROM assessment_questions_for($1, $2)`, [key, MODULE_1.key]));
    assert.ok(rows.length > 0);
    for (const r of rows) {
      assert.ok(!("correct" in r), "the learner-facing question list exposes the answer key");
    }
  });

  test("answering module 1 correctly passes it, and guessing does not", async () => {
    const correctLearner = randomUUID();
    const guessingLearner = randomUUID();
    await db.withSystem(async (tx) => {
      for (const [id, name] of [[correctLearner, "Correct"], [guessingLearner, "Guessing"]] as const) {
        await tx.query(
          `INSERT INTO users (id, email, password_hash, full_name) VALUES ($1, $2, 'x', $3)`,
          [id, `${id}@example.test`, name]);
      }
    });

    const listed = await db.withSystem((tx) =>
      tx.query<{ question_id: string; ordinal: number }>(
        `SELECT * FROM assessment_questions_for($1, $2)`, [key, MODULE_1.key]));
    const byOrdinal = new Map(listed.rows.map((r) => [r.ordinal, r.question_id]));

    const answerKey = MODULE_1.questions.map((q) => ({
      questionId: byOrdinal.get(q.position) as string,
      keys: [...q.correct],
    }));

    const graded = await db.withSystem((tx) =>
      tx.query<{ score: string; passed: boolean }>(
        `SELECT * FROM grade_assessment($1, $2, $3, $4::jsonb)`,
        [correctLearner, key, MODULE_1.key, JSON.stringify(answerKey)]));
    const pass = graded.rows[0] as { score: string; passed: boolean };
    assert.equal(Number(pass.score), 100);
    assert.equal(pass.passed, true);

    // Selecting every option on every question: the strategy an exact set
    // match exists to defeat.
    const everything = MODULE_1.questions.map((q) => ({
      questionId: byOrdinal.get(q.position) as string,
      keys: q.options.map((o) => o.key),
    }));
    const guessed = await db.withSystem((tx) =>
      tx.query<{ score: string; passed: boolean }>(
        `SELECT * FROM grade_assessment($1, $2, $3, $4::jsonb)`,
        [guessingLearner, key, MODULE_1.key, JSON.stringify(everything)]));
    const fail = guessed.rows[0] as { score: string; passed: boolean };
    assert.equal(Number(fail.score), 0);
    assert.equal(fail.passed, false);
  });
});
