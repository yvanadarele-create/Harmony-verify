import type { Deps } from "../deps.ts";
import { readJsonBody, type Router } from "../router.ts";
import { requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import { BadRequest, Conflict, Forbidden, NotFound, ValidationFailed } from "../../lib/errors.ts";
import { arr, nullable, num, obj, str, tryParse, uuid, withDefault, type Check } from "../../lib/validate.ts";
import {
  assignmentDetail,
  assignmentsForExpert,
  findExpertByUser,
  listOwnCredentials,
  registerExpert,
  respondToAssignment,
  submitCredential,
  enqueueReportRefresh,
  submitReview,
  type FindingVerdict,
} from "../../db/experts.ts";

/**
 * The expert's side of the service.
 *
 * These routes do not use organization permissions, because an expert is not
 * acting as a member of an organization. They act as themselves, and what
 * they may see is decided one assignment at a time by the database functions
 * underneath — the assignment row is the grant.
 *
 * An expert signs in as an ordinary user. That means they register in the
 * usual way and get a personal organization of their own, which stays empty;
 * their review work has nothing to do with it. Reusing the existing session
 * machinery is deliberate: a second credential system would be a second way
 * to get authentication wrong.
 *
 * Everything here requires a session rather than an API key. A review is a
 * named professional's judgement, and a key is not a person.
 */
export function registerExpertRoutes(router: Router, deps: Deps): void {
  /** A session, belonging to a real user. Never an API key. */
  function actingUser(ctx: { principal?: unknown }): string {
    const p = requirePrincipal(ctx.principal as never) as { userId: string | null };
    if (p.userId === null) {
      throw new Forbidden(
        "Expert actions need a signed-in person. An API key identifies a service, and a review " +
          "is a named professional's judgement.",
      );
    }
    return p.userId;
  }

  /* ------------------------------------------------------- the profile -- */

  const registrationBody = obj({
    fullName: str({ min: 1, max: 200 }),
    contactEmail: str({ min: 3, max: 320 }),
    specialty: str({ min: 1, max: 120 }),
    yearsExperience: nullable(num({ min: 0, max: 80 })),
    areas: withDefault(arr(str({ min: 1, max: 120 }), { max: 30 }) as Check<unknown>, []) as Check<string[]>,
    bio: nullable(str({ max: 4000 })),
  });

  router.post("/v1/experts/register", async (ctx) => {
    const userId = actingUser(ctx);
    const parsed = tryParse(registrationBody, await readBody(ctx));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);

    const existing = await deps.db.withSystem((tx) => findExpertByUser(tx, userId));
    if (existing) throw new Conflict("This account already has an expert profile.");

    const id = await deps.db.withSystem((tx) =>
      registerExpert(tx, {
        userId,
        fullName: parsed.value.fullName,
        contactEmail: parsed.value.contactEmail,
        specialty: parsed.value.specialty,
        yearsExperience: parsed.value.yearsExperience,
        areas: parsed.value.areas,
        bio: parsed.value.bio,
      }),
    );

    sendData(ctx.res, 201, {
      expertId: id,
      status: "pending",
      note:
        "Your profile is pending. It is not approved by registering, and submitting a credential " +
        "does not verify it: a person checks each credential against its issuer and records how. " +
        "You will not be assigned any review until that has happened.",
    });
  });

  router.get("/v1/experts/me", async (ctx) => {
    const userId = actingUser(ctx);
    const profile = await deps.db.withSystem((tx) => findExpertByUser(tx, userId));
    if (!profile) throw new NotFound("This account has no expert profile.");
    const credentials = await deps.db.withSystem((tx) => listOwnCredentials(tx, userId));
    sendData(ctx.res, 200, {
      expert: profile,
      credentials,
      canReview: profile.status === "approved",
    });
  });

  /* --------------------------------------------------- the credentials -- */

  const credentialBody = obj({
    kind: str({ min: 1, max: 40 }),
    issuingBody: str({ min: 1, max: 200 }),
    country: nullable(str({ min: 2, max: 2 })),
    claimedIdentifier: nullable(str({ max: 200 })),
    claimedValidUntil: nullable(str({ max: 10 })),
    documentRef: nullable(str({ max: 500 })),
  });

  const KINDS = new Set([
    "medical-licence", "board-certification", "qualification", "employment", "publication", "other",
  ]);

  router.post("/v1/experts/me/credentials", async (ctx) => {
    const userId = actingUser(ctx);
    const parsed = tryParse(credentialBody, await readBody(ctx));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);
    if (!KINDS.has(parsed.value.kind)) {
      throw new BadRequest(`kind must be one of: ${[...KINDS].join(", ")}.`);
    }
    const profile = await deps.db.withSystem((tx) => findExpertByUser(tx, userId));
    if (!profile) throw new NotFound("Register an expert profile before submitting credentials.");

    const id = await deps.db.withSystem((tx) =>
      submitCredential(tx, {
        userId,
        kind: parsed.value.kind,
        issuingBody: parsed.value.issuingBody,
        country: parsed.value.country,
        claimedIdentifier: parsed.value.claimedIdentifier,
        claimedValidUntil: parsed.value.claimedValidUntil,
        documentRef: parsed.value.documentRef,
      }),
    );

    sendData(ctx.res, 201, {
      credentialId: id,
      verificationStatus: "unverified",
      note:
        "Recorded as claimed, not as established. Verification is a separate decision by a named " +
        "person who records the method used, and the database will not accept a verified " +
        "credential without one.",
    });
  });

  /* ---------------------------------------------------- the assignments -- */

  router.get("/v1/experts/me/assignments", async (ctx) => {
    const userId = actingUser(ctx);
    const profile = await deps.db.withSystem((tx) => findExpertByUser(tx, userId));
    if (!profile) throw new NotFound("This account has no expert profile.");
    const assignments = await deps.db.withSystem((tx) => assignmentsForExpert(tx, userId));
    sendData(ctx.res, 200, {
      assignments,
      open: assignments.filter((a) => a.status === "assigned" || a.status === "accepted").length,
    });
  });

  router.get("/v1/experts/me/assignments/:id", async (ctx) => {
    const userId = actingUser(ctx);
    const assignmentId = requireUuid(ctx.params["id"]);
    const detail = await deps.db.withSystem((tx) => assignmentDetail(tx, userId, assignmentId));
    // A 404 whether the assignment does not exist, belongs to someone else, or
    // the reviewer is not approved. The three must not be distinguishable.
    if (!detail) throw new NotFound("No assignment with that id.");
    sendData(ctx.res, 200, { assignment: detail });
  });

  const responseBody = obj({
    response: str({ min: 1, max: 20 }),
    reason: nullable(str({ max: 1000 })),
  });

  router.post("/v1/experts/me/assignments/:id/respond", async (ctx) => {
    const userId = actingUser(ctx);
    const assignmentId = requireUuid(ctx.params["id"]);
    const parsed = tryParse(responseBody, await readBody(ctx));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);
    if (parsed.value.response !== "accepted" && parsed.value.response !== "declined") {
      throw new BadRequest('response must be "accepted" or "declined".');
    }
    if (parsed.value.response === "declined" && !parsed.value.reason?.trim()) {
      throw new BadRequest(
        "Declining needs a reason. Knowing why a reviewer could not take a case is how the next " +
          "assignment is made better.",
      );
    }

    const ok = await deps.db.withSystem((tx) =>
      respondToAssignment(tx, userId, assignmentId, parsed.value.response as "accepted" | "declined", parsed.value.reason),
    );
    if (!ok) throw new Conflict("That assignment is not open to you, or you have already responded to it.");
    sendData(ctx.res, 200, { assignmentId, status: parsed.value.response });
  });

  /* --------------------------------------------------------- the review -- */

  const verdictCheck = obj({
    findingId: uuid(),
    verdict: str({ min: 1, max: 20 }),
    correctedSeverity: nullable(str({ max: 20 })),
    comment: nullable(str({ max: 10_000 })),
  });

  const reviewBody = obj({
    agreement: str({ min: 1, max: 40 }),
    recommendedStatus: nullable(str({ max: 40 })),
    comment: str({ min: 1, max: 20_000 }),
    minutesSpent: nullable(num({ min: 0, max: 10_000 })),
    findings: withDefault(
      arr(verdictCheck as Check<unknown>, { max: 200 }) as Check<unknown>,
      [],
    ) as Check<ReturnType<typeof verdictCheck>[]>,
  });

  const AGREEMENT = new Set(["agree", "agree-with-reservations", "disagree", "cannot-judge"]);
  const RECOMMENDED = new Set([
    "meets-criteria", "partially-meets-criteria", "does-not-meet-criteria", "requires-further-investigation",
  ]);
  const VERDICTS = new Set(["accept", "reject", "correct", "comment"]);
  const SEVERITIES = new Set(["info", "low", "medium", "high", "critical"]);

  router.post("/v1/experts/me/assignments/:id/review", async (ctx) => {
    const userId = actingUser(ctx);
    const assignmentId = requireUuid(ctx.params["id"]);
    const parsed = tryParse(reviewBody, await readBody(ctx));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);
    const body = parsed.value;

    if (!AGREEMENT.has(body.agreement)) {
      throw new BadRequest(`agreement must be one of: ${[...AGREEMENT].join(", ")}.`);
    }
    if (body.recommendedStatus !== null && !RECOMMENDED.has(body.recommendedStatus)) {
      throw new BadRequest(`recommendedStatus must be one of: ${[...RECOMMENDED].join(", ")}.`);
    }
    for (const v of body.findings) {
      if (!VERDICTS.has(v.verdict)) throw new BadRequest(`verdict must be one of: ${[...VERDICTS].join(", ")}.`);
      if (v.correctedSeverity !== null && !SEVERITIES.has(v.correctedSeverity)) {
        throw new BadRequest(`correctedSeverity must be one of: ${[...SEVERITIES].join(", ")}.`);
      }
      if (v.verdict === "reject" && !v.comment?.trim()) {
        throw new BadRequest("Rejecting a finding needs a comment saying why.");
      }
      if (v.verdict === "correct" && v.correctedSeverity === null && !v.comment?.trim()) {
        throw new BadRequest("Correcting a finding needs a corrected severity or a comment.");
      }
    }

    let reviewId: string;
    try {
      reviewId = await deps.db.withSystem((tx) =>
        submitReview(tx, {
          userId,
          assignmentId,
          agreement: body.agreement as "agree",
          recommendedStatus: body.recommendedStatus,
          comment: body.comment,
          minutesSpent: body.minutesSpent,
          verdicts: body.findings as readonly FindingVerdict[],
        }),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/no open assignment/.test(message)) {
        throw new Conflict(
          "You have no open assignment with that id. It may already be reviewed, declined, or " +
            "withdrawn, or your profile may not be approved.",
        );
      }
      if (/does not belong to this evaluation/.test(message)) {
        throw new BadRequest("A verdict names a finding that is not part of this evaluation.");
      }
      throw err;
    }

    // The review is recorded; the stored report should carry it too. Queued
    // rather than written here, because an expert is not a member of the
    // customer's organization and no report content should cross that
    // boundary on their request. The worker rebuilds inside the customer's
    // own scope.
    //
    // A failure here must not fail the review. The review is the thing the
    // reviewer did, it is saved, and the served report merges reviews anyway,
    // so a missed refresh costs a stored version — not the sign-off itself.
    try {
      await deps.db.withSystem((tx) => enqueueReportRefresh(tx, userId, assignmentId, reviewId));
    } catch (err) {
      deps.log.error("could not queue the report refresh", {
        assignmentId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    sendData(ctx.res, 201, {
      reviewId,
      assignmentId,
      note:
        "Recorded beside the evaluation, not over it. The agent's own scores and findings are " +
        "unchanged; your judgement is a separate record, and where another reviewer disagrees " +
        "with you both are kept. The customer's report is rebuilt to include your sign-off.",
    });
  });
}

/* ------------------------------------------------------------ helpers -- */

async function readBody(ctx: { req: unknown }): Promise<unknown> {
  return readJsonBody(ctx.req as never);
}

function requireUuid(raw: string | undefined): string {
  const parsed = tryParse(uuid(), raw);
  // Not a validation error: an id that is not a uuid cannot name a row, and a
  // 404 does not confirm which ids exist.
  if (!parsed.ok) throw new NotFound("No assignment with that id.");
  return parsed.value;
}
