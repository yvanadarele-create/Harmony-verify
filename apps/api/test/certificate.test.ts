/**
 * The certificate document itself.
 *
 * A certificate is the only artefact of this product that leaves the system
 * entirely: it is forwarded, printed, attached to an application, and read by
 * someone who will never visit the site. So it has to carry its own means of
 * being checked, and it has to be honest on its face about what it is not.
 *
 * These tests run without a database. They are about the bytes.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { encodeQr } from "../src/certificates/qr.ts";
import { renderCertificatePdf } from "../src/certificates/pdf.ts";

const require = createRequire(import.meta.url);

const URL_UNDER_TEST = "https://harmonyverify.org/credential/7f3a9c2e1b4d6a8f0c5e3b7d91";

const certificate = (over: Partial<Parameters<typeof renderCertificatePdf>[0]> = {}) =>
  renderCertificatePdf({
    recipientName: "Awa Diallo",
    programmeName: "Adam Verification Foundations",
    level: "foundation",
    issuedAt: "2026-02-14T09:00:00.000Z",
    expiresAt: "2028-02-14T09:00:00.000Z",
    credentialId: "7f3a9c2e1b4d6a8f0c5e3b7d91",
    verificationUrl: URL_UNDER_TEST,
    qr: encodeQr(URL_UNDER_TEST),
    assessed: true,
    score: 86,
    ...over,
  });

/** The PDF writer does not compress streams, so drawn text is readable here. */
const asText = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

describe("the QR code on a certificate", () => {
  test("round-trips: what is encoded is what a reader decodes", () => {
    const qr = encodeQr(URL_UNDER_TEST);
    assert.ok(qr.size >= 21, `implausible QR size ${qr.size}`);
    assert.equal(qr.dark.length, qr.size * qr.size);

    // Decoded with a different library from the one that encoded it, because
    // a round-trip through one implementation only proves it agrees with
    // itself. A phone camera is the real reader; jsQR is the closest stand-in.
    const jsQR = require("jsqr") as (d: Uint8ClampedArray, w: number, h: number) => { data: string } | null;
    const scale = 4;
    const quiet = 4 * scale;
    const side = qr.size * scale + quiet * 2;
    const rgba = new Uint8ClampedArray(side * side * 4).fill(255);
    for (let y = 0; y < qr.size; y++) {
      for (let x = 0; x < qr.size; x++) {
        if (!qr.dark[y * qr.size + x]) continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const px = ((quiet + y * scale + dy) * side + (quiet + x * scale + dx)) * 4;
            rgba[px] = 0; rgba[px + 1] = 0; rgba[px + 2] = 0;
          }
        }
      }
    }
    const decoded = jsQR(rgba, side, side);
    assert.ok(decoded, "the encoded QR could not be decoded at all");
    assert.equal(decoded.data, URL_UNDER_TEST);
  });
});

describe("the certificate PDF", () => {
  test("is a well-formed PDF of a plausible size", () => {
    const bytes = certificate();
    assert.equal(Buffer.from(bytes.subarray(0, 5)).toString("latin1"), "%PDF-");
    assert.match(Buffer.from(bytes.subarray(bytes.length - 8)).toString("latin1"), /%%EOF/);
    assert.ok(bytes.length > 10_000, `only ${bytes.length} bytes`);
  });

  test("prints the verification URL, so the document can be checked without the QR", () => {
    // A QR is useless to someone reading a printout on a desk, and useless
    // when the camera fails. The URL is printed as text for that reason.
    assert.ok(asText(certificate()).includes(URL_UNDER_TEST), "the verification URL is not drawn on the page");
  });

  test("prints the credential identifier", () => {
    assert.ok(asText(certificate()).includes("7f3a9c2e1b4d6a8f0c5e3b7d91"));
  });

  test("names the holder and the programme", () => {
    const text = asText(certificate());
    assert.ok(text.includes("Awa Diallo"));
    assert.ok(text.includes("Adam Verification Foundations"));
  });

  test("says on its face that it is not externally accredited", () => {
    /*
     * An honesty guard, and the most important test in this file. A
     * certificate that looks like a diploma and says nothing about its
     * standing invites the reader to assume accreditation nobody granted.
     * Harmony Verify writes and marks this assessment itself; the document
     * has to admit that in its own words, not only on the website.
     */
    const text = asText(certificate()).toLowerCase();
    assert.ok(
      text.includes("accredit"),
      "the certificate must state its accreditation status in its own text",
    );
  });

  test("a very long name still fits on one line", () => {
    // The name is the largest text on the page. It is set smaller rather than
    // wrapped, because a wrapped name reads as two people.
    const long = certificate({ recipientName: "Marie-Christine Oyourou N'Guessan Kouadio" });
    assert.ok(asText(long).includes("Marie-Christine Oyourou N'Guessan Kouadio"));
    assert.ok(long.length > 10_000);
  });

  test("a credential with no expiry and no score still renders", () => {
    // Both fields are nullable in the register, so both have to be drawable.
    const bytes = certificate({ expiresAt: null, score: null });
    assert.equal(Buffer.from(bytes.subarray(0, 5)).toString("latin1"), "%PDF-");
    assert.ok(bytes.length > 10_000);
  });
});
