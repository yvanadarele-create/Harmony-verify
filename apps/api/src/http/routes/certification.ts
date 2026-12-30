/**
 * Taking an assessment and claiming the credential it earns.
 *
 * The four steps a learner takes, in order:
 *
 *   GET  /v1/certification/programmes/:key            what the programme asks
 *   GET  /v1/certification/programmes/:key/assessment the questions, no answers
 *   POST /v1/certification/programmes/:key/attempts   submit, get a score
 *   POST /v1/certification/programmes/:key/credential claim, if the final passed
 *
 * plus GET .../attempts for the learner's own history.
 *
 * Everything that decides an outcome happens in the database: the grading,
 * the attempt limit, the rule that a credential needs a passing FINAL attempt.
 * These routes cannot issue a credential the database would refuse, because
 * they have no other way to write one.
 *
 * A learner is a person, so every route here needs a signed-in user. An API
 * key belongs to an organization, not a person, and cannot sit an exam.
 */

import type { Principal } from "../../auth/principal.ts";
import {
  attemptHistory,
  curriculumFor,
  claimCredential,
  findProgramme,
  questionsFor,
  submitAttempt,
} from "../../db/assessment.ts";
import { Forbidden, NotFound, ValidationFailed } from "../../lib/errors.ts";
import { arr, nullable, obj, str, tryParse, uuid, withDefault } from "../../lib/validate.ts";
import { requirePrincipal } from "../authenticate.ts";
import { clientAddress } from "../client-address.ts";
import { sendData } from "../respond.ts";
import { readJsonBody, type Router } from "../router.ts";
import type { Deps } from "../deps.ts";

const KEY = /^[a-z0-9-]{3,64}$/;

const attemptBody = obj({
  /** Null, or absent, for the final examination; a module key for a module quiz. */
  module: withDefault(nullable(str({ pattern: KEY })), null),
  responses: arr(
    obj({
      questionId: uuid(),
      keys: arr(str({ min: 1, max: 16 }), { max: 16 }),
    }),
    { max: 200 },
  ),
});

function learner(principal: unknown): { userId: string } {
  const p = requirePrincipal(principal as Principal | null);
  if (p.userId === null) {
    throw new Forbidden("An assessment is taken by a person. Sign in with your account rather than an API key.");
  }
  return { userId: p.userId };
}

function programmeKey(raw: unknown): string {
  const key = String(raw ?? "");
  // A malformed key and an unknown one get the same answer.
  if (!KEY.test(key)) throw new NotFound("No published programme with that key.");
  return key;
}

function moduleKey(raw: string | null): string | null {
  if (raw === null || raw === "") return null;
  if (!KEY.test(raw)) throw new NotFound("No module with that key in this programme.");
  return raw;
}

function verificationUrl(deps: Deps, publicId: string): string {
  return `${deps.config.publicSiteUrl.replace(/\/+$/, "")}/credential/${publicId}`;
}

export function registerCertificationRoutes(router: Router, deps: Deps): void {
  /**
   * The course itself: programme, modules and lesson text. PUBLIC.
   *
   * Everything else in this file needs a signed-in learner, and should. This
   * one does not, because the material is what the programme gives away. A
   * free certification whose lessons cannot be read without an account is a
   * sign-up form wearing a course's clothes, and it would not do the one job
   * the programme exists for: being useful to someone who has never heard of
   * us.
   *
   * Rate limited by address, like the other open route here, because an
   * endpoint anyone can call invites a crawler.
   */
  router.get("/v1/certification/programmes/:key/curriculum", async (ctx) => {
    deps.limiter.check(`curriculum:${clientAddress(ctx.req, deps.config.rateLimit)}`);
    const key = programmeKey(ctx.params["key"]);
    const found = await curriculumFor(deps.db, key);
    // A draft and a missing programme answer identically.
    if (!found) throw new NotFound("No published programme with that key.");
    sendData(ctx.res, 200, found);
  });

  router.get("/v1/certification/programmes/:key", async (ctx) => {
    const { userId } = learner(ctx.principal);
    const key = programmeKey(ctx.params["key"]);
    const programme = await findProgramme(deps.db, key);
    if (!programme) throw new NotFound("No published programme with that key.");

    const history = await attemptHistory(deps.db, userId, key);
    const finals = history.filter((h) => h.moduleKey === null);
    sendData(ctx.res, 200, {
      programme,
      finalAttemptsUsed: finals.length,
      finalAttemptsRemaining:
        programme.maxAttempts === null ? null : Math.max(0, programme.maxAttempts - finals.length),
      finalPassed: finals.some((h) => h.passed),
    });
  });

  router.get("/v1/certification/programmes/:key/assessment", async (ctx) => {
    learner(ctx.principal);
    const key = programmeKey(ctx.params["key"]);
    const mod = moduleKey(ctx.query.get("module"));
    const programme = await findProgramme(deps.db, key);
    if (!programme) throw new NotFound("No published programme with that key.");

    const questions = await questionsFor(deps.db, key, mod);
    if (questions.length === 0) {
      throw new NotFound(mod === null
        ? "This programme has no final assessment yet."
        : "No module with that key in this programme, or it has no questions.");
    }
    sendData(ctx.res, 200, { programme: { key, name: programme.name, passingScore: programme.passingScore }, module: mod, questions });
  });

  router.post("/v1/certification/programmes/:key/attempts", async (ctx) => {
    const { userId } = learner(ctx.principal);
    const key = programmeKey(ctx.params["key"]);
    // Grading is cheap, but an unthrottled submit endpoint is an answer-key
    // search by brute force wherever attempts are unlimited.
    deps.limiter.check(`assessment:${userId}`);

    const parsed = tryParse(attemptBody, await readJsonBody(ctx.req));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);
    const mod = moduleKey(parsed.value.module);

    const result = await submitAttempt(deps.db, userId, key, mod, parsed.value.responses);
    sendData(ctx.res, 201, {
      attempt: {
        attemptNumber: result.attemptNumber,
        module: mod,
        score: result.score,
        passed: result.passed,
        pointsAwarded: result.pointsAwarded,
        pointsPossible: result.pointsPossible,
      },
      // Which questions were right is not returned, on purpose: it would let
      // a few attempts reconstruct the answer key.
      next: result.passed && mod === null
        ? "You passed the final assessment. Claim your credential at POST .../credential."
        : null,
    });
  });

  router.get("/v1/certification/programmes/:key/attempts", async (ctx) => {
    const { userId } = learner(ctx.principal);
    const key = programmeKey(ctx.params["key"]);
    sendData(ctx.res, 200, { attempts: await attemptHistory(deps.db, userId, key) });
  });

  router.post("/v1/certification/programmes/:key/credential", async (ctx) => {
    const { userId } = learner(ctx.principal);
    const key = programmeKey(ctx.params["key"]);
    const issued = await claimCredential(deps.db, userId, key);
    const url = verificationUrl(deps, issued.publicId);
    sendData(ctx.res, issued.newlyIssued ? 201 : 200, {
      credential: {
        publicId: issued.publicId,
        newlyIssued: issued.newlyIssued,
        verificationUrl: url,
        certificateUrl: `${url}/certificate.pdf`,
      },
    });
  });
}
