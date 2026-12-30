/**
 * Credentials: a learner's own, and the public verification of anyone's.
 *
 * The verification route is PUBLIC and that is the point of the whole
 * feature. A credential nobody can check is a picture; a credential an
 * employer can check in one click without an account is evidence.
 *
 * It is also the only place in this API where an unauthenticated caller
 * reaches real records, so it is deliberately narrow: one lookup by an
 * unguessable id, returning only what a stranger may see, rate limited by
 * address because an open endpoint invites a crawler.
 */

import { encodeQr } from "../../certificates/qr.ts";
import { renderCertificatePdf } from "../../certificates/pdf.ts";
import { credentialsForUser, verifyCredential } from "../../db/certification.ts";
import { NotFound } from "../../lib/errors.ts";
import { requirePrincipal } from "../authenticate.ts";
import { clientAddress } from "../client-address.ts";
import { sendBinary, sendData } from "../respond.ts";
import type { Router } from "../router.ts";
import type { Deps } from "../deps.ts";

/** Where a credential is checked. The QR and the printed URL both point here. */
function verificationUrl(deps: Deps, publicId: string): string {
  return `${deps.config.publicSiteUrl.replace(/\/+$/, "")}/credential/${publicId}`;
}

export function registerCredentialRoutes(router: Router, deps: Deps): void {
  /**
   * Public verification. No session, no key, no account.
   *
   * Returns the credential's status as it is NOW: a revoked or lapsed
   * credential reads as revoked or expired here the moment it becomes so,
   * because the status is computed rather than stored.
   */
  router.get("/v1/credentials/:publicId", async (ctx) => {
    deps.limiter.check(`credential:${clientAddress(ctx.req, deps.config.rateLimit)}`);
    const publicId = String(ctx.params["publicId"] ?? "");

    const found = await verifyCredential(deps.db, publicId, "web");
    // The same answer for a malformed id and an id that does not exist. A
    // different one would turn this into an oracle for guessing ids.
    if (!found) throw new NotFound("No credential with that identifier.");

    sendData(ctx.res, 200, {
      credential: found,
      verificationUrl: verificationUrl(deps, publicId),
      issuer: "Harmony Verify",
    });
  });

  /**
   * The certificate itself, at the same public id.
   *
   * Public because a certificate is made to be forwarded: a learner sends the
   * PDF to an employer who has no account here, and a download that demanded
   * one would defeat the document's purpose. The id is the secret.
   */
  router.get("/v1/credentials/:publicId/certificate.pdf", async (ctx) => {
    deps.limiter.check(`certificate:${clientAddress(ctx.req, deps.config.rateLimit)}`);
    const publicId = String(ctx.params["publicId"] ?? "");

    const found = await verifyCredential(deps.db, publicId, "pdf");
    if (!found) throw new NotFound("No credential with that identifier.");

    // A revoked credential does not get a certificate. Serving one would put
    // a document in the world that says the opposite of the record.
    if (found.status === "revoked" || found.status === "suspended") {
      throw new NotFound("That credential is no longer valid.");
    }

    const url = verificationUrl(deps, publicId);
    const pdf = renderCertificatePdf({
      recipientName: found.recipientName,
      programmeName: found.programmeName,
      level: found.level,
      issuedAt: found.issuedAt,
      expiresAt: found.expiresAt,
      credentialId: publicId,
      verificationUrl: url,
      qr: encodeQr(url),
      assessed: true,
      // The certificate is public (anyone holding the id can download it),
      // so it carries no examination result, for the same reason the
      // verification lookup does not.
      score: null,
    });

    sendBinary(ctx.res, 200, pdf, {
      contentType: "application/pdf",
      filename: `harmony-verify-${publicId}.pdf`,
    });
  });

  /** A learner's own credentials, for their dashboard. */
  router.get("/v1/me/credentials", async (ctx) => {
    const p = requirePrincipal(ctx.principal as never);
    const rows = await credentialsForUser(deps.db, p.userId);
    sendData(ctx.res, 200, {
      credentials: rows.map((c) => ({
        ...c,
        verificationUrl: verificationUrl(deps, c.publicId),
        certificateUrl: `${verificationUrl(deps, c.publicId)}/certificate.pdf`,
      })),
    });
  });
}
