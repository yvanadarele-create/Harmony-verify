import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { ALL_DIMENSIONS } from "../src/agent/rubric.ts";
import { AGENTS } from "../src/agents/index.ts";
import { MODALITY_STATUS } from "../src/adam/verify.ts";

/**
 * The marketing site must not claim more than the product does.
 *
 * Written while preparing for a funding application, after an audit found
 * the site asserting, in the present tense, things the database contradicts:
 * that licensed clinicians review output and return signed records (there
 * are no verified clinicians), that verification "substantially reduces"
 * clinical risk (unmeasured), and that the rubric has six dimensions on two
 * pages, seven on three others and eight on two more.
 *
 * Every rule here is mechanical. None of them judges tone; they compare a
 * number or a phrase on the site against what the code actually supports, so
 * a claim cannot drift back in between now and someone reading it.
 */

const WEB = fileURLToPath(new URL("../../web", import.meta.url));

/** Every English page. The fr/ and es/ builds are generated from these. */
const pages = readdirSync(WEB)
  .filter((f) => f.endsWith(".html"))
  .map((f) => ({ name: f, html: readFileSync(join(WEB, f), "utf8") }));

const WORDS: Record<number, string> = {
  5: "five", 6: "six", 7: "seven", 8: "eight", 9: "nine", 10: "ten", 11: "eleven",
};

describe("the site's counts match the code", () => {
  test("pages found", () => {
    assert.ok(pages.length > 10, `only ${pages.length} pages found at ${WEB}`);
  });

  test("no page states a rubric dimension count other than the real one", () => {
    const real = ALL_DIMENSIONS.length;
    const right = WORDS[real];
    // Matches "six-dimension rubric", "Seven dimensions:", "eight-dimension
    // review" and so on. The expert APPLICATION scoring also has dimensions
    // and is a different thing, so a match is only a problem when the
    // sentence is about the rubric or the evaluation.
    const re = /\b(five|six|seven|eight|nine|ten)[- ]dimensions?\b([^.<]{0,60})/gi;
    const bad: string[] = [];
    for (const { name, html } of pages) {
      for (const m of html.matchAll(re)) {
        const word = (m[1] ?? "").toLowerCase();
        const tail = (m[2] ?? "").toLowerCase();
        const aboutTheRubric = /rubric|evaluation|clinical review|review rubric/.test(tail);
        if (!aboutTheRubric) continue;
        if (word !== right) bad.push(`${name}: "${m[0].trim()}" (rubric has ${real})`);
      }
    }
    assert.deepEqual(bad, [], bad.join("\n"));
  });

  test("no page states an agent count that is neither total nor the model-judgment subset", () => {
    // Two counts are true and the site uses both: ten agents are registered,
    // and seven of them need a model (the other three are deterministic, so
    // "seven agents need a model and are composed into one call" is correct).
    // An earlier version of this guard flagged that true sentence, which is
    // the failure mode a claims checker must not have — it trains a reader
    // to ignore it.
    const all = AGENTS.ids().map((id) => AGENTS.latest(id));
    const total = all.length;
    const modelJudgment = all.filter((a) => a.execution !== "deterministic").length;
    const allowed = new Set([String(total), WORDS[total], String(modelJudgment), WORDS[modelJudgment]]);

    const re = /\b(five|six|seven|eight|nine|ten|eleven|\d+)\s+(?:specialised |specialized )?agents?\b/gi;
    const bad: string[] = [];
    for (const { name, html } of pages) {
      for (const m of html.matchAll(re)) {
        const word = (m[1] ?? "").toLowerCase();
        if (allowed.has(word)) continue;
        bad.push(
          `${name}: "${m[0].trim()}" — ${total} agents are registered, ${modelJudgment} of them use a model`,
        );
      }
    }
    assert.deepEqual(bad, [], bad.join("\n"));
  });
});

describe("the site does not advertise what Adam cannot do", () => {
  const unbuilt = Object.entries(MODALITY_STATUS)
    .filter(([, v]) => !(v as { supported: boolean }).supported)
    .map(([k]) => k);

  test("there is at least one unbuilt modality to guard", () => {
    assert.ok(unbuilt.length > 0, "if every modality is built, delete this guard");
  });

  test("no page says Adam detects or verifies an unbuilt modality", () => {
    // The specific sentence shapes that would be false: "Adam detects
    // deepfakes", "verifies video", "audio verification available". Phrases
    // like "video verification is not available yet" are the correct ones
    // and must not trip this, so a negation anywhere close by exempts it.
    const bad: string[] = [];
    for (const { name, html } of pages) {
      const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      for (const kind of unbuilt) {
        const re = new RegExp(
          `[^.]{0,90}\\b(?:detects?|verif(?:ies|y|ication)|analyses?|analyzes?)\\b[^.]{0,40}\\b${kind}s?\\b[^.]{0,40}\\.`,
          "gi",
        );
        for (const m of text.matchAll(re)) {
          const s = (m[0] ?? "").toLowerCase();
          const negated =
            /\b(not|cannot|can't|no |never|yet|without|unavailable|in development|coming|unbuilt|would be)\b/.test(s);
          if (!negated) bad.push(`${name}: ${m[0].trim()}`);
        }
      }
    }
    assert.deepEqual(bad, [], bad.join("\n"));
  });

  test("no page quotes a detection accuracy figure", () => {
    // There is no measured accuracy for this detector. A percentage beside
    // the word accurate/accuracy would therefore be invented, and it is the
    // number a reader would rely on most.
    const bad: string[] = [];
    for (const { name, html } of pages) {
      const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      for (const m of text.matchAll(/\b\d{1,3}(?:\.\d+)?\s?%[^.]{0,40}\b(accura\w+|precision|recall|f1)\b/gi)) {
        bad.push(`${name}: ${m[0].trim()}`);
      }
      for (const m of text.matchAll(/\b(accura\w+|precision|recall)\b[^.]{0,40}\b\d{1,3}(?:\.\d+)?\s?%/gi)) {
        bad.push(`${name}: ${m[0].trim()}`);
      }
    }
    assert.deepEqual(bad, [], bad.join("\n"));
  });
});

describe("the site does not promise clinical review it cannot deliver", () => {
  /**
   * Not a tone check. These are the exact present-tense constructions the
   * audit found, each asserting that clinicians are reviewing output today.
   * No clinician has completed verification, so each was false.
   */
  const BANNED: readonly { pattern: RegExp; why: string }[] = [
    {
      pattern: /\b(licensed|board-certified|credentialed)\s+clinicians?\s+review\b/i,
      why: "asserts clinicians are reviewing output; none has completed verification",
    },
    {
      pattern: /\bevery plan includes\b[^.]{0,40}\bclinician review\b/i,
      why: "sells clinical review as included in a plan",
    },
    {
      pattern: /\bsubstantially reduces the risk\b/i,
      why: "an efficacy claim with no measurement behind it",
    },
    {
      pattern: /\bwithout seeing each other'?s work\b/i,
      why: "reviewer blinding is designed, not enforced anywhere in the backend",
    },
  ];

  test("none of the audited claims has returned", () => {
    const bad: string[] = [];
    for (const { name, html } of pages) {
      for (const { pattern, why } of BANNED) {
        const m = pattern.exec(html);
        if (m) bad.push(`${name}: "${m[0]}" — ${why}`);
      }
    }
    assert.deepEqual(bad, [], bad.join("\n"));
  });

  test("the founder page does not claim healthcare industry experience", () => {
    // Yvana is an engineer and a student, and is not a clinician. The page
    // previously opened with years spent "at the intersection of healthcare
    // and technology" and watching clinical deployments first-hand.
    const founder = pages.find((p) => p.name === "founder.html");
    assert.ok(founder, "founder.html not found");
    const text = founder.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    for (const re of [
      /\byears?\b[^.]{0,40}\bintersection of healthcare\b/i,
      /\bI (?:watched|saw)\b[^.]{0,60}\bclinical environments?\b/i,
      /\bmy (?:patients|practice|clinical) \b/i,
    ]) {
      assert.doesNotMatch(text, re, `founder.html still implies clinical or industry experience`);
    }
  });
});

describe("the API does not hand a customer a mock result unlabelled", () => {
  /**
   * Found in the final validation sweep, not by a test: GET
   * /v1/evaluations/{id}/result returned an overall score of 77.77 with
   * nothing in the response saying a simulated provider produced it. The
   * dashboard knew; a customer calling the API did not, which is the precise
   * shape of presenting a mock result as a real one.
   *
   * This reads the serialiser rather than the live route so it runs without
   * a database, and fails if the field is dropped again.
   */
  const repo = readFileSync(
    fileURLToPath(new URL("../src/db/repositories.ts", import.meta.url)),
    "utf8",
  );

  test("findResult returns the execution mode beside the score", () => {
    const start = repo.indexOf("export async function findResult");
    assert.notEqual(start, -1, "findResult not found");
    const body = repo.slice(start, start + 4000);
    assert.match(
      body,
      /executionMode:\s*r\["execution_mode"\]/,
      "the result serialiser drops execution_mode, so a caller cannot tell a mock score from a real one",
    );
    // The score and the mode must travel together: a response carrying one
    // without the other is the thing this guards against.
    assert.match(body, /overallScore:/);
  });
});
