/**
 * The certificate a learner receives.
 *
 * ONE REUSABLE TEMPLATE, filled from the credential record. Not a design per
 * learner: every field on it — the name, the programme, the level, the date,
 * the credential id, the verification URL — comes from the database row that
 * issuance created, so a certificate cannot say anything the record does not.
 *
 * Built on the same PDF primitives as the evaluation report, and deliberately
 * NOT on the report itself. They share a drawing layer and nothing else: a
 * certificate is a single landscape page with a different purpose, and
 * coupling it to report logic would mean a change to findings rendering could
 * alter somebody's credential.
 *
 * It carries no claim of external accreditation, because there is none. It
 * says what it is: an assessment set by Harmony Verify, passed on a date,
 * verifiable at a URL.
 */

import {
  PAGE,
  PdfDocument,
  rgb,
  textWidth,
  wrapText,
  type PdfPage,
} from "@harmony/deliverables";

const BRAND = {
  navyDeep: rgb("#0A1325"),
  navy: rgb("#263F66"),
  ivory: rgb("#F8F7F3"),
  gold: rgb("#D2B477"),
  white: rgb("#FFFFFF"),
  graphite: rgb("#172638"),
};
const INK = BRAND.graphite;
const MUTED = rgb("#5A6B82");

/** Landscape A4: a certificate is hung or filed, not read like a document. */
const SIZE = { width: PAGE.a4.height, height: PAGE.a4.width };
const M = { top: 54, bottom: 50, left: 58, right: 58 };

export interface CertificateFields {
  readonly recipientName: string;
  readonly programmeName: string;
  readonly level: string;
  readonly issuedAt: string;
  readonly expiresAt: string | null;
  readonly credentialId: string;
  readonly verificationUrl: string;
  /** The QR matrix, already encoded. Drawn as filled squares. */
  readonly qr: { readonly size: number; readonly dark: readonly boolean[] } | null;
  /**
   * Whether this credential required a passing assessment.
   *
   * Always true today, and present because the brief draws a line between a
   * completion certificate and a competence certification. A document that
   * cannot tell a reader which it is has not made the distinction.
   */
  readonly assessed: boolean;
  readonly score: number | null;
}

const centre = (page: PdfPage, text: string, y: number, o: Parameters<PdfPage["text"]>[3]): void => {
  page.text(text, SIZE.width / 2, y, { ...o, align: "center" });
};

/** The QR, drawn one filled square per dark module. */
function drawQr(page: PdfPage, qr: NonNullable<CertificateFields["qr"]>, x: number, y: number, side: number): void {
  const unit = side / qr.size;
  // A quiet zone is part of the symbol, not decoration: without it a scanner
  // cannot find the finder patterns against the page.
  page.rect(x - unit * 2, y - unit * 2, side + unit * 4, side + unit * 4, { fill: BRAND.white });
  for (let row = 0; row < qr.size; row += 1) {
    for (let col = 0; col < qr.size; col += 1) {
      if (!qr.dark[row * qr.size + col]) continue;
      // PDF's origin is bottom-left; the matrix's is top-left.
      page.rect(x + col * unit, y + side - (row + 1) * unit, unit, unit, { fill: BRAND.navyDeep });
    }
  }
}

export function renderCertificatePdf(f: CertificateFields): Uint8Array {
  const doc = new PdfDocument(SIZE);
  const page = doc.addPage();

  /* --- frame ----------------------------------------------------------- */
  page.rect(0, 0, SIZE.width, SIZE.height, { fill: BRAND.ivory });
  page.rect(M.left - 18, M.bottom - 14, SIZE.width - (M.left + M.right) + 36, SIZE.height - (M.top + M.bottom) + 28, {
    stroke: BRAND.gold, lineWidth: 1.1,
  });
  // A navy bar at the head, so the page reads as Harmony Verify before a word
  // of it is read.
  page.rect(0, SIZE.height - 16, SIZE.width, 16, { fill: BRAND.navyDeep });

  let y = SIZE.height - M.top - 10;

  centre(page, "HARMONY VERIFY", y, { font: "displayBold", size: 13, color: BRAND.navy, tracking: 3.4 });
  y -= 30;
  centre(page, f.assessed ? "CERTIFICATE OF COMPETENCE" : "CERTIFICATE OF COMPLETION", y,
    { font: "body", size: 9.5, color: MUTED, tracking: 2.6 });

  y -= 44;
  centre(page, "This is to certify that", y, { font: "body", size: 11, color: MUTED });

  /* --- the name, the largest thing on the page ------------------------- */
  y -= 42;
  // Long names are stepped down rather than wrapped: a certificate with a
  // name on two lines reads as a mistake.
  const nameSize = [34, 30, 26, 22].find(
    (s) => textWidth(f.recipientName, s, "displayBold") < SIZE.width - M.left - M.right - 40) ?? 20;
  centre(page, f.recipientName, y, { font: "displayBold", size: nameSize, color: BRAND.navyDeep });
  const nameWidth = textWidth(f.recipientName, nameSize, "displayBold");
  page.line(SIZE.width / 2 - nameWidth / 2 - 16, y - 12, SIZE.width / 2 + nameWidth / 2 + 16, y - 12,
    { stroke: BRAND.gold, lineWidth: 0.9 });

  y -= 44;
  centre(page, f.assessed
    ? "has passed the assessment for"
    : "has completed", y, { font: "body", size: 11, color: MUTED });

  y -= 28;
  for (const line of wrapText(f.programmeName, 18, SIZE.width - M.left - M.right - 120, "displayBold")) {
    centre(page, line, y, { font: "displayBold", size: 18, color: INK });
    y -= 24;
  }

  y -= 2;
  centre(page, f.level.toUpperCase(), y, { font: "bold", size: 9, color: BRAND.navy, tracking: 2 });

  /* --- signature ------------------------------------------------------- */
  // A ruled line and a printed name, not an image of a handwritten one. A
  // drawn signature on a document issued automatically to every learner
  // would be a decoration pretending to be an act; the authority here is the
  // verification URL below, which is checkable, rather than a picture, which
  // is not.
  const sigY = M.bottom + 150;
  const sigW = 190;
  page.line(SIZE.width / 2 - sigW / 2, sigY, SIZE.width / 2 + sigW / 2, sigY,
    { stroke: rgb("#B9B3A6"), lineWidth: 0.7 });
  centre(page, "Affriee Darele Yvana", sigY - 14, { font: "bold", size: 9.5, color: INK });
  centre(page, "Founder, Harmony Verify", sigY - 26, { font: "body", size: 8, color: MUTED });

  /* --- the footer: what makes it checkable ----------------------------- */
  const footY = M.bottom + 52;
  page.line(M.left, footY + 34, SIZE.width - M.right, footY + 34, { stroke: rgb("#D8D4CA"), lineWidth: 0.6 });

  const field = (label: string, value: string, x: number): void => {
    page.text(label.toUpperCase(), x, footY + 18, { font: "bold", size: 6.6, color: MUTED, tracking: 1.1 });
    page.text(value, x, footY + 4, { font: "body", size: 9, color: INK });
  };

  field("Issued", f.issuedAt.slice(0, 10), M.left);
  field(f.expiresAt ? "Valid until" : "Validity", f.expiresAt ? f.expiresAt.slice(0, 10) : "Does not expire", M.left + 118);
  field("Credential ID", f.credentialId, M.left + 250);
  if (f.score !== null) field("Result", `${f.score}%`, M.left + 250 + 190);

  // The verification URL in plain text as well as in the QR. A printed page
  // with only a QR is unusable to anyone reading a copy on screen.
  page.text("Verify this credential at", M.left, M.bottom + 14,
    { font: "bold", size: 6.6, color: MUTED, tracking: 1.1 });
  page.text(f.verificationUrl, M.left, M.bottom + 1, { font: "mono", size: 8, color: BRAND.navy });

  if (f.qr) {
    const side = 72;
    drawQr(page, f.qr, SIZE.width - M.right - side, M.bottom + 2, side);
  }

  /* --- what this does and does not claim ------------------------------- */
  // Stated on the certificate, not only in a policy nobody opens. Harmony
  // Verify is not an accrediting body and does not imply that any external
  // institution recognises this.
  const disclaimer =
    "Issued by Harmony Verify on the basis of its own assessment. It is not an academic " +
    "qualification and carries no accreditation by any external body.";
  let dy = M.bottom + 34;
  for (const line of wrapText(disclaimer, 6.8, SIZE.width - M.left - M.right - 120)) {
    page.text(line, M.left, dy, { font: "body", size: 6.8, color: rgb("#8A97A8") });
    dy -= 8.4;
  }

  return doc.bytes();
}
