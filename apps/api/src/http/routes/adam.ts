import { createHash } from "node:crypto";
import {
  adamUsage,
  completeStatementVerification,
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
import { attachVerificationEntitlement, consumeEntitlement, findProduct } from "../../db/billing.ts";
import { auditFromPrincipal } from "../../db/repositories.ts";
import { detectFormat, readDimensions } from "../../adam/parse/containers.ts";
import { mediaToolsAvailable } from "../../adam/parse/media.ts";
import {
  IMAGE_NOTE_WITH_MODEL,
  MODALITY_STATUS,
  confidenceFor,
  verifyAudio,
  verifyImage,
  verifyStatement,
  verifyVideo,
} from "../../adam/verify.ts";
import { DETECTOR_VERSION, type ContentKind } from "../../adam/types.ts";
import { imageAnswer } from "../../adam/answer.ts";
import { createPixelDetector, type PixelReading } from "../../adam/detectors/pixels.ts";
import { FRAMEWORKS, coverageOf } from "../../adam/framework/index.ts";
import { assessImage } from "../../adam/framework/from-image.ts";
import {
  BadRequest, Conflict, NotFound, NotImplemented, PaymentRequired,
} from "../../lib/errors.ts";
import { tryParse, uuid } from "../../lib/validate.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { clientAddress } from "../client-address.ts";
import { sendData } from "../respond.ts";
import { readBinaryBody, readJsonBody, type Router } from "../router.ts";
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

/**
 * A file extension matching the declared type.
 *
 * ffmpeg chooses a demuxer partly from the path, so a .bin suffix makes it
 * guess where it could have known. The value is picked from this table and
 * never from the upload, so nothing a caller sends reaches the filename.
 */
function extensionFor(contentType: string): string {
  const table: Record<string, string> = {
    "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "video/x-matroska": "mkv",
    "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "m4a",
    "audio/ogg": "ogg", "audio/flac": "flac", "audio/webm": "weba",
    "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
  };
  return table[contentType] ?? "bin";
}

function kindOf(contentType: string): ContentKind | null {
  if (IMAGE_TYPES.has(contentType)) return "image";
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  // A statement is a claim and an optional source URL, so it is the one
  // submission that is genuinely JSON rather than bytes.
  if (contentType === "application/json") return "statement";
  if (contentType === "text/plain") return "statement";
  return null;
}

export function registerAdamRoutes(router: Router, deps: Deps): void {
  const pixels = deps.pixels ?? createPixelDetector();

  /**
   * The picture check must not take the file check down with it. A model that
   * throws leaves the metadata result standing and says the picture was not
   * examined.
   */
  const examine = async (bytes: Buffer, verification: string): Promise<PixelReading> => {
    try {
      return await pixels.read(bytes);
    } catch (err) {
      deps.log.error("adam: image model failed", { verification, err });
      return { ran: false, reason: "The image model failed on our side, so the picture itself was not examined." };
    }
  };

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
  router.get("/v1/adam/capabilities", async (ctx) => {
    // Rate-limited by address, because this now reads the catalogue and is the
    // one route here that an unauthenticated caller can reach. The limit is
    // the only thing standing between a public endpoint and a query per
    // request from anybody at all.
    deps.limiter.check(`adam-capabilities:${clientAddress(ctx.req, deps.config.rateLimit)}`);

    /*
     * Whether this MACHINE can do it, not whether the code exists.
     *
     * Video and audio are read with ffprobe and ffmpeg. The code for both is
     * written and tested — but a deployment without those binaries runs no
     * check at all, and this endpoint was reporting `supported: true` from a
     * static table regardless. An interface that trusts it then invites an
     * upload it cannot act on, which is the precise failure this product
     * cannot afford: advertising a capability the server does not have.
     *
     * Probed once per request rather than cached. It is two `-version` calls
     * against a local binary, and a cache would keep claiming a capability
     * through the deploy that removed it.
     */
    const [mediaTools, imageModel] = await Promise.all([mediaToolsAvailable(), pixels.available()]);
    const needsMediaTools = new Set(["video", "audio"]);

    // The prices come from the catalogue — the same rows a checkout is priced
    // from. They used to come from configuration, which meant the number a
    // visitor read on the Adam page and the number a customer would be charged
    // were two values that happened to agree. One of them had to go, and the
    // one that survives is the one money is taken against.
    const catalogue = await deps.db.withSystem(async (tx) => ({
      image: await findProduct(tx, "adam.image"),
      video: await findProduct(tx, "adam.video"),
      audio: await findProduct(tx, "adam.audio"),
    }));

    const priced = (kind: string) =>
      kind === "image" || kind === "video" || kind === "audio" ? catalogue[kind] : null;
    const priceOf = (kind: string): number | null => priced(kind)?.amountCents ?? null;

    sendData(ctx.res, 200, {
      detectorVersion: DETECTOR_VERSION,
      mediaToolsAvailable: mediaTools,
      imageModelAvailable: imageModel,
      modalities: Object.entries(MODALITY_STATUS).map(([kind, status]) => ({
        kind,
        supported: status.supported && (!needsMediaTools.has(kind) || mediaTools),
        note:
          status.supported && needsMediaTools.has(kind) && !mediaTools
            ? "The code for this is built, but this server has no ffprobe or ffmpeg, so no check " +
              "would run. This is an operational fault on our side, not a limit of the method."
            : kind === "image" && imageModel ? IMAGE_NOTE_WITH_MODEL : status.note,
        acceptedMediaTypes: status.acceptedMediaTypes,
        // What it costs, and whether it can be bought. Three facts that are
        // not the same: `supported` is whether THIS MACHINE can run the check,
        // `priceCents` is what the catalogue charges, and `purchasable` is
        // whether the catalogue will sell it. A modality can be built, priced,
        // and still not for sale. Saying all three is the honest answer, and
        // /v1/billing/products reports it when they disagree.
        priceCents: priceOf(kind),
        purchasable: priced(kind)?.availability === "available",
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
        // Kept for the clients that already read these two names. They are the
        // catalogue's figures now, not configuration's.
        basicCents: priceOf("image") ?? deps.config.adam.basicPriceCents,
        multimediaCents: priceOf("video") ?? deps.config.adam.multimediaPriceCents,
        imageCents: priceOf("image"),
        videoCents: priceOf("video"),
        audioCents: priceOf("audio"),
        enterprise: "Priced per agreement.",
        currency: catalogue.image?.currency ?? "USD",
        collection: deps.config.billing.enabled ? "active" : "not-active",
        metering: deps.config.billing.adamRequiresEntitlement ? "allowance-required" : "not-enforced",
        note: deps.config.billing.enabled
          ? "Prices come from the product catalogue, which is the same source a checkout is " +
            "priced from. " +
            (deps.config.billing.adamRequiresEntitlement
              ? "A verification spends a unit of a paid allowance; without one it is refused " +
                "with a 402 rather than run for free."
              : "Payment collection is configured but Adam is not yet metered in this " +
                "deployment, so a verification still runs without an allowance.")
          : "Prices are recorded on every verification and no payment is collected in this " +
            "deployment: no payment provider is configured.",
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
        imageModel
          ? "The image model estimates whether AI made a picture. It is sometimes wrong, it does not look for ordinary editing, and it was not tested on medical scans."
          : "No pixel-level model runs. Every image signal is read from what the file declares about itself.",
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
          "Send an image, video or audio file as the request body with its Content-Type set, or a " +
          "statement as application/json.",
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
    //
    // The price now comes from the catalogue rather than configuration, so the
    // figure recorded on the row is the figure a checkout for this product
    // would charge. Configuration remains the fallback for a database whose
    // catalogue row is missing, which should not happen and must not take the
    // detector down if it does.
    const product = await deps.db.withSystem((tx) => findProduct(tx, `adam.${kind}`));
    const listPriceCents = product?.amountCents ?? deps.config.adam.basicPriceCents;
    const priceCents = format === null ? 0 : listPriceCents;
    const priceTier: PriceTier = "basic";

    /*
     * Creation and metering are ONE TRANSACTION.
     *
     * Three things have to be true at once and the transaction is what makes
     * them true together:
     *
     *   * A retry must not spend a second unit. The idempotency check runs
     *     first, inside the same transaction, so a duplicate returns the
     *     original answer having consumed nothing.
     *   * A refusal must leave no trace. When the allowance is empty the
     *     PaymentRequired below is thrown from inside the transaction, so the
     *     verification row rolls back with it. Metering before the insert
     *     instead would spend a unit and then fail to record what it was
     *     spent on; metering after the commit would mean a verification that
     *     exists with nothing paying for it.
     *   * The usage record must name what used it. consume_entitlement takes
     *     the verification's id, which is why the row is inserted first — and
     *     why this cannot simply be done before the insert.
     *
     * Note that `consume_entitlement` is SECURITY DEFINER, which changes whose
     * privileges its writes run under and not which transaction they are in:
     * a rollback here undoes its increment too.
     */
    let entitlementId: string | null = null;
    let paymentState: "not-collected" | "entitlement" | "free" =
      format === null ? "free" : "not-collected";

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
      /*
       * Spend a unit, now that there is something to attribute it to.
       *
       * Only when the deployment has turned metering on: otherwise an
       * organization that has been using Adam while it was free would start
       * getting 402s the moment a payment provider appeared in the
       * environment, which is a billing change arriving as an outage.
       *
       * An unreadable file is never metered. It is priced at zero above, and
       * spending a unit of a paid allowance on "we could not read this" is the
       * same dishonesty as putting it on an invoice.
       */
      if (format !== null && deps.config.billing.adamRequiresEntitlement) {
        const spent = await consumeEntitlement(tx, {
          productKey: `adam.${kind}`,
          units: 1,
          consumerType: "adam_verification",
          consumerId: row.id,
          apiKeyId: p.apiKeyId,
        });
        if (!spent.allowed) {
          // Thrown inside the transaction, so this row never existed.
          throw new PaymentRequired(
            `This organization has no Adam ${kind} allowance with units remaining. Buy one ` +
              `through /v1/billing/checkout. Nothing was verified and nothing was charged.`,
            {
              productKey: `adam.${kind}`,
              unitPriceCents: listPriceCents,
              currency: product?.currency ?? "USD",
            },
          );
        }
        entitlementId = spent.entitlementId;
        paymentState = "entitlement";
      }

      // Which allowance paid for it, so the Adam history and the billing
      // history are one history rather than two lists trusted to agree.
      if (paymentState !== "not-collected") {
        await attachVerificationEntitlement(tx, row.id, entitlementId, paymentState);
      }

      await auditFromPrincipal(tx, p, {
        action: "adam.verification.submit",
        targetType: "adam_verification",
        targetId: row.id,
        outcome: "allowed",
        // The digest, not the file and not the filename: enough to tie an
        // audit line to a submission without putting the customer's own words
        // in a log.
        metadata: {
          kind, bytes: bytes.length, sha256: digest, readable: format !== null,
          paymentState, entitlementId,
        },
      });
      return { row: { ...row, paymentState, entitlementId }, replayed: false };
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
      result =
        kind === "video" ? await verifyVideo(bytes, extensionFor(declaredType))
        : kind === "audio" ? await verifyAudio(bytes, extensionFor(declaredType))
        : verifyImage(bytes, format === null ? null : await examine(bytes, created.row.id));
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

  /**
   * Check a statement against the source cited for it.
   *
   * Its own endpoint because the request is genuinely different: a claim and
   * an optional URL, not a file, and the answer uses the statement
   * vocabulary (supported / contradicted / misleading / unverified) rather
   * than the media one.
   *
   * The URL is fetched server-side, which is a request-forgery surface. See
   * adam/parse/source.ts for what it is allowed to reach.
   */
  router.post("/v1/adam/statements", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "adam:verify");
    deps.limiter.check(`adam:${p.organizationId}`);

    const body = (await readJsonBody(ctx.req)) as Record<string, unknown>;
    const statement = typeof body.statement === "string" ? body.statement.trim() : "";
    const sourceUrlRaw = typeof body.sourceUrl === "string" ? body.sourceUrl.trim() : "";
    const sourceUrl = sourceUrlRaw.length > 0 ? sourceUrlRaw : null;

    if (statement.length === 0) {
      throw new BadRequest("Send a statement to check, as {\"statement\": \"…\"}.");
    }
    if (statement.length > 5000) {
      throw new BadRequest("That statement is longer than 5000 characters. Send the specific claim.");
    }
    if (sourceUrl !== null && sourceUrl.length > 2048) {
      throw new BadRequest("That source URL is too long.");
    }

    const digest = createHash("sha256").update(`${statement}\n${sourceUrl ?? ""}`).digest("hex");

    const created = await deps.db.withOrg(p.organizationId, async (tx) => {
      const row = await createVerification(tx, {
        kind: "statement",
        contentSha256: digest,
        byteSize: Buffer.byteLength(statement, "utf8"),
        mediaType: "application/json",
        originalFilename: null,
        pixelWidth: null,
        pixelHeight: null,
        priceCents: 0,
        priceTier: "basic",
        idempotencyKey: null,
        createdByUserId: p.userId,
        createdByApiKeyId: p.apiKeyId,
        retentionDefaultDays: deps.config.retention.defaultDays,
      });
      await auditFromPrincipal(tx, p, {
        action: "adam.statement.submit",
        targetType: "adam_verification",
        targetId: row.id,
        outcome: "allowed",
        // The digest and the host, never the claim itself: a customer's words
        // do not belong in an audit log.
        metadata: {
          sha256: digest,
          sourceHost: sourceUrl ? (() => { try { return new URL(sourceUrl).hostname; } catch { return null; } })() : null,
        },
      });
      return row;
    });

    let result;
    try {
      result = await verifyStatement(statement, sourceUrl);
    } catch (err) {
      const reason = `The statement checker failed: ${String((err as Error).message ?? "unknown")}`;
      await deps.db.withOrg(p.organizationId, (tx) => failVerification(tx, created.id, reason));
      deps.log.error("adam: statement checker threw", { verification: created.id, err });
      throw new BadRequest(
        "Adam could not check this statement. The attempt is recorded as failed; nothing was concluded from it.",
      );
    }

    const finished = await deps.db.withOrg(p.organizationId, async (tx) => {
      await completeStatementVerification(tx, created.id, result, statement, sourceUrl);
      const row = await findVerification(tx, created.id);
      return { row, signals: await loadSignals(tx, created.id) };
    });
    if (!finished.row) throw new NotFound("The verification disappeared while it was being written.");

    sendData(ctx.res, 201, {
      verification: shape(finished.row, finished.signals),
      statement: {
        verdict: result.verdict,
        confidence: result.confidence,
        summary: result.summary,
        source: result.source,
        limits: result.limits,
      },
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
    // A statement gets a verdict, not an outcome; media gets the reverse. The
    // database refuses a row carrying both, so exactly one of these two fields
    // is populated and a client can branch on `kind` without guessing.
    statementVerdict: row.statementVerdict,
    // Derived from the stored signals rather than stored itself, so a change
    // to how confidence is reasoned about applies to past verifications too
    // instead of leaving a column of figures computed by an older rule.
    // Null in the list view, where signals are not loaded: a confidence
    // computed from signals nobody fetched would be a guess.
    confidence: confidenceOf(row, signals),
    // The plain answer to "is it AI?", derived from the same signals. Images
    // only, and null where the file could not be opened or is not loaded.
    answer:
      row.kind === "image" && signals !== null && signals.length > 0 ? imageAnswer(signals) : null,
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
      // 'not-collected' on every row written before billing existed, and on
      // every row in a deployment where Adam is not metered. 'entitlement'
      // means a unit of a paid allowance was spent, and entitlementId says
      // which. 'free' means nothing was charged because nothing was read.
      paymentState: row.paymentState,
      entitlementId: row.entitlementId,
    },
    createdAt: row.createdAt,
    completedAt: row.completedAt,
    retentionUntil: row.retentionUntil,
    contentErasedAt: row.contentDeletedAt,
    contentErasedReason: row.contentDeletedReason,
  };
}

/**
 * Confidence for either kind of row, from stored signals.
 *
 * Statements do not go through `confidenceFor`, which reasons about signals
 * pointing toward or away from a media outcome. The rule here is the same one
 * `statementConfidence` applies at verification time, re-derived from what was
 * stored: a verdict of `misleading` means the page was read and the claim's
 * terms were largely absent; an unreachable source establishes nothing either
 * way; anything else was assessed but not read for meaning.
 */
function confidenceOf(row: VerificationRow, signals: readonly SignalRow[] | null) {
  if (signals === null) return null;
  if (row.kind === "statement") {
    if (row.statementVerdict === null) return null;
    if (row.statementVerdict === "misleading") {
      return {
        level: "moderate" as const,
        basis:
          "The source was fetched and its text measured against the claim's distinctive terms. " +
          "Most of them do not appear on the page.",
      };
    }
    // `low` is earned, not assumed: it means a source was actually fetched.
    // Falling through to it unless the source was explicitly unreachable gave
    // a statement submitted with NO source the basis "the source was reached
    // and assessed", which described a fetch that never happened.
    if (!signals.some((s) => s.code === "statement.source.reachable")) {
      return {
        level: "none" as const,
        basis: signals.some((s) => s.code === "statement.source.unreachable")
          ? "The source could not be read, so nothing was established either way."
          : "No source was read, so nothing was established either way.",
      };
    }
    return {
      level: "low" as const,
      basis:
        "The source was reached and assessed for date, attribution and topic, but was not read " +
        "for meaning, so whether it supports the claim is still open.",
    };
  }
  return row.outcome === null ? null : confidenceFor(row.outcome, signals);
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
