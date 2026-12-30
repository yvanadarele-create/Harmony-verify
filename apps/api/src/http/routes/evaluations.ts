import { RUBRIC, RUBRIC_KEY, RUBRIC_VERSION } from "../../agent/rubric.ts";
import {
  auditFromPrincipal,
  findEvaluation,
  eraseEvaluationContent,
  findEvaluationForUpdate,
  hasRunningJob,
  findEvaluationByIdempotencyKey,
  findModelProfile,
  findReport,
  findReportVersion,
  listReportVersions,
  findResult,
  findRubricVersion,
  listEvaluations,
  loadEvaluationItems,
  loadEvaluationReferences,
  createEvaluation,
  reviewsForEvaluation,
  setEvaluationStatus,
  spendToday,
} from "../../db/repositories.ts";
import {
  BadRequest,
  Conflict,
  NotFound,
  PaymentRequired,
  ServiceUnavailable,
  SpendLimitReached,
  ValidationFailed,
} from "../../lib/errors.ts";
import { consumeEntitlement, findProduct } from "../../db/billing.ts";
import { formatMillicents, secondsUntilUtcMidnight } from "../../lib/money.ts";
import { applyReviewsToReport, renderReportText } from "../../reports/build.ts";
import { renderReportPdf } from "../../reports/pdf.ts";
import { arr, bool, nullable, num, obj, str, tryParse, uuid, withDefault, type Check } from "../../lib/validate.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { sendBinary, sendData, sendText } from "../respond.ts";
import { readJsonBody, type Router } from "../router.ts";
import type { Deps } from "../deps.ts";

/**
 * The products that grant evaluations, in the order an allowance is spent.
 *
 * The monthly plan first because it expires; the packs afterwards because they
 * do not. A product added to the catalogue that grants evaluations has to be
 * added here too, or it will sell units nothing spends.
 */
const EVALUATION_PRODUCTS = [
  "harmony.evaluation.monthly",
  "harmony.evaluation.pack50",
  "harmony.evaluation.single",
] as const;

const itemCheck = obj({
  prompt: nullable(str({ max: 20_000 })),
  output: str({ min: 1, max: 100_000 }),
  selfReportedConfidence: nullable(num({ min: 0, max: 1 })),
  /** Reference material the evaluator reads. Not an outcome label. */
  expectedReference: nullable(str({ max: 20_000 })),
  /**
   * The customer's own verdict on whether this output was correct. Supplying
   * it on at least three outputs that also carry a confidence is the only way
   * calibration is measured; it is never shown to the evaluator model.
   */
  groundTruthCorrect: nullable(bool()),
});

const referenceCheck = obj({
  label: str({ min: 1, max: 200 }),
  citation: nullable(str({ max: 1000 })),
  content: nullable(str({ max: 50_000 })),
});

const submitBody = obj({
  title: str({ min: 1, max: 300 }),
  systemUnderTest: str({ min: 1, max: 300 }),
  taskContext: str({ min: 1, max: 20_000 }),
  outputs: arr(itemCheck as Check<unknown>, { min: 1, max: 50 }) as Check<ReturnType<typeof itemCheck>[]>,
  references: withDefault(
    arr(referenceCheck as Check<unknown>, { max: 50 }) as Check<unknown>,
    [],
  ) as Check<ReturnType<typeof referenceCheck>[]>,
  model: nullable(str({ max: 120 })),
  provider: nullable(str({ max: 40 })),
});

export function registerEvaluationRoutes(router: Router, deps: Deps): void {
  router.get("/v1/rubrics", (ctx) => {
    requirePrincipal(ctx.principal as never);
    sendData(ctx.res, 200, {
      rubrics: [
        {
          key: RUBRIC.key,
          version: RUBRIC.version,
          name: RUBRIC.name,
          description: RUBRIC.description,
          minWeightCoverage: RUBRIC.minWeightCoverage,
          mandatoryDimensions: RUBRIC.mandatoryDimensions,
          limitations: RUBRIC.limits,
          criteria: RUBRIC.criteria.map((c) => ({
            key: c.key,
            label: c.label,
            definition: c.definition,
            weight: c.weight,
            method: c.method,
            howEvaluated: c.howEvaluated,
            evidenceRequirement: c.evidenceRequirement,
            requires: c.requires,
            scale: c.scale,
          })),
        },
      ],
    });
  });

  router.post("/v1/evaluations", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "evaluation:create");
    deps.limiter.check(`submit:${p.organizationId}`);

    const parsed = tryParse(submitBody, await readJsonBody(ctx.req));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);
    const body = parsed.value;

    const idempotencyKey = headerValue(ctx.req.headers["idempotency-key"]);
    if (idempotencyKey !== null && (idempotencyKey.length < 8 || idempotencyKey.length > 200)) {
      throw new BadRequest("Idempotency-Key must be between 8 and 200 characters.");
    }

    const provider = body.provider ?? deps.config.ai.provider;
    const model = body.model ?? deps.config.ai.model;

    const prepared = await deps.db.withSystem(async (tx) => {
      const rubric = await findRubricVersion(tx, RUBRIC_KEY, RUBRIC_VERSION);
      const profile = await findModelProfile(tx, provider, model);
      return { rubric, profile };
    });

    if (!prepared.rubric) {
      throw new ServiceUnavailable(
        "The evaluation rubric has not been published to this database. Run the database seed step.",
      );
    }
    if (!prepared.profile) {
      throw new BadRequest(
        `No active model profile for provider "${provider}" and model "${model}". ` +
          `Ask an administrator to add one, or omit the fields to use the configured default.`,
      );
    }

    const created = await deps.db.withOrg(p.organizationId, async (tx) => {
      if (idempotencyKey !== null) {
        const existing = await findEvaluationByIdempotencyKey(tx, idempotencyKey);
        // A retried submission returns the original. Not an error: the client
        // asked for this evaluation to exist, and it does.
        if (existing) return { row: existing, replayed: true };
      }

      // The ceiling. Checked here so a customer who has spent the day's
      // allowance gets an immediate answer instead of a queue of evaluations
      // that fail one by one; the worker checks it again immediately before
      // the provider call, which is where it actually binds. Deliberately
      // after the idempotency replay above, so retrying a submission that was
      // already accepted is never refused by a limit reached since.
      const spend = await spendToday(tx);
      const limit = spend.limitMillicents ?? deps.config.ai.orgDailySpendLimitCents * 1000;
      if (spend.spentMillicents >= limit) {
        throw new SpendLimitReached(
          `This organization has reached its daily evaluation spend limit of ` +
            `${formatMillicents(limit)} (${formatMillicents(spend.spentMillicents)} used). ` +
            `It resets at 00:00 UTC.`,
          secondsUntilUtcMidnight(),
        );
      }

      const row = await createEvaluation(tx, {
        title: body.title,
        systemUnderTest: body.systemUnderTest,
        taskContext: body.taskContext,
        rubricVersionId: (prepared.rubric as { id: string }).id,
        modelProfileId: (prepared.profile as { id: string }).id,
        idempotencyKey,
        retentionDefaultDays: deps.config.retention.defaultDays,
        // From the key that authorized this submission. A signed-in person
        // carries no scope, so this is null and every agent runs.
        agentScope: p.agentScope ?? null,
        items: body.outputs.map((o, i) => ({
          ordinal: i,
          prompt: o.prompt,
          output: o.output,
          selfReportedConfidence: o.selfReportedConfidence,
          expectedReference: o.expectedReference,
          groundTruthCorrect: o.groundTruthCorrect,
        })),
        references: body.references.map((r) => ({ label: r.label, citation: r.citation, content: r.content })),
        createdByUserId: p.userId,
        createdByApiKeyId: p.apiKeyId,
      });

      /*
       * Spend an evaluation, now that there is one to attribute it to.
       *
       * Three products grant evaluations and a customer may hold more than one
       * at a time, so each is tried in turn and the first with units left pays.
       * The order is deliberate: the monthly plan expires at the end of its
       * period and the packs do not, so spending the perishable allowance
       * first is what a customer would do themselves. `consume_entitlement`
       * either spends or refuses, so trying them in sequence cannot spend two.
       *
       * Thrown inside the transaction, so a refused submission leaves no
       * evaluation, no items and no audit row behind.
       */
      let entitlementId: string | null = null;
      if (deps.config.billing.evaluationRequiresEntitlement) {
        for (const productKey of EVALUATION_PRODUCTS) {
          const spent = await consumeEntitlement(tx, {
            productKey,
            units: 1,
            consumerType: "evaluation",
            consumerId: row.id,
            apiKeyId: p.apiKeyId,
          });
          if (spent.allowed) {
            entitlementId = spent.entitlementId;
            break;
          }
        }
        if (entitlementId === null) {
          const single = await findProduct(tx, "harmony.evaluation.single");
          throw new PaymentRequired(
            "This organization has no evaluation allowance with units remaining. Buy one, a " +
              "pilot of fifty, or a month through /v1/billing/checkout. Nothing was evaluated " +
              "and nothing was charged.",
            {
              productKey: "harmony.evaluation.single",
              unitPriceCents: single?.amountCents ?? null,
              currency: single?.currency ?? null,
            },
          );
        }
      }

      await auditFromPrincipal(tx, p, {
        action: "evaluation.submit",
        targetType: "evaluation",
        targetId: row.id,
        outcome: "allowed",
        metadata: {
          outputs: body.outputs.length,
          references: body.references.length,
          entitlement: entitlementId ?? "not-metered",
        },
      });

      return { row, replayed: false };
    }).catch((err: unknown) => {
      const message = (err as Error).message ?? "";
      if (message.includes("evaluation_requests_organization_id_idempotency_key_key")) {
        throw new Conflict("An evaluation with that Idempotency-Key is already being created.");
      }
      throw err;
    });

    sendData(ctx.res, created.replayed ? 200 : 202, {
      evaluation: shapeEvaluation(created.row),
      replayedFromIdempotencyKey: created.replayed,
    });
  });

  router.get("/v1/evaluations", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "evaluation:read");
    const limit = clamp(Number.parseInt(ctx.query.get("limit") ?? "25", 10), 1, 100, 25);
    const offset = clamp(Number.parseInt(ctx.query.get("offset") ?? "0", 10), 0, 100_000, 0);
    const status = ctx.query.get("status");

    const page = await deps.db.withOrg(p.organizationId, (tx) =>
      listEvaluations(tx, { limit, offset, status }),
    );
    sendData(ctx.res, 200, {
      evaluations: page.rows.map(shapeEvaluation),
      pagination: { limit, offset, total: page.total },
    });
  });

  router.get("/v1/evaluations/:id", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "evaluation:read");
    const id = evaluationId(ctx.params["id"]);

    const found = await deps.db.withOrg(p.organizationId, async (tx) => {
      const row = await findEvaluation(tx, id);
      if (!row) return null;
      // Sequential, not Promise.all. These three run on one pooled client
      // inside a transaction, and a client can only execute one query at a
      // time: pg was serialising them anyway while warning that it will stop
      // doing so in pg@9. The concurrency was never real, so nothing is lost
      // by asking in order — and the warning was the only thing standing
      // between this and a runtime error on the next major upgrade.
      const items = await loadEvaluationItems(tx, id);
      const references = await loadEvaluationReferences(tx, id);
      const result = await findResult(tx, id);
      return { row, items, references, result };
    });

    if (!found) throw new NotFound("No evaluation with that id.");

    sendData(ctx.res, 200, {
      evaluation: shapeEvaluation(found.row),
      outputs: found.items.map((i) => ({
        ordinal: i.ordinal,
        hasPrompt: i.prompt !== null,
        outputLength: i.output.length,
        selfReportedConfidence: i.selfReportedConfidence,
        hasExpectedReference: i.expectedReference !== null,
        groundTruthCorrect: i.groundTruthCorrect,
      })),
      references: found.references.map((r) => ({ label: r.label, citation: r.citation })),
      result: found.result,
    });
  });

  router.get("/v1/evaluations/:id/result", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "evaluation:read");
    const id = evaluationId(ctx.params["id"]);
    const result = await deps.db.withOrg(p.organizationId, async (tx) => {
      const row = await findEvaluation(tx, id);
      if (!row) return null;
      return { status: row.status, result: await findResult(tx, id) };
    });
    if (!result) throw new NotFound("No evaluation with that id.");
    if (!result.result) {
      sendData(ctx.res, 200, { status: result.status, result: null, message: statusMessage(result.status) });
      return;
    }
    sendData(ctx.res, 200, { status: result.status, result: result.result });
  });

  router.get("/v1/evaluations/:id/report", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "report:read");
    const id = evaluationId(ctx.params["id"]);

    const found = await deps.db.withOrg(p.organizationId, async (tx) => {
      const row = await findEvaluation(tx, id);
      if (!row) return null;
      const report = await findReport(tx, id);
      if (report) {
        await auditFromPrincipal(tx, p, {
          action: "report.read",
          targetType: "evaluation",
          targetId: id,
          outcome: "allowed",
        });
      }
      // Reviews arrive after the worker wrote the report, so they are merged
      // when it is served rather than baked in at build time. The stored
      // document stays exactly what the automated run concluded; the review
      // is recorded alongside it, never over it.
      const reviews = report ? await reviewsForEvaluation(tx, id) : [];
      return { row, report, reviews };
    });

    if (!found) throw new NotFound("No evaluation with that id.");
    if (!found.report) {
      throw new NotFound(
        `No report yet. The evaluation is ${found.row.status}. ${statusMessage(found.row.status)}`,
      );
    }

    const document = applyReviewsToReport(found.report.document, found.reviews);

    if ((ctx.query.get("format") ?? "json") === "text") {
      // Re-rendered rather than served from storage, or the text format would
      // be the only one that silently omits the clinical sign-off.
      sendText(ctx.res, 200, found.reviews.length ? renderReportText(document) : found.report.renderedText);
      return;
    }
    sendData(ctx.res, 200, {
      report: document,
      formatVersion: found.report.formatVersion,
      generatedAt: found.report.generatedAt,
      version: found.report.version,
      reportId: found.report.reportId,
    });
  });

  /**
   * The report as a PDF.
   *
   * Rendered on demand from the stored document rather than kept as a blob.
   * Rendering is deterministic, so the bytes are the same every time; keeping
   * them would add a second copy of the same facts that could fall out of step
   * with the JSON the route above serves, and would need its own storage,
   * lifecycle and deletion path. An older version is still reachable by
   * `?version=`, because the document it renders from is retained.
   */
  router.get("/v1/evaluations/:id/report.pdf", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "report:read");
    const id = evaluationId(ctx.params["id"]);
    const wanted = ctx.query.get("version");
    const version = wanted === null ? null : Number.parseInt(wanted, 10);
    if (version !== null && (!Number.isInteger(version) || version < 1)) {
      throw new BadRequest("version must be a positive integer.");
    }

    const found = await deps.db.withOrg(p.organizationId, async (tx) => {
      const row = await findEvaluation(tx, id);
      if (!row) return null;
      const report = version === null
        ? await findReport(tx, id)
        : await findReportVersion(tx, id, version);
      if (report) {
        await auditFromPrincipal(tx, p, {
          action: "report.download",
          targetType: "evaluation",
          targetId: id,
          outcome: "allowed",
          metadata: { format: "pdf", version: report.version },
        });
      }
      // The PDF is the copy that gets printed and filed, so it must not be
      // the one format that omits the sign-off.
      const reviews = report ? await reviewsForEvaluation(tx, id) : [];
      return { row, report, reviews };
    });

    if (!found) throw new NotFound("No evaluation with that id.");
    if (!found.report) {
      throw new NotFound(
        version === null
          ? `No report yet. The evaluation is ${found.row.status}. ${statusMessage(found.row.status)}`
          : `No version ${String(version)} of this report.`,
      );
    }

    sendBinary(ctx.res, 200, renderReportPdf(applyReviewsToReport(found.report.document, found.reviews)), {
      contentType: "application/pdf",
      filename: `harmony-verify-${found.report.reportId}.pdf`,
    });
  });

  /** Every version of this evaluation's report, so a held reference resolves. */
  router.get("/v1/evaluations/:id/report/versions", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "report:read");
    const id = evaluationId(ctx.params["id"]);

    const found = await deps.db.withOrg(p.organizationId, async (tx) => {
      const row = await findEvaluation(tx, id);
      if (!row) return null;
      return { versions: await listReportVersions(tx, id) };
    });

    if (!found) throw new NotFound("No evaluation with that id.");
    sendData(ctx.res, 200, {
      versions: found.versions,
      current: found.versions.find((v) => v.supersededAt === null)?.version ?? null,
    });
  });

  /**
   * Erases an evaluation's content.
   *
   * What goes: the outputs, the references, the reports, the quotes inside
   * findings, the evaluator's prose, and the customer's own description of
   * what they submitted. Everything that could carry clinical text.
   *
   * What stays, deliberately: the evaluation row as a tombstone, its scores,
   * its token counts and its cost. Two reasons, both load-bearing. An audit
   * event recording that this evaluation was created, scored and erased has
   * to refer to something that still exists. And the daily spend ceiling sums
   * cost from these rows — if erasure removed them, an organization could
   * delete its way back under the ceiling and keep spending.
   *
   * Irreversible, and restricted to owners and admins. A member who can
   * submit should not be able to destroy a colleague's evidence.
   */
  router.del("/v1/evaluations/:id", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "evaluation:delete");
    const id = evaluationId(ctx.params["id"]);

    const outcome = await deps.db.withOrg(p.organizationId, async (tx) => {
      const row = await findEvaluationForUpdate(tx, id);
      if (!row) return { kind: "missing" as const };

      // A running evaluation would write its result over the tombstone a
      // moment later. The lock above holds the row, but the worker may
      // already be inside the provider call, so this is refused rather than
      // raced.
      if (row.status === "running" || (await hasRunningJob(tx, id))) {
        return { kind: "running" as const };
      }

      const erased = await eraseEvaluationContent(tx, id, "customer-request");
      if (!erased.erased) return { kind: "already" as const };

      await tx.query(
        `UPDATE evaluation_jobs SET state = 'failed', last_error = 'Content erased', updated_at = now()
          WHERE evaluation_request_id = $1 AND state = 'pending'`,
        [id],
      );
      await auditFromPrincipal(tx, p, {
        action: "evaluation.content_erased",
        targetType: "evaluation",
        targetId: id,
        outcome: "allowed",
        metadata: {
          reason: "customer-request",
          itemsErased: erased.items,
          referencesErased: erased.references,
          reportsErased: erased.reports,
        },
      });
      return { kind: "erased" as const, erased };
    });

    if (outcome.kind === "missing") throw new NotFound("No evaluation with that id.");
    if (outcome.kind === "running") {
      throw new Conflict(
        "This evaluation is being evaluated now and cannot be erased until it finishes. " +
          "Its result would be written over the erasure a moment later.",
      );
    }
    if (outcome.kind === "already") {
      throw new Conflict("This evaluation's content has already been erased.");
    }

    sendData(ctx.res, 200, {
      erased: true,
      id,
      itemsErased: outcome.erased.items,
      referencesErased: outcome.erased.references,
      reportsErased: outcome.erased.reports,
      note:
        "The outputs, references, reports and quoted text are gone and cannot be recovered. " +
        "The evaluation's scores, token counts and cost are kept: they are not content, the audit " +
        "trail refers to them, and the daily spend ceiling is calculated from them.",
    });
  });

  /**
   * Expert reviews of this evaluation.
   *
   * The reviewer is not named. What a customer can act on is what was judged
   * and by someone holding what verified credentials; the individual
   * clinician's name only invites pressure on them. A disagreement between
   * two reviewers appears as two reviews, because that is what it is.
   */
  router.get("/v1/evaluations/:id/reviews", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "evaluation:read");
    const id = evaluationId(ctx.params["id"]);

    const found = await deps.db.withOrg(p.organizationId, async (tx) => {
      const row = await findEvaluation(tx, id);
      if (!row) return null;
      return { reviews: await reviewsForEvaluation(tx, id) };
    });
    if (!found) throw new NotFound("No evaluation with that id.");

    const agreements = new Set(found.reviews.map((r) => r.agreement));
    sendData(ctx.res, 200, {
      reviews: found.reviews,
      count: found.reviews.length,
      // Said plainly rather than left to be inferred from the array length.
      reviewed: found.reviews.length > 0,
      reviewersDisagree: agreements.size > 1,
      note:
        found.reviews.length === 0
          ? "No qualified professional has reviewed this evaluation. Its scores are an automated " +
            "assessment only."
          : "Recorded beside the automated assessment, not over it. Where reviewers disagree, " +
            "every review is kept; nothing here reconciles them.",
    });
  });

  router.post("/v1/evaluations/:id/cancel", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "evaluation:cancel");
    const id = evaluationId(ctx.params["id"]);

    const outcome = await deps.db.withOrg(p.organizationId, async (tx) => {
      // FOR UPDATE, and the worker takes the same lock before it starts. The
      // audit reproduced the alternative: a cancel that returned 200 while a
      // worker already holding the job ran the evaluation to completion. The
      // customer saw "cancelled: true" and was charged for a full evaluation.
      const row = await findEvaluationForUpdate(tx, id);
      if (!row) return "missing" as const;
      if (row.status !== "queued") return "too-late" as const;
      // A job already in 'processing' means a worker claimed it before this
      // transaction took the lock. The status check above does not catch that:
      // the worker sets 'running' inside its own load transaction, which is
      // blocked behind us right now, so from here the row still reads 'queued'.
      // Refusing is the honest answer — the work is under way.
      if (await hasRunningJob(tx, id)) return "running" as const;
      await setEvaluationStatus(tx, id, "cancelled", "Cancelled by the customer.");
      await tx.query(
        `UPDATE evaluation_jobs SET state = 'failed', last_error = 'Cancelled', updated_at = now()
          WHERE evaluation_request_id = $1 AND state = 'pending'`,
        [id],
      );
      await auditFromPrincipal(tx, p, {
        action: "evaluation.cancel",
        targetType: "evaluation",
        targetId: id,
        outcome: "allowed",
      });
      return "cancelled" as const;
    });

    if (outcome === "missing") throw new NotFound("No evaluation with that id.");
    if (outcome === "too-late") throw new Conflict("Only a queued evaluation can be cancelled.");
    if (outcome === "running") {
      throw new Conflict(
        "This evaluation is already being evaluated and can no longer be cancelled. " +
          "It will complete; its result will be available shortly.",
      );
    }
    sendData(ctx.res, 200, { cancelled: true, id });
  });
}

function shapeEvaluation(row: {
  id: string; title: string; systemUnderTest: string; status: string;
  failureReason: string | null; createdAt: string; updatedAt: string; completedAt: string | null;
}) {
  return {
    id: row.id,
    title: row.title,
    systemUnderTest: row.systemUnderTest,
    status: row.status,
    failureReason: row.failureReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
  };
}

function evaluationId(raw: string | undefined): string {
  const parsed = tryParse(uuid(), raw);
  // An id that is not even a uuid cannot name a row, so this is a 404 rather
  // than a validation error — and it does not confirm what ids exist.
  if (!parsed.ok) throw new NotFound("No evaluation with that id.");
  return parsed.value;
}

const statusMessage = (status: string): string =>
  status === "queued"
    ? "It is waiting for a worker to pick it up."
    : status === "running"
      ? "It is being evaluated now."
      : status === "failed"
        ? "It failed; see failureReason."
        : status === "cancelled"
          ? "It was cancelled."
          : "It is complete.";

const headerValue = (v: string | string[] | undefined): string | null =>
  typeof v === "string" ? v.trim() || null : null;

const clamp = (n: number, lo: number, hi: number, fallback: number): number =>
  Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
