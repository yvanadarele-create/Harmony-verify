import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { assessImage } from "../src/adam/framework/from-image.ts";
import { verifyImage } from "../src/adam/verify.ts";
import { pngWithText, plainPng, jpegSegment, jpegWith } from "./adam-fixtures.ts";

import {
  FRAMEWORKS,
  assess,
  classifySupport,
  classifySyntheticOrigin,
  coverageOf,
  frameworkFor,
  tally,
  validateFramework,
  FrameworkInvalid,
  MIN_COVERAGE,
  type CriterionResult,
  type Framework,
  type Modality,
} from "../src/adam/framework/index.ts";

/**
 * The Adam verification frameworks.
 *
 * Most of these are guards rather than behaviour tests. A verification
 * product fails by overclaiming, and each rule below is a specific way this
 * one could start to: by averaging unlike things, by reading a missing
 * check as a bad result, by letting one detector decide, or by offering a
 * clean bill of health it has no basis for.
 */

const ALL: Modality[] = ["statement", "image", "audio", "video"];

function result(criterion: string, verdict: CriterionResult["verdict"]): CriterionResult {
  return {
    criterion,
    verdict,
    summary: "s",
    evidenceIds: verdict === "not-assessable" ? [] : ["e1"],
    notAssessableReason: verdict === "not-assessable" ? "nothing supplied" : null,
  };
}

/** Every criterion of a framework at one verdict. */
function allAt(f: Framework, verdict: CriterionResult["verdict"]): CriterionResult[] {
  return f.criteria.map((c) => result(c.key, verdict));
}

/* ============================================================ structure == */

describe("every framework is internally sound", () => {
  for (const key of ALL) {
    test(`${key}: weights sum to 1 and validation passes`, () => {
      const f = frameworkFor(key);
      validateFramework(f);
      const sum = f.criteria.reduce((n, c) => n + c.weight, 0);
      assert.ok(Math.abs(sum - 1) < 0.0005, `${key} weights sum to ${String(sum)}`);
    });

    test(`${key}: every criterion states its limitations and its inconclusive conditions`, () => {
      for (const c of frameworkFor(key).criteria) {
        assert.ok(c.limitations.length > 0, `${key}/${c.key} has no limitations`);
        assert.ok(c.inconclusiveWhen.length > 0, `${key}/${c.key} has no inconclusive conditions`);
        assert.ok(c.weightRationale.trim().length > 10, `${key}/${c.key} has no real weight rationale`);
      }
    });

    test(`${key}: states what it will never claim`, () => {
      assert.ok(frameworkFor(key).neverClaims.length > 0);
    });

    /**
     * The catalogue is served to customers. A criterion claiming to be
     * implemented while naming nothing that implements it is how a product
     * starts advertising capability it does not have.
     */
    test(`${key}: a criterion claiming an implementation names one`, () => {
      for (const c of frameworkFor(key).criteria) {
        if (c.status === "not-built") assert.equal(c.implementedBy, null, `${c.key}`);
        else assert.ok(c.implementedBy, `${key}/${c.key} claims "${c.status}" but names nothing`);
      }
    });
  }

  test("the validator rejects weights that do not sum to 1", () => {
    const broken = {
      ...frameworkFor("image"),
      criteria: frameworkFor("image").criteria.map((c) => ({ ...c, weight: 0.5 })),
    };
    assert.throws(() => validateFramework(broken), FrameworkInvalid);
  });

  test("the validator rejects a criterion with no stated limitations", () => {
    const f = frameworkFor("image");
    const first = f.criteria[0];
    assert.ok(first);
    const broken: Framework = { ...f, criteria: [{ ...first, limitations: [] }, ...f.criteria.slice(1)] };
    assert.throws(() => validateFramework(broken), FrameworkInvalid);
  });
});

/* ============================================= the separation of answers = */

describe("the three answers are never combined", () => {
  test("support, authenticity and synthetic origin come from disjoint criteria", () => {
    for (const key of ALL) {
      const f = frameworkFor(key);
      const seen = new Map<string, string>();
      for (const c of f.criteria) {
        assert.ok(!seen.has(c.key), `${c.key} appears twice`);
        seen.set(c.key, c.contributesTo);
      }
      const support = f.criteria.filter((c) => c.contributesTo === "support");
      const auth = f.criteria.filter((c) => c.contributesTo === "authenticity");
      const synth = f.criteria.filter((c) => c.contributesTo === "synthetic-origin");
      assert.equal(support.length + auth.length + synth.length, f.criteria.length);
    }
  });

  /**
   * The central guard. If an overall number ever appears on an assessment,
   * a customer will read it as "how true is this", and it will be an
   * average of truth, integrity and provenance — three things that do not
   * average.
   */
  test("GUARD: an assessment exposes no single overall score", () => {
    const f = frameworkFor("image");
    const a = assess(f, allAt(f, "supported"));
    const keys = Object.keys(a);
    for (const forbidden of ["overall", "score", "overallScore", "confidence", "percentage"]) {
      assert.ok(!keys.includes(forbidden), `an assessment must not expose "${forbidden}"`);
    }
    assert.ok("support" in a && "authenticity" in a && "syntheticOrigin" in a);
  });
});

/* ================================================== missing is not bad === */

describe("a missing check is not a finding against the content", () => {
  test("not-assessable is excluded from both numerator and denominator", () => {
    const f = frameworkFor("statement");
    const support = f.criteria.filter((c) => c.contributesTo === "support");
    // One supported, the rest unavailable.
    const results = support.map((c, i) => result(c.key, i === 0 ? "supported" : "not-assessable"));
    const t = tally(f, results, "support");
    assert.equal(t.supportedShare, 1, "the one assessed criterion was supported, so the share is 1");
    assert.ok(t.coverage < 1, "coverage must reflect that most of it was never checked");
  });

  /**
   * An image stripped of metadata by a social platform — the common case —
   * must not come out worse than one that kept it.
   */
  test("GUARD: a stripped image is 'insufficient evidence', never 'concerns identified'", () => {
    const f = frameworkFor("image");
    const a = assess(f, allAt(f, "not-assessable"));
    assert.equal(a.authenticity, "insufficient-evidence");
    assert.notEqual(a.authenticity, "authenticity-concerns-identified");
    assert.equal(a.syntheticOrigin, "inconclusive");
    assert.ok(a.notAssessed.length > 0);
    // And every entry says why.
    for (const n of a.notAssessed) assert.ok(n.reason.length > 0, `${n.criterion} gives no reason`);
  });

  test("low coverage yields insufficient evidence rather than a confident read of a fragment", () => {
    const f = frameworkFor("statement");
    const support = f.criteria.filter((c) => c.contributesTo === "support");
    // Support just one light criterion; everything else unavailable.
    const lightest = support.reduce((a, b) => (a.weight <= b.weight ? a : b));
    const results = support.map((c) => result(c.key, c.key === lightest.key ? "supported" : "not-assessable"));
    const t = tally(f, results, "support");
    assert.ok(t.coverage < MIN_COVERAGE);
    assert.equal(classifySupport(t), "insufficient-evidence");
  });
});

/* ============================================================== the veto = */

describe("a critical failure cannot be outweighed", () => {
  test("one vetoing failure overrides nine supported criteria", () => {
    const f = frameworkFor("statement");
    const vetoers = f.criteria.filter((c) => c.canVeto && c.contributesTo === "support");
    assert.ok(vetoers.length > 0, "the statement framework must have at least one vetoing support criterion");
    const veto = vetoers[0] as (typeof vetoers)[number];

    const results = f.criteria
      .filter((c) => c.contributesTo === "support")
      .map((c) => result(c.key, c.key === veto.key ? "failed" : "supported"));

    const t = tally(f, results, "support");
    assert.deepEqual(t.vetoed, [veto.key]);
    assert.equal(classifySupport(t), "contradicted-by-available-evidence");
    // The weighted share is still high — which is exactly why the veto exists.
    assert.ok(t.supportedShare > 0.7, "the average alone would have read as well supported");
  });

  test("a non-vetoing failure does not override, but does lower the band", () => {
    const f = frameworkFor("statement");
    const plain = f.criteria.find((c) => !c.canVeto && c.contributesTo === "support");
    assert.ok(plain);
    const results = f.criteria
      .filter((c) => c.contributesTo === "support")
      .map((c) => result(c.key, c.key === plain.key ? "failed" : "supported"));
    const t = tally(f, results, "support");
    assert.deepEqual(t.vetoed, []);
    assert.equal(classifySupport(t), "partially-supported");
  });
});

/* ================================================ no clean bill of health */

describe("synthetic origin stays asymmetric", () => {
  /**
   * The rule the first version of Adam was built on, preserved here: a
   * screenshot strips every marker, so finding nothing proves nothing.
   */
  test("GUARD: no combination of results produces an 'authentic' verdict", () => {
    for (const key of ALL) {
      const f = frameworkFor(key);
      for (const v of ["supported", "concern", "failed", "inconclusive", "not-assessable"] as const) {
        const a = assess(f, allAt(f, v));
        assert.doesNotMatch(
          a.syntheticOrigin,
          /genuine|authentic|real|human-made/i,
          `${key} at ${v} produced ${a.syntheticOrigin}`,
        );
      }
    }
  });

  test("the best available synthetic finding is 'no significant indicators'", () => {
    const f = frameworkFor("image");
    const a = assess(f, allAt(f, "supported"));
    assert.equal(a.syntheticOrigin, "no-significant-synthetic-indicators-detected");
  });

  test("a single failed synthetic criterion is enough for 'evidence consistent with'", () => {
    const f = frameworkFor("image");
    const synth = f.criteria.filter((c) => c.contributesTo === "synthetic-origin");
    const results = synth.map((c, i) => result(c.key, i === 0 ? "failed" : "not-assessable"));
    assert.equal(classifySyntheticOrigin(tally(f, results, "synthetic-origin")), "evidence-consistent-with-synthetic-generation");
  });

  test("no synthetic criteria assessed at all is inconclusive, not reassurance", () => {
    const f = frameworkFor("image");
    const synth = f.criteria.filter((c) => c.contributesTo === "synthetic-origin");
    const results = synth.map((c) => result(c.key, "not-assessable"));
    assert.equal(classifySyntheticOrigin(tally(f, results, "synthetic-origin")), "inconclusive");
  });
});

/* ======================================================== human review == */

describe("human review is triggered by named conditions, not by a general caution", () => {
  test("a veto names the criterion that caused it", () => {
    const f = frameworkFor("statement");
    const veto = f.criteria.find((c) => c.canVeto && c.contributesTo === "support");
    assert.ok(veto);
    const a = assess(f, f.criteria.map((c) => result(c.key, c.key === veto.key ? "failed" : "supported")));
    assert.equal(a.requiresHumanReview, true);
    assert.ok(a.humanReviewReasons.some((r) => r.includes(veto.key)), a.humanReviewReasons.join(" | "));
  });

  test("a clean, well-covered assessment does not demand review", () => {
    const f = frameworkFor("image");
    const a = assess(f, allAt(f, "supported"));
    assert.equal(a.requiresHumanReview, false);
    assert.deepEqual(a.humanReviewReasons, []);
  });

  test("every reason is specific, never a generic caution", () => {
    const f = frameworkFor("image");
    const a = assess(f, allAt(f, "failed"));
    assert.ok(a.humanReviewReasons.length > 0);
    for (const r of a.humanReviewReasons) {
      assert.doesNotMatch(r, /double-check everything|may be wrong|can make mistakes/i, r);
    }
  });
});

/* ============================================================= coverage == */

describe("the catalogue is honest about how much is built", () => {
  test("image reports the three implemented criteria and their weight", () => {
    const c = coverageOf(frameworkFor("image"));
    assert.equal(c.implemented, 3);
    assert.ok(c.implementedWeight > 0 && c.implementedWeight < 1);
  });

  test("audio and video report nothing implemented, which is the truth today", () => {
    for (const key of ["audio", "video"] as const) {
      const c = coverageOf(frameworkFor(key));
      assert.equal(c.implemented, 0, `${key} must not claim an implemented criterion`);
      assert.equal(c.implementedWeight, 0);
    }
  });

  test("a partial criterion contributes no implemented weight", () => {
    // Half credit for a half-built method is a guess dressed as arithmetic.
    const f = frameworkFor("image");
    const partials = f.criteria.filter((c) => c.status === "partial");
    assert.ok(partials.length > 0, "this test is about the image framework's partial criterion");
    const onlyImplemented = f.criteria
      .filter((c) => c.status === "implemented")
      .reduce((n, c) => n + c.weight, 0);
    assert.ok(Math.abs(coverageOf(f).implementedWeight - onlyImplemented) < 0.0005);
  });

  test("every framework is registered and self-consistent", () => {
    for (const key of ALL) assert.equal(FRAMEWORKS[key].key, key);
  });
});


/* ====================== the bridge from the working detector ============ */

/**
 * The frameworks would be a document rather than a product if nothing ran
 * against them. These drive the real detector over real fixture bytes and
 * assert the assessment that comes out.
 */
describe("a real image verification produces a framework assessment", () => {
  const GENERATED = pngWithText(
    "XML:com.adobe.xmp",
    `<x:xmpmeta><rdf:Description Iptc4xmpExt:digitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/></x:xmpmeta>`,
    1024,
    1024,
  );

  test("a declared generative origin fails that criterion and sets the synthetic finding", () => {
    const a = assessImage(verifyImage(GENERATED));
    assert.equal(a.syntheticOrigin, "evidence-consistent-with-synthetic-generation");
    const declared = a.results.find((r) => r.criterion === "declared-origin");
    assert.equal(declared?.verdict, "failed");
    assert.ok((declared?.evidenceIds.length ?? 0) > 0, "a verdict must cite its evidence");
    assert.equal(a.requiresHumanReview, true);
  });

  /**
   * The case that matters most: an image a platform stripped. It must not
   * come out looking worse than one that kept its metadata.
   */
  test("GUARD: a stripped image is not penalised for what platforms removed", () => {
    const a = assessImage(verifyImage(plainPng(640, 480)));
    assert.equal(a.syntheticOrigin, "inconclusive");
    assert.notEqual(a.syntheticOrigin, "evidence-consistent-with-synthetic-generation");
    assert.equal(a.authenticity, "insufficient-evidence");
    const declared = a.results.find((r) => r.criterion === "declared-origin");
    assert.equal(declared?.verdict, "not-assessable");
    assert.match(declared?.notAssessableReason ?? "", /strip/i);
  });

  test("unreadable bytes fail container integrity rather than implying anything about the content", () => {
    const a = assessImage(verifyImage(Buffer.from("%PDF-1.7 not an image at all")));
    const container = a.results.find((r) => r.criterion === "container-integrity");
    assert.equal(container?.verdict, "failed");
    assert.equal(a.syntheticOrigin, "inconclusive");
  });

  test("a named editor is a concern, never a generation finding", () => {
    const jpeg = jpegWith(jpegSegment(0xe1, Buffer.from("Software: Adobe Photoshop 25.0", "latin1")));
    const a = assessImage(verifyImage(jpeg));
    assert.equal(a.syntheticOrigin, "possible-synthetic-generation");
    assert.notEqual(a.syntheticOrigin, "evidence-consistent-with-synthetic-generation");
  });

  test("every unbuilt criterion reports a real reason, not silence", () => {
    const a = assessImage(verifyImage(GENERATED));
    assert.ok(a.notAssessed.length >= 4, "four image criteria are unbuilt and must say so");
    for (const n of a.notAssessed) {
      assert.ok(n.reason.length > 20, `${n.criterion}: "${n.reason}" is not a reason`);
    }
  });

  test("the assessment carries what the framework will never claim", () => {
    const a = assessImage(verifyImage(GENERATED));
    assert.ok(a.neverClaims.length > 0);
    assert.ok(a.neverClaims.some((c: string) => /metadata/i.test(c)));
  });
});
