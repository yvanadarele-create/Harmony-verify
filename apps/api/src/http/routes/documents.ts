/**
 * Turning an uploaded document into text a customer can submit.
 *
 * Extraction is its own step, not folded into submitting an evaluation, and
 * that is deliberate. Reading a document is lossy: a table becomes prose, a
 * header becomes a paragraph, a two-column PDF interleaves. If the upload
 * created the evaluation directly, the customer would discover that only in
 * the report — having paid for it. Here they get the text back, see what was
 * read, correct it, and submit what they meant.
 *
 * Nothing is stored. The bytes are read, the text is returned, and the file
 * is gone: a clinical document is exactly the kind of thing that should not
 * accumulate on a server that has no reason to keep it.
 */

import { extractDocument, MAX_DOCUMENT_BYTES, pdfToolAvailable } from "../../documents/extract.ts";
import { auditFromPrincipal } from "../../db/repositories.ts";
import { BadRequest, PayloadTooLarge, ServiceUnavailable } from "../../lib/errors.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import { readBinaryBody, type Router } from "../router.ts";
import type { Deps } from "../deps.ts";

/** A filename is display text, never a path. */
function safeName(raw: string | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().slice(0, 200);
  if (trimmed === "") return null;
  // Strip anything that could be read as a path or a control character. The
  // name is echoed back to a browser and recorded in an audit line; it is
  // never used to open, write or name a file.
  const cleaned = trimmed.replace(/[\u0000-\u001f\u007f]/g, "").replace(/[\\/]/g, "_");
  return cleaned === "" ? null : cleaned;
}

export function registerDocumentRoutes(router: Router, deps: Deps): void {
  /**
   * Read a document and return its text.
   *
   * The body is the file itself, as with Adam's uploads, so a customer can
   * send it with one curl and no multipart encoding.
   */
  router.post("/v1/documents/extract", async (ctx) => {
    // evaluation:create rather than a new permission: this exists to prepare
    // an evaluation, and anyone who may submit one may read a document into it.
    const p = requirePermission(requirePrincipal(ctx.principal as never), "evaluation:create");
    deps.limiter.check(`documents:${p.organizationId}`);

    const filename = safeName(ctx.req.headers["x-document-filename"] as string | undefined);

    let bytes: Buffer;
    try {
      ({ bytes } = await readBinaryBody(ctx.req, MAX_DOCUMENT_BYTES));
    } catch (err) {
      if (err instanceof PayloadTooLarge) throw err;
      throw new BadRequest("The document could not be read from the request body.");
    }

    const result = await extractDocument(bytes, filename ?? "upload");

    if (!result.ok) {
      // An operational fault is OUR failure and says so with a 503; a bad or
      // unsupported file is the customer's to fix and gets a 400. Collapsing
      // the two would have them re-exporting a perfectly good PDF because a
      // tool is missing on our server.
      if (result.operational) throw new ServiceUnavailable(result.reason);
      throw new BadRequest(result.reason);
    }

    await deps.db.withOrg(p.organizationId, (tx) =>
      auditFromPrincipal(tx, p, {
        action: "document.extract",
        targetType: "document",
        targetId: null,
        outcome: "allowed",
        // The shape of the document, never its words: a clinical document's
        // contents do not belong in an audit log.
        metadata: {
          kind: result.kind,
          bytes: String(bytes.length),
          paragraphs: String(result.paragraphs.length),
        },
      }),
    );

    sendData(ctx.res, 200, {
      kind: result.kind,
      filename,
      text: result.text,
      /** One candidate output each, for the customer to keep, edit or drop. */
      paragraphs: result.paragraphs,
      truncated: result.truncated,
      stored: false,
      note:
        "This text was read from your document and is not stored. Check it before submitting — " +
        "tables, columns and headers do not always survive extraction.",
    });
  });

  /**
   * Which document formats this server can actually read.
   *
   * So an interface can offer what works instead of what is implemented. PDF
   * depends on a binary that a deployment may not have; Word does not depend
   * on anything. Reported per format rather than as one flag, because
   * disabling Word upload when poppler is missing would withhold a path that
   * works perfectly.
   */
  router.get("/v1/documents/availability", async (ctx) => {
    requirePermission(requirePrincipal(ctx.principal as never), "evaluation:create");
    const pdf = await pdfToolAvailable();

    sendData(ctx.res, 200, {
      formats: {
        word: true,
        pdf,
        text: true,
      },
      maxBytes: MAX_DOCUMENT_BYTES,
      reason: pdf
        ? null
        : "This server cannot read PDFs: the pdftotext tool is not installed on it. Word and plain text are unaffected.",
    });
  });

}
