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

    /*
     * "agent" followed by a noun is a different claim.
     *
     * "about 20 agent decisions" counts DECISIONS, not agents, and the first
     * version of this guard read it as a miscount and failed on a true
     * sentence. That is the same failure the comment above warns about, found
     * a second time — a checker that cries wolf teaches everyone to ignore it,
     * which costs more than the thing it was guarding.
     *
     * So the count must be followed by "agent" or "agents" used as the noun:
     * end of phrase, or a word that cannot be the head of the noun phrase.
     */
    const re =
      /\b(five|six|seven|eight|nine|ten|eleven|\d+)\s+(?:specialised |specialized )?agents?\b(?!\s+[a-z]+(?:s\b|\b(?!\s)))/gi;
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
  /**
   * All four modalities now run, so the old guard — "no page claims an
   * unbuilt modality works" — has nothing left to protect. What replaced it
   * is sharper: every modality is supported AND every one disclaims
   * something specific, and those disclaimers are exactly what a marketing
   * page drifts into contradicting.
   *
   * Each entry is a capability Adam explicitly does not have, taken from the
   * note the API itself serves.
   */
  const FORBIDDEN: readonly { pattern: RegExp; why: string }[] = [
    {
      pattern: /\b(identif(?:y|ies|ying|ication)|recogni[sz](?:e|es|ing|ed)|match(?:es|ing)?)\s+(?:the\s+|a\s+)?(speaker|voice|who is speaking)\b/i,
      why: "Adam does not identify speakers, by design",
    },
    {
      pattern: /\bdetects? deepfakes?\b/i,
      why: "no frame classifier runs; detecting deepfakes is not a capability Adam has",
    },
    {
      pattern: /\b(determines?|establish(es)?|proves?)\s+(whether\s+)?(a\s+)?(claim|statement)s?\s+(is|are)\s+true\b/i,
      why: "Adam does not decide whether a claim is true; the entailment step is not connected",
    },
    {
      pattern: /\bfact-?checks? (?:any|every|all) (?:claim|statement)/i,
      why: "statement checking assesses the cited source, it does not adjudicate the claim",
    },
  ];

  test("every modality states a limit alongside its capability", () => {
    for (const [kind, status] of Object.entries(MODALITY_STATUS)) {
      const s = status as { supported: boolean; note: string };
      assert.equal(s.supported, true, `${kind} is not supported`);
      assert.match(
        s.note,
        /no pixel-level|no frame classifier|does not identify speakers|not connected/i,
        `${kind} advertises a capability without naming what it does not do`,
      );
    }
  });

  test("no page claims a capability Adam disclaims", () => {
    const bad: string[] = [];
    for (const { name, html } of pages) {
      const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      for (const { pattern, why } of FORBIDDEN) {
        for (const m of text.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`))) {
          // Context by sentence, not by character count. A fixed window was
          // wrong in both directions: 180 characters excused a real claim
          // because a neighbouring sentence said "not", and 30 characters
          // flagged two correct passages — one under a "What Adam will not
          // do" heading, one asking "whether Adam can identify a speaker".
          //
          // The sentence holding the match, and the one before it, are what
          // decide whether this is an assertion or a denial of one. The
          // sentence is taken whole — both sides of the match, not just the
          // text leading up to it. Reading backwards only, the guard flagged
          // a status table whose row heading reads "Identifying who is
          // speaking" and whose very next cell says Adam never does it: the
          // denial sat after the match, so the guard could not see it.
          const at = m.index ?? 0;
          const before = text.slice(0, at).split(/(?<=[.!?])\s+/);
          const afterText = text.slice(at);
          const endsAt = /[.!?](\s|$)/.exec(afterText);
          const current =
            (before[before.length - 1] ?? "") +
            afterText.slice(0, endsAt ? endsAt.index + 1 : afterText.length);
          const previous = before[before.length - 2] ?? "";
          const context = `${previous} ${current}`.toLowerCase();
          const DENIED = /\b(not|never|cannot|can'?t|without|no|whether|does adam|can adam|refuses?)\b/;
          if (DENIED.test(context)) continue;
          bad.push(`${name}: "${m[0]}" — ${why}`);
        }
      }
    }
    assert.deepEqual(bad, [], bad.join("\n"));
  });

  test("no page quotes a detection accuracy figure", () => {
    // There is no measured accuracy for any of these detectors. A percentage
    // beside the word accuracy would therefore be invented, and it is the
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
