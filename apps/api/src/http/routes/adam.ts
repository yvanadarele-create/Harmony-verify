import { createHash } from "node:crypto";
import {
  adamUsage,
  completeVerification,
  createVerification,
  eraseVerificationContent,
  failVerification,
  findVerification,
  findVerificationByIdempotencyKey,
  listVerifications,
  loadSignals,
  type PriceTier,
  type SignalRow,
  type VerificationRow,
} from "../../db/adam.ts";
import { auditFromPrincipal } from "../../db/repositories.ts";
import { detectFormat, readDimensions } from "../../adam/parse/containers.ts";
import { MODALITY_STATUS, confidenceFor, verifyImage } from "../../adam/verify.ts";
import { DETECTOR_VERSION, type ContentKind } from "../../adam/types.ts";
import { FRAMEWORKS, coverageOf } from "../../adam/framework/index.ts";
import { assessImage } from "../../adam/framework/from-image.ts";
import { BadRequest, Conflict, NotFound, NotImplemented } from "../../lib/errors.ts";
import { tryParse, uuid } from "../../lib/validate.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import { readBinaryBody, type Router } from "../router.ts";
import type { Deps } from "../deps.ts";

/**
 * Adam's API.
 *
 * Four things here are decisions rather than plumbing, and each is the reason
 * the surrounding code looks the way it does.
 *
 * 1. A MODALITY WITH NO DETECTOR IS REFUSED BEFORE THE BODY IS READ. Video,
 *    audio and claim-checking are not built: no vendor is connected and no
 *    model is called. The refusal is a 501 that names what is missing, sent
 *    from the Content-Type header alone, so a customer never uploads 400MB to
 *    be told afterwards. The alternative — accepting it into a queue — would
 *    be a progress bar for work that can never happen.
 *
 * 2. THE FILE IS NEVER STORED. It is read, hashed, measured, and dropped when
 *    the handler returns. What persists is the description and the evidence.
 *    See migration 020 for why.
 *
 * 3. THE DETECTOR RUNS BETWEEN TWO TRANSACTIONS, not inside one. If it throws
 *    on a crafted file, the verification survives as `failed` with a reason,
 *    rather than rolling back and leaving the customer a 500 and no record.
 *
 * 4. A PRICE IS RECORDED AND NOTHING IS CHARGED. There is no customer payment
 *    collection in this service. The price is on the row so that it can be
 *    measured against what a verification actually costs to run, which has to
 *    happen before anyone is billed. The database refuses to mark a
 *    verification paid.
 */

/** What a media type means for Adam. Deliberately narrow. */
const IMAGE_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);

function kindOf(contentType: string): ContentKind | null {
  if (IMAGE_TYPES.has(contentType)) return "image";
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  if (contentType === "text/plain") return "statement";
  return null;
}

export function registerAdamRoutes(router: Router, deps: Deps): void {
  /**
   * What Adam can and cannot do, and what it costs.
   *
   * Served from the same MODALITY_STATUS the verification path reads, so this
   * cannot drift into advertising a capability the detector does not have.
   */
  /*
   * Deliberately open, unlike every other route here.
   *
   * This answers "what can Adam do, and what does it cost" — the detector
   * version, which modalities are built, the upload limit, what the four
   * outcomes mean and what the product does not establish. All of it is
   * published on the website already. Requiring a credential meant a visitor
   * on the Adam page was shown an authentication error where the list of
   * capabilities should be, which is both unhelpful and the kind of thing
   * that makes a product look broken. It carries no tenant data, so there is
   * nothing here for a credential to protect.
   */
  router.get("/v1/adam/capabilities", (ctx) => {
    sendData(ctx.res, 200, {
      detectorVersion: DETECTOR_VERSION,
      modalities: Object.entries(MODALITY_STATUS).map(([kind, status]) => ({
        kind,
        supported: status.supported,
        note: status.note,
        acceptedMediaTypes: kind === "image" ? [...IMAGE_TYPES].filter((t) => t !== "image/jpg") : [],
      })),
      maxUploadBytes: deps.config.adam.maxUploadBytes,
      outcomes: [
        {
          key: "evidence-of-generation",
          meaning: "Something in the file states or strongly indicates that a machine produced it.",
        },
        {
          key: "possible-indicators",
          meaning: "Something was found that is consistent with generation but is not conclusive.",
        },
        {
          key: "no-indicators-found",
          meaning:
            "The checks performed found nothing. This is not a finding of authenticity: a file " +
            "that has been screenshotted or re-encoded carries no markers to find.",
        },
        {
          key: "insufficient-evidence",
          meaning: "There was nothing readable to work with, so no conclusion is offered.",
        },
      ],
      pricing: {
        basicCents: deps.config.adam.basicPriceCents,
        multimediaCents: deps.config.adam.multimediaPriceCents,
        enterprise: "Priced per agreement.",
        collection: "not-active",
        note:
          "Prices are recorded on every verification and no payment is collected. This service " +
          "has no customer payment integration, and the database refuses to mark a verification paid.",
      },
      /*
       * The verification frameworks, served from the same objects the
       * verification path scores against. A customer can read exactly what
       * is checked, what each criterion is worth, what it cannot establish,
       * and how much of it is actually built — and none of it can drift
       * from the implementation, because there is only one copy.
       */
      frameworks: Object.values(FRAMEWORKS).map((f) => {
        const cov = coverageOf(f);
        return {
          key: f.key,
          version: f.version,
          title: f.title,
          scope: f.scope,
          neverClaims: f.neverClaims,
          coverage: {
            implemented: cov.implemented,
            partial: cov.partial,
            notBuilt: cov.notBuilt,
            implementedWeight: cov.implementedWeight,
            criteria: f.criteria.length,
          },
          criteria: f.criteria.map((c) => ({
            key: c.key,
            label: c.label,
            definition: c.definition,
            whyItMatters: c.whyItMatters,
            evidenceRequired: c.evidenceRequired,
            method: c.method,
            contributesTo: c.contributesTo,
            weight: c.weight,
            weightRationale: c.weightRationale,
            limitations: c.limitations,
            inconclusiveWhen: c.inconclusiveWhen,
            canVeto: c.canVeto,
            status: c.status,
            implementedBy: c.implementedBy,
          })),
        };
      }),
      limits: [
        "Adam does not identify who created content.",
        "Adam does not judge whether what content depicts is true.",
        "Adam does not produce evidentiary proof for a court.",
        "No pixel-level model runs. Every image signal is read from what the file declares about itself.",
      ],
    });
  });

  /**
   * Submit content for verification.
   *
   * The body is the file, with its own Content-Type. Not JSON, not multipart:
   * see readBinaryBody for why.
   */
  router.post("/v1/adam/verifications", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "adam:verify");
    deps.limiter.check(`adam:${p.organizationId}`);

    const declaredType = (ctx.req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const kind = kindOf(declaredType);
    if (kind === null) {
      throw new BadRequest(
        `Adam does not accept ${declaredType === "" ? "a request with no Content-Type" : declaredType}. ` +
          `Send a JPEG, PNG or WebP image as the request body with its Content-Type set.`,
      );
    }

    // Refused from the header, before a byte is read. Decision 1 above.
    const status = MODALITY_STATUS[kind];
    if (!status.supported) {
      throw new NotImplemented(
        `Adam cannot verify ${kind} yet, so it is not going to accept the upload and guess. ${status.note}`,
        { kind, supported: ["image"] },
      );
    }

    const idempotencyKey = headerValue(ctx.req.headers["idempotency-key"]);
    if (idempotencyKey !== null && (idempotencyKey.length < 8 || idempotencyKey.length > 200)) {
      throw new BadRequest("Idempotency-Key must be between 8 and 200 characters.");
    }

    const { bytes } = await readBinaryBody(ctx.req, deps.config.adam.maxUploadBytes);

    const format = detectFormat(bytes);
    const dimensions = readDimensions(bytes);
    const digest = createHash("sha256").update(bytes).digest("hex");

    // A file Adam cannot open as an image is still recorded — the customer
    // asked a question and gets an answer — but it is priced at nothing,
    // because no check ran. Charging for "we could not read this" is how an
    // invoice starts being dishonest.
    const priceCents = format === null ? 0 : deps.config.adam.basicPriceCents;
    const priceTier: PriceTier = "basic";

    const created = await deps.db.withOrg(p.organizationId, async (tx) => {
      if (idempotencyKey !== null) {
        const existing = await findVerificationByIdempotencyKey(tx, idempotencyKey);
        if (existing) return { row: existing, replayed: true };
      }
      const row = await createVerification(tx, {
        kind,
        contentSha256: digest,
        byteSize: bytes.length,
        mediaType: declaredType,
        originalFilename: safeFilename(headerValue(ctx.req.headers["x-adam-filename"])),
        pixelWidth: dimensions?.width ?? null,
        pixelHeight: dimensions?.height ?? null,
        priceCents,
        priceTier,
        idempotencyKey,
        createdByUserId: p.userId,
        createdByApiKeyId: p.apiKeyId,
        retentionDefaultDays: deps.config.retention.defaultDays,
      });
      await auditFromPrincipal(tx, p, {
        action: "adam.verification.submit",
        targetType: "adam_verification",
        targetId: row.id,
        outcome: "allowed",
        // The digest, not the file and not the filename: enough to tie an
        // audit line to a submission without putting the customer's own words
        // in a log.
        metadata: { kind, bytes: bytes.length, sha256: digest, readable: format !== null },
      });
      return { row, replayed: false };
    }).catch((err: unknown) => {
      if (String((err as Error).message ?? "").includes("adam_idempotency_per_org")) {
        throw new Conflict("A verification with that Idempotency-Key is already being created.");
      }
      throw err;
    });

    if (created.replayed) {
      const signals = await deps.db.withOrg(p.organizationId, (tx) => loadSignals(tx, created.row.id));
      sendData(ctx.res, 200, {
        verification: shape(created.row, signals),
        replayedFromIdempotencyKey: true,
      });
      return;
    }

    // Outside any transaction. Decision 3 above.
    let result;
    try {
      result = verifyImage(bytes);
    } catch (err) {
      const reason = `The detector could not process this file: ${String((err as Error).message ?? "unknown")}`;
      await deps.db.withOrg(p.organizationId, (tx) => failVerification(tx, created.row.id, reason));
      deps.log.error("adam: detector threw", { verification: created.row.id, err });
      throw new BadRequest(
        "Adam could not process this file. The verification is recorded as failed; nothing was " +
          "concluded from it.",
      );
    }

    const finished = await deps.db.withOrg(p.organizationId, async (tx) => {
      await completeVerification(tx, created.row.id, result);
      const row = await findVerification(tx, created.row.id);
      return { row, signals: await loadSignals(tx, created.row.id) };
    });
    if (!finished.row) throw new NotFound("The verification disappeared while it was being written.");

    sendData(ctx.res, 201, {
      verification: shape(finished.row, finished.signals),
      /*
       * The same verification read through the image framework: three
       * separate answers rather than one outcome, every criterion's
       * verdict, and — the part that matters — what could not be assessed
       * and why. Served beside the original shape rather than replacing
       * it, so existing integrations keep working.
       */
      assessment: assessImage(result),
    });
  });

  router.get("/v1/adam/verifications", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "adam:read");
    const limit = clamp(Number.parseInt(ctx.query.get("limit") ?? "25", 10), 1, 100, 25);
    const offset = clamp(Number.parseInt(ctx.query.get("offset") ?? "0", 10), 0, 100_000, 0);

    const page = await deps.db.withOrg(p.organizationId, (tx) =>
      listVerifications(tx, {
        limit,
        offset,
        kind: ctx.query.get("kind"),
        outcome: ctx.query.get("outcome"),
      }),
    );

    sendData(ctx.res, 200, {
      verifications: page.rows.map((r) => shape(r, null)),
      pagination: { limit, offset, total: page.total },
    });
  });

  router.get("/v1/adam/verifications/:id", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "adam:read");
    const id = verificationId(ctx.params["id"]);

    const found = await deps.db.withOrg(p.organizationId, async (tx) => {
      const row = await findVerification(tx, id);
      if (!row) return null;
      return { row, signals: await loadSignals(tx, row.id) };
    });
    if (!found) throw new NotFound("No verification with that id.");

    sendData(ctx.res, 200, { verification: shape(found.row, found.signals) });
  });

  /**
   * What this organization has asked Adam, and what it would have cost.
   *
   * Counts, not revenue. `wouldHaveCostCents` is exactly what its name says:
   * the sum of the prices recorded on these rows, none of which has been
   * charged to anyone.
   */
  router.get("/v1/adam/usage", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "adam:read");
    const days = clamp(Number.parseInt(ctx.query.get("days") ?? "30", 10), 1, 3650, 30);
    const usage = await deps.db.withOrg(p.organizationId, (tx) => adamUsage(tx, days));
    sendData(ctx.res, 200, {
      windowDays: days,
      ...usage,
      note:
        "wouldHaveCostCents is the sum of the prices recorded on these verifications. No payment " +
        "has been collected for any of them; this service has no customer payment integration.",
    });
  });

  /**
   * Erase a verification's content.
   *
   * What goes: the filename, the digest, the summary and every signal. What
   * stays: the outcome, the kind, the dimensions, the price and the dates —
   * none of which came from the customer's file, and all of which the usage
   * history reads. The response says plainly that a conclusion now stands
   * without its evidence, because a reader who finds it later should not have
   * to guess why the signals are missing.
   */
  router.del("/v1/adam/verifications/:id", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "adam:delete");
    const id = verificationId(ctx.params["id"]);

    const outcome = await deps.db.withOrg(p.organizationId, async (tx) => {
      const row = await findVerification(tx, id);
      if (!row) return { kind: "missing" as const };
      if (row.contentDeletedAt !== null) return { kind: "already" as const };
      const erased = await eraseVerificationContent(tx, id, p.userId, "customer-request");
      if (!erased.erased) return { kind: "already" as const };
      await auditFromPrincipal(tx, p, {
        action: "adam.verification.content_erased",
        targetType: "adam_verification",
        targetId: id,
        outcome: "allowed",
        metadata: { reason: "customer-request", signalsErased: erased.signals },
      });
      return { kind: "erased" as const, signals: erased.signals };
    });

    if (outcome.kind === "missing") throw new NotFound("No verification with that id.");
    if (outcome.kind === "already") {
      throw new Conflict("This verification's content has already been erased.");
    }

    sendData(ctx.res, 200, {
      erased: true,
      id,
      signalsErased: outcome.signals,
      note:
        "The filename, the file digest, the summary and every signal are gone and cannot be " +
        "recovered. The outcome, the kind, the dimensions, the price and the dates are kept: they " +
        "are not content from your file and the usage history is calculated from them. The outcome " +
        "now stands without the evidence that produced it.",
    });
  });
}

/* ============================================================== shaping == */

/**
 * What a customer sees.
 *
 * Signals are omitted from list responses (`signals: null`) rather than
 * loaded for every row — a page of twenty-five would be twenty-five extra
 * queries for data nobody reads in a list. The field is present and null so
 * a client can tell "not loaded" from "none found", which matter for
 * different reasons.
 */
function shape(row: VerificationRow, signals: readonly SignalRow[] | null) {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    outcome: row.outcome,
    // Derived from the stored signals rather than stored itself, so a change
    // to how confidence is reasoned about applies to past verifications too
    // instead of leaving a column of figures computed by an older rule.
    // Null in the list view, where signals are not loaded: a confidence
    // computed from signals nobody fetched would be a guess.
    confidence:
      signals === null || row.outcome === null ? null : confidenceFor(row.outcome, signals),
    summary: row.summary,
    signals,
    signalCount: signals === null ? null : signals.length,
    limits: row.limits,
    notChecked: row.notChecked,
    detectorVersion: row.detectorVersion,
    failureReason: row.failureReason,
    submission: {
      sha256: row.contentSha256,
      byteSize: row.byteSize,
      mediaType: row.mediaType,
      filename: row.originalFilename,
      pixelWidth: row.pixelWidth,
      pixelHeight: row.pixelHeight,
      stored: false,
    },
    price: {
      cents: row.priceCents,
      tier: row.priceTier,
      paymentState: row.paymentState,
    },
    createdAt: row.createdAt,
    completedAt: row.completedAt,
    retentionUntil: row.retentionUntil,
    contentErasedAt: row.contentDeletedAt,
    contentErasedReason: row.contentDeletedReason,
  };
}

function verificationId(raw: string | undefined): string {
  const parsed = tryParse(uuid(), raw);
  // Not a uuid cannot name a row, so this is a 404 and not a 422: it also
  // declines to confirm what ids exist.
  if (!parsed.ok) throw new NotFound("No verification with that id.");
  return parsed.value;
}

/**
 * A filename is customer-supplied text that will be shown back to them in a
 * list and written to a database. Reduced to characters that cannot be
 * mistaken for structure by anything downstream, and truncated.
 */
function safeFilename(raw: string | null): string | null {
  if (raw === null) return null;
  const cleaned = raw.replace(/[^A-Za-z0-9._ -]/g, "_").trim().slice(0, 200);
  return cleaned === "" ? null : cleaned;
}

const headerValue = (v: string | string[] | undefined): string | null =>
  typeof v === "string" ? v.trim() || null : null;

const clamp = (n: number, lo: number, hi: number, fallback: number): number =>
  Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
