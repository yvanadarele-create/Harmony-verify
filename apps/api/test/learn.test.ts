import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

import { announceSkip } from "./needs-database.ts";
import { loadConfig } from "../src/config.ts";
import { createDb, type Db } from "../src/db/pool.ts";
import { createRequestHandler } from "../src/http/server.ts";
import { createRateLimiter } from "../src/http/rate-limit.ts";
import { silentLogger } from "../src/lib/log.ts";
import {
  ASSIGNMENTS,
  countSentences,
  evaluate,
  InvalidAnswers,
  normaliseAnswers,
} from "../src/learn/assignments.ts";
import {
  ContentError,
  FOUNDER_MARKER,
  importLessons,
  learnerScript,
  publishLesson,
  readLessonDir,
  type ParsedLesson,
} from "../src/learn/content.ts";
import { grantEntitlement, revokeEntitlement } from "../src/learn/admin.ts";
import { LEARN_ORGANIZATION_ID } from "../src/learn/platform.ts";

/**
 * The learning platform's foundation.
 *
 * The unit tests pin the content import and the completion checks. The
 * database tests try to break each access rule as the real application role —
 * reading paid content without paying, granting oneself access, rewriting
 * submitted work, reading someone else's — because those rules live in
 * Postgres and only a real server enforces them.
 */

const LESSON_DIR = fileURLToPath(new URL("../../../docs/direction-to-creation/videos", import.meta.url));

const S2 = "Première phrase complète ici. Deuxième phrase complète là.";

/** Answers that meet every check of dtc-02. */
const completeInventory = () => ({
  knowledge: ["budget", "agriculture", "lettres officielles", "football", "génie civil"],
  skills: [1, 2, 3].map((i) => ({ skill: `compétence ${i}`, proof: `fait pour un client en 2026, ${i}` })),
  experiences: [1, 2, 3].map((i) => ({ experience: `expérience ${i}`, learned: `appris ${i}` })),
  interests: ["technologie", "éducation", "design"],
  gaps: [1, 2, 3].map((i) => ({ gap: `lacune ${i}`, action: `action ${i}` })),
  linkedToVision: true,
});

/* ================================================================ unit == */

describe("lesson content import", () => {
  test("all twelve production documents parse into lessons with an assignment", async () => {
    const lessons = await readLessonDir(LESSON_DIR);
    assert.equal(lessons.length, 12);
    for (const l of lessons) {
      assert.ok(ASSIGNMENTS[l.id], `${l.file} has no assignment`);
      assert.ok(l.title.length > 0 && l.centralQuestion.length > 0 && l.objective.length > 0, l.file);
      assert.ok(l.durationLabel, `${l.file} has no duration`);
    }
    assert.deepEqual(
      lessons.filter((l) => l.access === "free").map((l) => `${l.id}.${l.locale}`).sort(),
      ["dtc-01.en", "dtc-01.fr"],
      "only video 1 is free",
    );
  });

  test("the founder's story passages are still marked, so nothing can be published yet", async () => {
    // This is the state today: every script reserves a place for a real
    // story of the founder's and invents none. When she fills one in, its
    // marker disappears and that lesson becomes publishable.
    const lessons = await readLessonDir(LESSON_DIR);
    for (const l of lessons) assert.ok(FOUNDER_MARKER.test(l.bodyMd), `${l.file}: marker expected`);
  });

  test("the learner's script drops delivery cues and timings and keeps the words", () => {
    const out = learnerScript([
      "*Indications entre crochets = jeu.*",
      "### Scène 1 — Accroche (0:00 – 0:20)",
      "Bonjour.",
      "[pause d'une seconde]",
      "### Scene 2 — Hook",
      "Hello.",
    ].join("\n"));
    assert.equal(out, "### Accroche\nBonjour.\n### Hook\nHello.");
  });
});

describe("assignment checks", () => {
  test("sentences are counted forgivingly", () => {
    assert.equal(countSentences("Oui."), 0, "one word is not a sentence");
    assert.equal(countSentences(S2), 2);
    assert.equal(countSentences("Une ligne sans point\nune autre ligne ici"), 2);
  });

  test("an empty vision is saved as incomplete, not rejected", () => {
    const e = evaluate(ASSIGNMENTS["dtc-01"]!, {}, "fr");
    assert.equal(e.meetsCriteria, false);
    assert.ok(e.report.some((r) => r.field === "who" && !r.ok && r.message === "à remplir"));
  });

  test("a complete vision passes, and the optional reflection is not required", () => {
    const a = ASSIGNMENTS["dtc-01"]!;
    const answers = normaliseAnswers(a, { who: S2, work: S2, problems: S2, skills: S2, day: S2, meOrOthers: true });
    const e = evaluate(a, answers, "en");
    assert.equal(e.meetsCriteria, true, JSON.stringify(e.report));
  });

  test("a skill without proof does not count", () => {
    const a = ASSIGNMENTS["dtc-02"]!;
    const answers = completeInventory();
    answers.skills[2] = { skill: "compétence 3", proof: "" };
    const e = evaluate(a, normaliseAnswers(a, answers), "fr");
    assert.equal(e.meetsCriteria, false);
    assert.ok(e.report.some((r) => r.field === "skills" && !r.ok));
  });

  test("exactly one riskiest assumption", () => {
    const a = ASSIGNMENTS["dtc-04"]!;
    const base = {
      problem: "Les étudiants perdent du temps.", customer: S2,
      value: "Un repas fiable livré à midi sans attendre.", delivery: "Livraison à pied.",
      payment: "Mobile money à la commande.", unitCost: "Environ 600 francs",
      riskiestWhy: "Sans paiement, rien ne tient.",
    };
    const assumptions = (risky: number[]) =>
      [0, 1, 2, 3, 4].map((i) => ({ assumption: `hypothèse ${i}`, riskiest: risky.includes(i) }));
    assert.equal(evaluate(a, normaliseAnswers(a, { ...base, assumptions: assumptions([2]) }), "fr").meetsCriteria, true);
    assert.equal(evaluate(a, normaliseAnswers(a, { ...base, assumptions: assumptions([]) }), "fr").meetsCriteria, false);
    assert.equal(evaluate(a, normaliseAnswers(a, { ...base, assumptions: assumptions([1, 2]) }), "fr").meetsCriteria, false);
  });

  test("a project scored 1 on honesty cannot be the chosen one", () => {
    const a = ASSIGNMENTS["dtc-05"]!;
    const project = (name: string, honesty: number, chosen: boolean) =>
      ({ name, value: 3, direction: 3, edge: 3, durability: 3, honesty, chosen });
    const base = { justification: "Première raison ici. Deuxième raison là. Troisième raison enfin.", referencesEarlierWork: true };
    const bad = evaluate(a, normaliseAnswers(a, { ...base, projects: [project("A", 1, true), project("B", 3, false)] }), "en");
    assert.equal(bad.meetsCriteria, false);
    assert.ok(bad.report.some((r) => r.field === "projects.honesty" && !r.ok));
    const good = evaluate(a, normaliseAnswers(a, { ...base, projects: [project("A", 1, false), project("B", 3, true)] }), "en");
    assert.equal(good.meetsCriteria, true, JSON.stringify(good.report));
  });

  test("the test plan needs a number in its success criterion, and the honesty commitment", () => {
    const a = ASSIGNMENTS["dtc-06"]!;
    const plan = {
      assumption: "Les étudiants paieraient.", test: "Dix repas par jour pendant cinq jours.",
      criterion: "Au moins 30 repas payés", budget: "Pas de logo, pas de site.", honesty: true,
      result: "22 repas payés", feedback: ["a", "b", "c", "d", "e"], decision: "adjust", decisionWhy: "Le prix freine.",
    };
    assert.equal(evaluate(a, normaliseAnswers(a, plan), "fr").meetsCriteria, true);
    assert.equal(evaluate(a, normaliseAnswers(a, { ...plan, criterion: "beaucoup de repas" }), "fr").meetsCriteria, false);
    assert.equal(evaluate(a, normaliseAnswers(a, { ...plan, honesty: false }), "fr").meetsCriteria, false);
  });

  test("malformed answers are refused outright", () => {
    const a = ASSIGNMENTS["dtc-01"]!;
    assert.throws(() => normaliseAnswers(a, { unknown: "x" }), InvalidAnswers);
    assert.throws(() => normaliseAnswers(a, { who: 42 }), InvalidAnswers);
    assert.throws(() => normaliseAnswers(a, { who: "x".repeat(5001) }), InvalidAnswers);
    assert.throws(() => normaliseAnswers(a, []), InvalidAnswers);
    assert.throws(() => normaliseAnswers(ASSIGNMENTS["dtc-05"]!, { projects: [{ name: "A", value: 4 }] }), InvalidAnswers);
  });
});

/* ============================================================ database == */

const DATABASE_URL = process.env["DATABASE_URL"];
const ADMIN_URL = process.env["ADMIN_DATABASE_URL"];
announceSkip("learning platform against PostgreSQL");
const describeDb = DATABASE_URL ? describe : describe.skip;

describeDb("learning platform: access rules enforced by the database", () => {
  let db: Db;
  let owner: Db;
  let server: Server;
  let base: string;

  /** The real lessons with the founder passages removed, as if completed —
   *  so the publish rule can be exercised without editing the real scripts. */
  const completed = (l: ParsedLesson): ParsedLesson => ({
    ...l,
    bodyMd: l.bodyMd.split("\n").filter((line) => !line.startsWith(">")).join("\n"),
  });

  before(async () => {
    process.env["AI_PROVIDER"] ??= "mock";
    process.env["AI_MODEL"] ??= "mock-deterministic-v1";
    const config = loadConfig();
    db = createDb(config.databaseUrl, silentLogger, 4);
    owner = createDb(ADMIN_URL ?? config.databaseUrl, silentLogger, 2);
    const handler = createRequestHandler({
      db, config, log: silentLogger, limiter: createRateLimiter({ max: 100_000, windowMs: 60_000 }),
    });
    server = createServer((q, s) => void handler(q, s));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // dtc-01 and dtc-02 in French, completed and published. dtc-03 imported
    // with its founder passage still marked, and left as a draft.
    const all = await readLessonDir(LESSON_DIR);
    const fr = (id: string) => all.find((l) => l.id === id && l.locale === "fr") as ParsedLesson;
    await owner.withSystem((tx) => importLessons(tx, [completed(fr("dtc-01")), completed(fr("dtc-02")), fr("dtc-03")]));
    await owner.withSystem((tx) => publishLesson(tx, "dtc-01", "fr"));
    await owner.withSystem((tx) => publishLesson(tx, "dtc-02", "fr"));
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await db.close();
    await owner.close();
  });

  async function call(path: string, init: { method?: string; body?: unknown; cookie?: string } = {}) {
    const headers: Record<string, string> = {};
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.cookie) headers["cookie"] = init.cookie;
    const res = await fetch(`${base}${path}`, {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body, headers: res.headers };
  }

  async function newLearner() {
    const email = `learner-${randomUUID().slice(0, 8)}@example.test`;
    const r = await call("/v1/learn/register", { body: { email, fullName: "Test Learner", password: "learner-password-long" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const cookie = (r.headers.getSetCookie?.()[0] ?? "").split(";")[0] as string;
    return { email, cookie, userId: r.body.data.userId as string };
  }

  test("a learner registers, signs in, and holds no permission in the evaluation product", async () => {
    const l = await newLearner();
    const me = await call("/v1/auth/me", { cookie: l.cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.data.role, "learner");
    assert.equal(me.body.data.organizationId, LEARN_ORGANIZATION_ID);
    assert.deepEqual(me.body.data.permissions, []);
    // And so the evaluation API refuses them.
    const evals = await call("/v1/evaluations", { cookie: l.cookie });
    assert.ok([403, 404].includes(evals.status), `expected refusal, got ${evals.status}`);
    // Signing in again works through the ordinary sign-in.
    const again = await call("/v1/auth/session", { body: { email: l.email, password: "learner-password-long" } });
    assert.equal(again.status, 200);
  });

  test("an address that already has an account cannot register again", async () => {
    const l = await newLearner();
    const r = await call("/v1/learn/register", { body: { email: l.email, fullName: null, password: "another-password-long" } });
    assert.equal(r.status, 409);
  });

  test("the catalogue shows published lessons only; the free one is unlocked, the paid one is not", async () => {
    const anon = await call("/v1/learn/lessons?locale=fr");
    assert.equal(anon.status, 200);
    const ids = anon.body.data.lessons.map((l: any) => l.id);
    assert.ok(ids.includes("dtc-01") && ids.includes("dtc-02"));
    assert.ok(!ids.includes("dtc-03"), "a draft is not listed");
    const byId = Object.fromEntries(anon.body.data.lessons.map((l: any) => [l.id, l]));
    assert.equal(byId["dtc-01"].unlocked, true);
    assert.equal(byId["dtc-02"].unlocked, false);

    const free = await call("/v1/learn/lessons/dtc-01?locale=fr");
    assert.equal(free.body.data.locked, false);
    assert.ok(free.body.data.body.length > 100);
    assert.equal(free.body.data.assignment.fields[0].key, "who");
    assert.equal(free.body.data.videoUrl, null, "no video is hosted yet, and the API says so");

    const draft = await call("/v1/learn/lessons/dtc-03?locale=fr");
    assert.equal(draft.status, 404);
  });

  test("paid content stays locked without an entitlement, at the API and in the database", async () => {
    const l = await newLearner();
    const page = await call("/v1/learn/lessons/dtc-02?locale=fr", { cookie: l.cookie });
    assert.equal(page.status, 200);
    assert.equal(page.body.data.locked, true);
    assert.equal(page.body.data.body, null);
    assert.equal(page.body.data.assignment, null);

    const submit = await call("/v1/learn/lessons/dtc-02/submissions", { cookie: l.cookie, body: { locale: "fr", answers: completeInventory() } });
    assert.equal(submit.status, 403);

    // Even SQL that asks for the content directly gets nothing.
    const rows = await db.withLearner(l.userId, (tx) =>
      tx.query(`SELECT body_md FROM learn_lesson_contents WHERE lesson_id = 'dtc-02'`));
    assert.equal(rows.rowCount, 0);
  });

  test("the application cannot grant access, even to the person it is acting for", async () => {
    const l = await newLearner();
    await assert.rejects(
      db.withLearner(l.userId, (tx) =>
        tx.query(`INSERT INTO learn_entitlements (user_id, product, source, reference, granted_by)
                  VALUES ($1, 'dtc-series', 'payment', 'forged', 'browser')`, [l.userId])),
      /permission denied/,
    );
    await assert.rejects(
      db.withLearner(l.userId, (tx) =>
        tx.query(`UPDATE learn_lessons SET access = 'free' WHERE id = 'dtc-02'`)),
      /permission denied/,
    );
  });

  test("an audited grant unlocks the programme; checks decide completion; revoking locks it again", async () => {
    const l = await newLearner();
    const g = await owner.withOrg(LEARN_ORGANIZATION_ID, (tx) =>
      grantEntitlement(tx, { email: l.email, grantedBy: "test operator", reason: "test grant" }));
    assert.equal(g.alreadyHad, false);
    const audit = await owner.withOrg(LEARN_ORGANIZATION_ID, (tx) =>
      tx.query(`SELECT reason FROM audit_events WHERE action = 'learn.entitlement.grant' AND target_id = $1`, [g.entitlementId]));
    assert.equal(audit.rowCount, 1);

    const page = await call("/v1/learn/lessons/dtc-02?locale=fr", { cookie: l.cookie });
    assert.equal(page.body.data.locked, false);

    // Incomplete work is saved, and reported as incomplete.
    const partial = await call("/v1/learn/lessons/dtc-02/submissions", {
      cookie: l.cookie, body: { locale: "fr", answers: { knowledge: ["budget"] } },
    });
    assert.equal(partial.status, 201, JSON.stringify(partial.body));
    assert.equal(partial.body.data.revision, 1);
    assert.equal(partial.body.data.meetsCriteria, false);

    // The client cannot claim completion: an extra field is refused.
    const forged = await call("/v1/learn/lessons/dtc-02/submissions", {
      cookie: l.cookie, body: { locale: "fr", answers: { ...completeInventory(), meetsCriteria: true } },
    });
    assert.equal(forged.status, 400);

    const full = await call("/v1/learn/lessons/dtc-02/submissions", {
      cookie: l.cookie, body: { locale: "fr", answers: completeInventory() },
    });
    assert.equal(full.status, 201);
    assert.equal(full.body.data.revision, 2);
    assert.equal(full.body.data.meetsCriteria, true, JSON.stringify(full.body.data.report));

    const progress = await call("/v1/learn/progress?locale=fr", { cookie: l.cookie });
    const p2 = progress.body.data.lessons.find((x: any) => x.id === "dtc-02");
    assert.equal(p2.completed, true);
    assert.equal(progress.body.data.completed, 1);

    const history = await call("/v1/learn/lessons/dtc-02/submissions?locale=fr", { cookie: l.cookie });
    assert.deepEqual(history.body.data.submissions.map((s: any) => s.revision), [2, 1], "both revisions are kept");

    await owner.withOrg(LEARN_ORGANIZATION_ID, (tx) =>
      revokeEntitlement(tx, { email: l.email, revokedBy: "test operator", reason: "test revoke" }));
    const after = await call("/v1/learn/lessons/dtc-02?locale=fr", { cookie: l.cookie });
    assert.equal(after.body.data.locked, true);
  });

  test("submitted work cannot be rewritten or deleted by the application", async () => {
    const l = await newLearner();
    const r = await call("/v1/learn/lessons/dtc-01/submissions", {
      cookie: l.cookie, body: { locale: "fr", answers: { who: S2 } },
    });
    assert.equal(r.status, 201);
    await assert.rejects(
      db.withLearner(l.userId, (tx) => tx.query(`UPDATE learn_submissions SET meets_criteria = true`)),
      /permission denied/,
    );
    await assert.rejects(
      db.withLearner(l.userId, (tx) => tx.query(`DELETE FROM learn_submissions`)),
      /permission denied/,
    );
  });

  test("one learner cannot see or write another learner's work", async () => {
    const a = await newLearner();
    const b = await newLearner();
    await call("/v1/learn/lessons/dtc-01/submissions", { cookie: a.cookie, body: { locale: "fr", answers: { who: S2 } } });

    const seen = await db.withLearner(b.userId, (tx) =>
      tx.query(`SELECT 1 FROM learn_submissions WHERE user_id = $1`, [a.userId]));
    assert.equal(seen.rowCount, 0);

    await assert.rejects(
      db.withLearner(b.userId, (tx) =>
        tx.query(`INSERT INTO learn_submissions (user_id, lesson_id, locale, content_version, revision, answers, meets_criteria, criteria_report)
                  VALUES ($1, 'dtc-01', 'fr', 1, 99, '{}', true, '[]')`, [a.userId])),
      /row-level security/,
    );

    const bHistory = await call("/v1/learn/lessons/dtc-01/submissions?locale=fr", { cookie: b.cookie });
    assert.equal(bHistory.body.data.submissions.length, 0);
  });

  test("a member of another organization is told this is not their session", async () => {
    const id = randomUUID().slice(0, 8);
    const r = await call("/v1/auth/register", {
      body: { organizationName: `Org ${id}`, organizationSlug: `org-${id}`, email: `org-${id}@example.test`, fullName: null, password: "org-password-long-enough" },
    });
    assert.equal(r.status, 201);
    const cookie = (r.headers.getSetCookie?.()[0] ?? "").split(";")[0] as string;
    const p = await call("/v1/learn/progress?locale=fr", { cookie });
    assert.equal(p.status, 403);
    const anon = await call("/v1/learn/progress?locale=fr");
    assert.equal(anon.status, 401);
  });

  test("a lesson with a founder passage still marked cannot be published", async () => {
    await assert.rejects(owner.withSystem((tx) => publishLesson(tx, "dtc-03", "fr")), ContentError);
    const { rows } = await owner.withSystem((tx) =>
      tx.query<{ status: string }>(`SELECT status FROM learn_lessons WHERE id = 'dtc-03' AND locale = 'fr'`));
    assert.equal(rows[0]?.status, "draft");
  });

  test("editing a published lesson adds a version and leaves the old one for earlier work", async () => {
    const all = await readLessonDir(LESSON_DIR);
    const l = completed(all.find((x) => x.id === "dtc-01" && x.locale === "fr") as ParsedLesson);
    const before = await owner.withSystem((tx) =>
      tx.query<{ v: number }>(`SELECT current_version AS v FROM learn_lessons WHERE id = 'dtc-01' AND locale = 'fr'`));
    const out = await owner.withSystem((tx) => importLessons(tx, [{ ...l, bodyMd: `${l.bodyMd}\n\nUne phrase de plus.` }]));
    assert.equal(out[0]?.action, "new-version");
    assert.equal(out[0]?.version, (before.rows[0]?.v ?? 0) + 1);
    const versions = await owner.withSystem((tx) =>
      tx.query(`SELECT 1 FROM learn_lesson_contents WHERE lesson_id = 'dtc-01' AND locale = 'fr'`));
    assert.ok(versions.rowCount >= 2);
    // Putting a founder placeholder back into a published lesson is refused.
    await assert.rejects(
      owner.withSystem((tx) => importLessons(tx, [{ ...l, bodyMd: `${l.bodyMd}\n> **[À COMPLÉTER PAR YVANA]**` }])),
      ContentError,
    );
  });
});
