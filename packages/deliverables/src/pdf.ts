import type { VerificationReport } from "./report.js";
import { PAGE, PdfDocument, rgb, wrapText, type FontKey, type PdfPage, type Rgb } from "./pdf-core.js";

/**
 * The verification report as a PDF.
 *
 * The PDF format itself — pages, text, boxes, the object graph, the font
 * metrics — lives in ./pdf-core.ts, which was extracted from this file so the
 * evaluation report could be built on the same emitter rather than a second
 * copy of it. What is left here is this document's own layout.
 *
 * Still no third-party dependency: the reasoning has not changed. This file is
 * a customer's evidence, and the fewer packages between a clinician's
 * judgement and the file a governance committee opens, the fewer ways that
 * file can be wrong or that supply chain can be compromised.
 */

const MARGIN = { top: 64, bottom: 64, left: 56, right: 56 };
const CONTENT_WIDTH = PAGE.a4.width - MARGIN.left - MARGIN.right;

const GOLD: Rgb = { r: 0.831, g: 0.686, b: 0.216 };
const INK: Rgb = { r: 0.06, g: 0.09, b: 0.16 };
const MUTED: Rgb = { r: 0.35, g: 0.4, b: 0.5 };

export { rgb };

interface Line {
  text: string;
  font: FontKey;
  size: number;
  /** Space above this line. */
  lead: number;
  color: Rgb;
  /** Offset from the left margin, for a label/value column. */
  x?: number;
  /** Shares a baseline with the line before it. */
  sameLine?: boolean;
  rule?: boolean;
}

function layout(report: VerificationReport): Line[] {
  const lines: Line[] = [];

  lines.push({ text: report.title, font: "display", size: 22, lead: 0, color: INK });
  lines.push({ text: report.subtitle, font: "body", size: 11, lead: 20, color: MUTED });
  lines.push({
    text: `Reference ${report.reference}  ·  Issued ${report.issuedAt}  ·  Verdict: ${report.verdict}  ·  Score ${report.score}/100`,
    font: "body",
    size: 9,
    lead: 14,
    color: GOLD,
  });
  lines.push({ text: "", font: "body", size: 9, lead: 10, color: GOLD, rule: true });

  for (const block of report.blocks) {
    lines.push({ text: block.heading, font: "bold", size: 12, lead: 26, color: INK });

    for (const paragraph of block.body ?? []) {
      let first = true;
      for (const line of wrapText(paragraph, 10, CONTENT_WIDTH)) {
        lines.push({ text: line, font: "body", size: 10, lead: first ? 14 : 13.6, color: INK });
        first = false;
      }
    }

    for (const [label, value] of block.rows ?? []) {
      const labelWidth = CONTENT_WIDTH * 0.36;
      lines.push({ text: label, font: "body", size: 9.5, lead: 14, color: MUTED });
      wrapText(value, 10, CONTENT_WIDTH - labelWidth - 12, "bold").forEach((line, i) => {
        lines.push({
          text: line,
          font: "bold",
          size: 10,
          lead: i === 0 ? 0 : 13,
          color: INK,
          x: labelWidth,
          sameLine: i === 0,
        });
      });
    }

    for (const bullet of block.bullets ?? []) {
      wrapText(bullet, 10, CONTENT_WIDTH - 14).forEach((line, i) => {
        lines.push({
          text: i === 0 ? `·  ${line}` : `   ${line}`,
          font: "body",
          size: 10,
          lead: i === 0 ? 14 : 13.6,
          color: INK,
        });
      });
    }
  }

  return lines;
}

/** Renders the report as a PDF byte string. */
export function toPdf(report: VerificationReport): Uint8Array {
  const doc = new PdfDocument(PAGE.a4);
  const bottom = MARGIN.bottom + 22;

  let page: PdfPage = doc.addPage();
  let y = PAGE.a4.height - MARGIN.top;

  const footer = (p: PdfPage): void => {
    p.text(report.footer, MARGIN.left, MARGIN.bottom - 12, { font: "body", size: 8, color: MUTED });
  };

  for (const line of layout(report)) {
    if (line.sameLine !== true) y -= line.lead;

    if (y < bottom) {
      footer(page);
      page = doc.addPage();
      y = PAGE.a4.height - MARGIN.top - line.lead;
    }

    if (line.rule === true) {
      page.line(MARGIN.left, y + 4, PAGE.a4.width - MARGIN.right, y + 4, { stroke: GOLD, lineWidth: 0.6 });
      continue;
    }
    if (line.text === "") continue;

    page.text(line.text, MARGIN.left + (line.x ?? 0), y, {
      font: line.font,
      size: line.size,
      color: line.color,
    });
  }

  footer(page);
  return doc.bytes();
}
