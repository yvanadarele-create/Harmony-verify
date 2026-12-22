/**
 * The evaluation report as a PDF.
 *
 * Built on the PDF engine in `@harmony/deliverables` — pages, text, boxes,
 * font metrics, the object graph — which was extracted from the verification
 * report writer so this could use it rather than be a second copy of it. No
 * third-party PDF dependency, for the reason that writer gives: this document
 * is a customer's evidence, and the fewer packages between a clinician's
 * judgement and the file a governance committee opens, the fewer ways that
 * file can be wrong.
 *
 * Everything here is deterministic. Nothing calls a model, nothing reads the
 * clock: the same document produces the same bytes, which is what makes a
 * report reproducible and what lets the engine be tested at all.
 *
 * **On the typefaces.** The brand's faces are Cinzel, Newsreader, Inter and
 * IBM Plex Mono. Using them in a PDF means embedding subsets of each, which is
 * real work and a licence to check per face. This renders in the standard 14
 * fonts instead — Times for display, Helvetica for text, Courier for data —
 * which need no embedding, keep the file small and render identically in every
 * reader. The brand colours are exact. The faces are the closest available
 * match, and that is a deliberate trade rather than an oversight.
 */

import {
  PAGE,
  PdfDocument,
  rgb,
  textWidth,
  wrapText,
  type FontKey,
  type PdfPage,
  type Rgb,
} from "@harmony/deliverables";
import { EXECUTION_MODE_NOTE, normalizeExecutionMode, type ReportDocument } from "./build.ts";
import { STATUS_LEGEND, severityStatus, type StatusKey } from "./status.ts";

/* --- Identity --------------------------------------------------------------- */

const BRAND = {
  navyDeep: rgb("#0A1325"),
  navy: rgb("#263F66"),
  ivory: rgb("#F8F7F3"),
  gold: rgb("#D2B477"),
  white: rgb("#FFFFFF"),
  graphite: rgb("#172638"),
};

/** Derived neutrals. Cool rather than pure grey, biased toward the navy. */
const INK = BRAND.graphite;
const MUTED = rgb("#5A6B82");
const FAINT = rgb("#8A97A8");
const RULE = rgb("#D3DAE4");
const PANEL = rgb("#EEF1F6");

/**
 * Status colours, kept well away from the brand gold.
 *
 * Gold is the wordmark and the section rules; it never encodes an outcome. A
 * reader who learns on the cover that gold means "Harmony Verify" must not
 * then meet it in a findings table meaning "good".
 */
const STATUS_INK: Record<StatusKey, Rgb> = {
  green: rgb("#1C6B4A"),
  amber: rgb("#8A5A14"),
  red: rgb("#9A2A22"),
  grey: rgb("#5A6B82"),
  blue: rgb("#1E4E8C"),
};
const STATUS_FILL: Record<StatusKey, Rgb> = {
  green: rgb("#E4F0EA"),
  amber: rgb("#F8EFDF"),
  red: rgb("#F6E5E3"),
  grey: rgb("#EAEEF3"),
  blue: rgb("#E4EBF6"),
};

/* --- Page frame ------------------------------------------------------------- */

const SIZE = PAGE.a4;
const M = { top: 76, bottom: 70, left: 58, right: 58 };
const W = SIZE.width - M.left - M.right;

const TYPE = {
  coverTitle: 30,
  title: 19,
  section: 13.5,
  sub: 11,
  body: 9.6,
  small: 8.6,
  tiny: 7.4,
};
const LEAD = { body: 13.2, small: 11.6, tiny: 10 };

/**
 * A flowing cursor over a sequence of pages.
 *
 * The one piece of state worth having: `need(h)` breaks the page when the next
 * block will not fit, so no caller has to track vertical space. Section
 * headings reserve the height of their first lines along with themselves, so a
 * heading never lands alone at the foot of a page.
 */
class Flow {
  readonly doc: PdfDocument;
  page: PdfPage;
  y: number;
  private readonly header: string;

  constructor(header: string) {
    this.doc = new PdfDocument(SIZE);
    this.header = header;
    // No page yet. The caller draws the cover on the document first and then
    // calls begin(); creating one here left a blank sheet in front of the
    // cover, which is what the file opened on.
    this.page = null as unknown as PdfPage;
    this.y = 0;
  }

  /** Starts the first body page, after the cover has been drawn. */
  begin(): void {
    this.break();
  }

  /**
   * Stamps "page n of m" on every page, and the reference beside it.
   *
   * Done after the body is laid out because the total is not known until the
   * last page exists. Content appends to a page's stream, so this needs no
   * second rendering pass. A nine-page evidence document that will be printed
   * and passed around a committee has to be reassemblable if it is dropped.
   */
  stampFooters(reference: string): void {
    const pages = this.doc.allPages;
    pages.forEach((page, i) => {
      const y = M.bottom - 24;
      page.line(M.left, y + 14, SIZE.width - M.right, y + 14, { stroke: RULE, lineWidth: 0.4 });
      page.text(reference, M.left, y, { font: "mono", size: TYPE.tiny, color: FAINT });
      page.text(`Page ${i + 1} of ${pages.length}`, SIZE.width - M.right, y, {
        font: "body", size: TYPE.tiny, color: FAINT, align: "right",
      });
      page.text("Evaluation evidence — not a regulatory approval", SIZE.width / 2, y, {
        font: "body", size: TYPE.tiny, color: FAINT, align: "center",
      });
    });
  }

  /** Starts a fresh page, drawing the running header on it. */
  break(): void {
    this.page = this.doc.addPage();
    this.y = SIZE.height - M.top;
    this.runningHeader();
  }

  need(height: number): void {
    if (this.y - height < M.bottom + 26) this.break();
  }

  private runningHeader(): void {
    this.page.text("HARMONY VERIFY", M.left, SIZE.height - 46, {
      font: "bold", size: TYPE.tiny, color: BRAND.navy, tracking: 1.4,
    });
    this.page.text(this.header, SIZE.width - M.right, SIZE.height - 46, {
      font: "body", size: TYPE.tiny, color: FAINT, align: "right",
    });
    this.page.line(M.left, SIZE.height - 56, SIZE.width - M.right, SIZE.height - 56, {
      stroke: RULE, lineWidth: 0.5,
    });
  }

  gap(h: number): void {
    this.y -= h;
  }

  /** Wrapped body text, returning the height used. */
  paragraph(text: string, o: { font?: FontKey; size?: number; color?: Rgb; lead?: number; indent?: number } = {}): void {
    const size = o.size ?? TYPE.body;
    const lead = o.lead ?? LEAD.body;
    const indent = o.indent ?? 0;
    const lines = wrapText(text, size, W - indent, o.font ?? "body");
    for (const line of lines) {
      this.need(lead);
      this.y -= lead;
      this.page.text(line, M.left + indent, this.y, { font: o.font ?? "body", size, color: o.color ?? INK });
    }
  }

  bullets(items: readonly string[], o: { marker?: string; color?: Rgb } = {}): void {
    for (const item of items) {
      const marker = o.marker ?? "·";
      const lines = wrapText(item, TYPE.body, W - 16);
      lines.forEach((line, i) => {
        this.need(LEAD.body);
        this.y -= LEAD.body;
        if (i === 0) {
          this.page.text(marker, M.left + 3, this.y, { font: "bold", size: TYPE.body, color: BRAND.gold });
        }
        this.page.text(line, M.left + 16, this.y, { font: "body", size: TYPE.body, color: o.color ?? INK });
      });
    }
  }
}

/** `evidence_quality` is an identifier; a report shows "Evidence quality". */
function humanise(key: string): string {
  const text = key.replace(/[_-]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/* --- Components ------------------------------------------------------------- */

/** A numbered section heading with a gold rule under it. */
const SECTION_HEIGHT = 43;

function section(f: Flow, number: number, heading: string): void {
  // The heading itself, plus room for the first lines under it. Reserving
  // only the content height left section 07 alone at the foot of a page with
  // its panel overleaf: the heading consumed its own 43pt first, and what
  // followed then asked for a block that no longer fit.
  f.need(SECTION_HEIGHT + 110);
  f.y -= 30;
  f.page.text(String(number).padStart(2, "0"), M.left, f.y, {
    font: "bold", size: TYPE.small, color: BRAND.gold, tracking: 0.6,
  });
  f.page.text(heading.toUpperCase(), M.left + 26, f.y, {
    font: "bold", size: TYPE.section, color: BRAND.navyDeep, tracking: 0.9,
  });
  f.y -= 9;
  f.page.line(M.left, f.y, SIZE.width - M.right, f.y, { stroke: BRAND.gold, lineWidth: 1 });
  f.y -= 4;
}

/** A smaller heading inside a section, in the brand navy. */
function subsection(f: Flow, heading: string): void {
  f.need(28);
  f.y -= 18;
  f.page.text(heading.toUpperCase(), M.left, f.y, {
    font: "bold", size: TYPE.tiny, color: BRAND.navy, tracking: 1.2,
  });
  f.y -= 4;
}

/**
 * A status chip: filled box, coloured border, and the label as text.
 *
 * The text is the point. Printed in monochrome, or read by someone who cannot
 * separate the greens from the reds, the chip still says what it means.
 */
function chip(
  page: PdfPage,
  label: string,
  key: StatusKey,
  x: number,
  y: number,
  o: { size?: number } = {},
): number {
  const size = o.size ?? TYPE.tiny;
  const padding = size * 0.62;
  const w = textWidth(label, size, "bold") + padding * 2 + 1;
  const h = size * 1.7;
  page.rect(x, y - size * 0.42, w, h, { fill: STATUS_FILL[key], stroke: STATUS_INK[key], lineWidth: 0.7 });
  page.text(label, x + padding, y, { font: "bold", size, color: STATUS_INK[key] });
  return w;
}

interface Column {
  header: string;
  width: number;
  align?: "left" | "right";
  font?: FontKey;
}

/**
 * A table that paginates, repeating its header.
 *
 * Cells wrap, and a row's height is its tallest cell, so nothing is clipped —
 * a truncated value in an evidence document is a lie by omission.
 */
function table(f: Flow, columns: Column[], rows: (string | { text: string; status: StatusKey })[][]): void {
  const pad = 6;
  const headerHeight = 18;

  const drawHeader = (): void => {
    f.need(headerHeight + 16);
    f.y -= headerHeight;
    f.page.rect(M.left, f.y - 1, W, headerHeight, { fill: BRAND.navyDeep });
    let x = M.left;
    for (const c of columns) {
      f.page.text(c.header.toUpperCase(), c.align === "right" ? x + c.width - pad : x + pad, f.y + 4.5, {
        font: "bold", size: TYPE.tiny, color: BRAND.white, tracking: 0.7, align: c.align === "right" ? "right" : "left",
      });
      x += c.width;
    }
  };

  drawHeader();
  let striped = false;

  for (const row of rows) {
    // How tall is this row? The tallest wrapped cell in it.
    let height = LEAD.small + pad;
    row.forEach((cell, i) => {
      const c = columns[i];
      if (c === undefined) return;
      if (typeof cell === "string") {
        const n = wrapText(cell, TYPE.small, c.width - pad * 2, c.font ?? "body").length;
        height = Math.max(height, n * LEAD.small + pad);
      }
    });

    if (f.y - height < M.bottom + 26) {
      f.break();
      drawHeader();
      striped = false;
    }

    const top = f.y;
    f.y -= height;
    if (striped) f.page.rect(M.left, f.y, W, height, { fill: BRAND.ivory });
    striped = !striped;

    let x = M.left;
    row.forEach((cell, i) => {
      const c = columns[i];
      if (c === undefined) return;
      if (typeof cell === "string") {
        wrapText(cell, TYPE.small, c.width - pad * 2, c.font ?? "body").forEach((line, li) => {
          f.page.text(line, c.align === "right" ? x + c.width - pad : x + pad, top - pad - 2 - li * LEAD.small, {
            font: c.font ?? "body", size: TYPE.small, color: INK,
            align: c.align === "right" ? "right" : "left",
          });
        });
      } else {
        chip(f.page, cell.text, cell.status, x + pad, top - pad - 2);
      }
      x += c.width;
    });
    f.page.line(M.left, f.y, SIZE.width - M.right, f.y, { stroke: RULE, lineWidth: 0.4 });
  }
}

/**
 * A horizontal bar chart of the dimension scores.
 *
 * Drawn to scale from a single mapping, with the weight shown beside each bar
 * because a 60 carrying a quarter of the score is a different fact from a 60
 * carrying a twentieth. An unmeasured dimension gets a hatched track and the
 * words "not measured" rather than a zero-length bar, which would read as a
 * score of nought.
 */
function scoreChart(
  f: Flow,
  dimensions: { label: string; score: number | null; weight: number; measured: boolean; status: { key: StatusKey } }[],
): void {
  const labelW = 132;
  const weightW = 54;
  const trackX = M.left + labelW;
  const trackW = W - labelW - weightW - 8;
  const rowH = 17;

  f.need(dimensions.length * rowH + 34);

  // Scale ticks first, behind the bars.
  f.y -= 12;
  for (const at of [0, 25, 50, 75, 100]) {
    const x = trackX + (trackW * at) / 100;
    f.page.text(String(at), x, f.y, { font: "body", size: TYPE.tiny, color: FAINT, align: "center" });
  }
  const top = f.y - 4;
  const bottom = top - dimensions.length * rowH;
  for (const at of [25, 50, 75]) {
    const x = trackX + (trackW * at) / 100;
    f.page.line(x, top, x, bottom, { stroke: RULE, lineWidth: 0.4 });
  }

  for (const d of dimensions) {
    f.y -= rowH;
    const baseline = f.y + 4.5;
    f.page.text(d.label, M.left, baseline, { font: "body", size: TYPE.small, color: INK });

    f.page.rect(trackX, f.y + 2, trackW, 9, { fill: PANEL });
    if (d.measured && d.score !== null) {
      const w = Math.max(1.5, (trackW * d.score) / 100);
      f.page.rect(trackX, f.y + 2, w, 9, { fill: STATUS_INK[d.status.key] });
      f.page.text(String(d.score), trackX + trackW + 6, baseline, {
        font: "bold", size: TYPE.small, color: INK,
      });
    } else {
      f.page.text("not measured", trackX + 5, baseline, {
        font: "body", size: TYPE.tiny, color: MUTED,
      });
      f.page.text("—", trackX + trackW + 6, baseline, { font: "body", size: TYPE.small, color: MUTED });
    }
    f.page.text(`${Math.round(d.weight * 100)}%`, SIZE.width - M.right, baseline, {
      font: "mono", size: TYPE.tiny, color: MUTED, align: "right",
    });
  }

  f.y -= 14;
  f.page.text(
    "Bar length is the score out of 100. The right-hand column is the dimension's weight in the overall figure.",
    M.left, f.y, { font: "body", size: TYPE.tiny, color: FAINT },
  );
}

/**
 * Label and value, in two columns.
 *
 * A value with no spaces in it — a 64-character content hash, a digest, a
 * prompt fingerprint — cannot wrap at a space, so the wrapper broke it
 * mid-token and the hash came out as two ragged lines. Someone copying that
 * to verify a rubric can mis-transcribe it. Such a value now takes the full
 * width under its label, in mono, where a zero and a capital O are different
 * shapes.
 */
function facts(f: Flow, rows: [string, string][]): void {
  const labelW = W * 0.34;
  for (const [label, value] of rows) {
    const unbreakable = !/\s/.test(value);
    const fitsBeside = textWidth(value, TYPE.body, "bold") <= W - labelW;

    if (unbreakable && !fitsBeside) {
      f.need(LEAD.body * 2 + 4);
      f.y -= LEAD.body;
      f.page.text(label, M.left, f.y, { font: "body", size: TYPE.small, color: MUTED });
      // Mono at whatever size makes it one line, down to a floor: a hash
      // split across two lines is worse than a hash set small.
      let size = TYPE.small;
      while (size > 6 && textWidth(value, size, "mono") > W) size -= 0.2;
      f.y -= LEAD.small;
      f.page.text(value, M.left, f.y, { font: "mono", size, color: INK });
      f.y -= 2;
      continue;
    }

    const lines = wrapText(value, TYPE.body, W - labelW, "bold");
    f.need(Math.max(LEAD.body, lines.length * LEAD.body) + 2);
    f.y -= LEAD.body;
    f.page.text(label, M.left, f.y, { font: "body", size: TYPE.small, color: MUTED });
    lines.forEach((line, i) => {
      if (i > 0) f.y -= LEAD.body;
      f.page.text(line, M.left + labelW, f.y, { font: "bold", size: TYPE.body, color: INK });
    });
  }
}

/* --- The cover -------------------------------------------------------------- */

function cover(doc: PdfDocument, d: ReportDocument): void {
  const page = doc.addPage();

  // A deep navy band across the top two-fifths, with the wordmark and title
  // reversed out of it.
  const bandH = SIZE.height * 0.4;
  page.rect(0, SIZE.height - bandH, SIZE.width, bandH, { fill: BRAND.navyDeep });
  page.rect(0, SIZE.height - bandH, SIZE.width, 3, { fill: BRAND.gold });

  page.text("HARMONY VERIFY", M.left, SIZE.height - 86, {
    font: "displayBold", size: 15, color: BRAND.white, tracking: 4.2,
  });
  page.text("INDEPENDENT CLINICAL AI EVALUATION", M.left, SIZE.height - 104, {
    font: "bold", size: TYPE.tiny, color: BRAND.gold, tracking: 1.8,
  });

  let y = SIZE.height - bandH + 118;
  for (const line of wrapText("Evaluation Report", TYPE.coverTitle, W, "display")) {
    page.text(line, M.left, y, { font: "display", size: TYPE.coverTitle, color: BRAND.white });
    y -= 34;
  }
  for (const line of wrapText(d.evaluation.title, TYPE.sub, W - 40)) {
    page.text(line, M.left, y, { font: "body", size: TYPE.sub, color: rgb("#C3CEDE") });
    y -= 15;
  }

  // The reference, large enough to read out loud.
  page.text("REPORT REFERENCE", M.left, SIZE.height - bandH - 46, {
    font: "bold", size: TYPE.tiny, color: MUTED, tracking: 1.4,
  });
  page.text(d.reportId, M.left, SIZE.height - bandH - 68, {
    font: "mono", size: 16, color: BRAND.navyDeep,
  });

  // Status, stated on the cover with the rule that produced it.
  const statusY = SIZE.height - bandH - 104;
  page.text("OVERALL STATUS", M.left, statusY, {
    font: "bold", size: TYPE.tiny, color: MUTED, tracking: 1.4,
  });
  chip(page, d.status.label, d.status.key, M.left, statusY - 26, { size: 11.5 });
  let ry = statusY - 52;
  for (const line of wrapText(d.status.criterion, TYPE.small, W - 10)) {
    page.text(line, M.left, ry, { font: "body", size: TYPE.small, color: INK });
    ry -= LEAD.small;
  }

  // The facts a reader checks first.
  let fy = ry - 24;
  // Read-time normalisation: this cover is drawn from whatever the database
  // holds, including reports written before the field existed. An absent mode
  // must print as "unknown" with its warning, never as a blank row — a blank
  // row reads as "a model was consulted and we just did not say".
  const mode = normalizeExecutionMode(d.evaluator.executionMode);
  const rows: [string, string][] = [
    ["System evaluated", d.evaluation.systemUnderTest],
    ["Outputs evaluated", String(d.evaluation.outputsEvaluated)],
    ["Methodology", `${d.evaluator.rubricKey} v${d.evaluator.rubricVersion}`],
    ["Evaluated on", d.evaluation.completedAt.slice(0, 10)],
    ["Evaluator", `${d.evaluator.provider} / ${d.evaluator.model}`],
    ["Produced by", mode],
  ];
  for (const [label, value] of rows) {
    page.line(M.left, fy + 12, SIZE.width - M.right, fy + 12, { stroke: RULE, lineWidth: 0.4 });
    page.text(label, M.left, fy, { font: "body", size: TYPE.small, color: MUTED });
    page.text(value, SIZE.width - M.right, fy, { font: "bold", size: TYPE.small, color: INK, align: "right" });
    fy -= 20;
  }

  // A simulated report says so on the COVER, not in a field someone has to
  // look for. The provider name is already above; a name cannot be trusted
  // for this, because a simulated provider may carry a vendor's name.
  if (mode !== "real_provider") {
    fy -= 8;
    for (const line of wrapText(EXECUTION_MODE_NOTE[mode], TYPE.small, W, "bold")) {
      page.text(line, M.left, fy, { font: "bold", size: TYPE.small, color: INK });
      fy -= 12;
    }
    fy -= 8;
  }

  // The disclaimer, on the cover rather than buried at the back.
  const noteH = 74;
  page.rect(M.left, M.bottom + 6, W, noteH, { fill: BRAND.ivory, stroke: RULE, lineWidth: 0.6 });
  page.rect(M.left, M.bottom + 6, 2.5, noteH, { fill: BRAND.gold });
  let ny = M.bottom + noteH - 10;
  page.text("WHAT THIS DOCUMENT IS", M.left + 14, ny, {
    font: "bold", size: TYPE.tiny, color: BRAND.navyDeep, tracking: 1.2,
  });
  ny -= 13;
  const disclaimer =
    "An evidence record from a defined evaluation of the outputs listed inside, against a published " +
    "rubric. It is not a regulatory approval, a certification, or a finding that this system is safe " +
    "for clinical use. It says nothing about outputs it did not evaluate. What it cannot establish is " +
    "set out in the limitations section.";
  for (const line of wrapText(disclaimer, TYPE.tiny, W - 28)) {
    page.text(line, M.left + 14, ny, { font: "body", size: TYPE.tiny, color: INK });
    ny -= 9.6;
  }
}

/* --- The document ----------------------------------------------------------- */

/**
 * Renders a report document as a PDF.
 *
 * Takes the stored document rather than the evaluation, so a report can be
 * re-rendered from what was recorded at the time: the PDF is a view of the
 * document, never a second source of truth that might disagree with the JSON
 * the API serves.
 */
export function renderReportPdf(d: ReportDocument): Uint8Array {
  const f = new Flow(`${d.reportId}  ·  ${d.evaluation.systemUnderTest}`);

  // The cover is page 1; the body starts on page 2.
  cover(f.doc, d);
  f.begin();

  /* 2 ------------------------------------------------- executive summary */
  section(f, 2, "Executive summary");
  f.gap(4);
  f.paragraph(d.executiveSummary.headline, { font: "bold", size: TYPE.sub, lead: 15 });
  f.gap(6);
  for (const p of d.executiveSummary.paragraphs) {
    f.paragraph(p);
    f.gap(5);
  }
  f.gap(4);
  f.paragraph("KEY POINTS", { font: "bold", size: TYPE.tiny, color: BRAND.navy, lead: 12 });
  f.bullets(d.executiveSummary.keyPoints);

  /* 3 --------------------------------------------- scope and objectives */
  section(f, 3, "Evaluation scope and objectives");
  f.paragraph("OBJECTIVES", { font: "bold", size: TYPE.tiny, color: BRAND.navy, lead: 16 });
  f.bullets(d.scope.objectives);
  f.gap(6);
  f.paragraph("IN SCOPE", { font: "bold", size: TYPE.tiny, color: BRAND.navy, lead: 14 });
  f.bullets(d.scope.inScope);
  f.gap(6);
  f.paragraph("NOT IN SCOPE", { font: "bold", size: TYPE.tiny, color: BRAND.navy, lead: 14 });
  f.bullets(d.scope.outOfScope);

  /* 4 ------------------------------------- system and model information */
  section(f, 4, "AI system and model information");
  facts(f, [
    ["System under test", d.evaluation.systemUnderTest],
    ["Declared task", d.evaluation.title],
    ["Outputs evaluated", String(d.evaluation.outputsEvaluated)],
    ["Reference material supplied", String(d.evaluation.referencesSupplied)],
    ["Evaluator provider", d.evaluator.provider],
    ["Evaluator model", d.evaluator.model],
    ["Evaluator model version", d.evaluator.modelVersion ?? "not reported by the provider"],
  ]);
  f.gap(8);
  f.paragraph(
    "The evaluator is the model that performed this assessment. It is not the system under test, and " +
      "its own limitations are part of this report's limitations.",
    { size: TYPE.small, color: MUTED, lead: LEAD.small },
  );

  /* 5 -------------------------------------- date and methodology version */
  section(f, 5, "Evaluation date and methodology version");
  facts(f, [
    ["Submitted", d.evaluation.submittedAt],
    ["Completed", d.evaluation.completedAt],
    ["Rubric", `${d.evaluator.rubricKey} version ${d.evaluator.rubricVersion}`],
    ["Rubric content hash", d.reproducibility.rubricContentHash],
    ["Evaluation agent", d.evaluator.agentVersion],
    ["Prompt fingerprint", d.reproducibility.promptVersion],
    ["Report format", d.formatVersion],
  ]);

  /* 6 ------------------------------------------ rubric and criteria ----- */
  section(f, 6, "Evaluation rubric and criteria");
  f.paragraph(
    "Each dimension below is scored against the criteria stated here. The weights sum to 1, and the " +
      "overall figure is a weighted mean over the dimensions that could be measured, renormalised by " +
      "the weight actually covered.",
    { size: TYPE.small, color: MUTED, lead: LEAD.small },
  );
  f.gap(6);
  for (const c of d.criteria) {
    f.need(60);
    f.y -= 16;
    f.page.text(`${c.label}`, M.left, f.y, { font: "bold", size: TYPE.body, color: BRAND.navyDeep });
    f.page.text(`weight ${Math.round(c.weight * 100)}%`, SIZE.width - M.right, f.y, {
      font: "mono", size: TYPE.tiny, color: MUTED, align: "right",
    });
    f.gap(2);
    f.paragraph(c.definition, { size: TYPE.small, lead: LEAD.small, indent: 10 });
    f.paragraph(`How it is evaluated: ${c.howEvaluated}`, { size: TYPE.small, color: MUTED, lead: LEAD.small, indent: 10 });
    f.paragraph(`Evidence required for a finding: ${c.evidenceRequirement}`, {
      size: TYPE.small, color: MUTED, lead: LEAD.small, indent: 10,
    });
    for (const a of c.anchors) {
      f.paragraph(`${a.at} — ${a.means}`, { size: TYPE.tiny, color: MUTED, lead: LEAD.tiny, indent: 20 });
    }
  }

  /* 7 ------------------------------------------------- overall outcome -- */
  section(f, 7, "Overall evaluation outcome");
  f.need(96);
  f.y -= 16;
  const panelH = 62;
  f.page.rect(M.left, f.y - panelH + 14, W, panelH, { fill: PANEL });
  f.page.text(
    d.overall.score === null ? "—" : String(d.overall.score),
    M.left + 20, f.y - 24,
    { font: "display", size: 34, color: BRAND.navyDeep },
  );
  f.page.text(
    d.overall.score === null ? "no score" : "of 100",
    M.left + 20, f.y - 40,
    { font: "body", size: TYPE.tiny, color: MUTED },
  );
  chip(f.page, d.status.label, d.status.key, M.left + 104, f.y - 8);
  let oy = f.y - 26;
  for (const line of wrapText(d.status.criterion, TYPE.small, W - 130)) {
    f.page.text(line, M.left + 104, oy, { font: "body", size: TYPE.small, color: INK });
    oy -= LEAD.small;
  }
  f.y -= panelH + 4;

  if (d.overall.withheldReason !== null) {
    f.paragraph(`No overall score was produced: ${d.overall.withheldReason}`, { font: "bold" });
  }
  f.gap(4);
  f.paragraph(
    `Weighted coverage was ${Math.round(d.overall.weightCoverage * 100)}% of the rubric's total weight. ` +
      `A score is only as broad as the dimensions behind it, and the dimensions that could not be ` +
      `measured are listed in section 12 rather than counted as satisfactory.`,
    { size: TYPE.small, color: MUTED, lead: LEAD.small },
  );

  /* 8 --------------------------------------------------- dimensions ----- */
  section(f, 8, "Individual evaluation dimensions");
  scoreChart(f, d.dimensions);
  f.gap(14);
  table(
    f,
    [
      { header: "Dimension", width: W * 0.2 },
      { header: "Status", width: W * 0.19 },
      { header: "Score", width: W * 0.09, align: "right", font: "mono" },
      { header: "Weight", width: W * 0.09, align: "right", font: "mono" },
      { header: "How measured", width: W * 0.43 },
    ],
    d.dimensions.map((dim) => [
      dim.label,
      { text: dim.status.label, status: dim.status.key },
      dim.score === null ? "—" : String(dim.score),
      `${Math.round(dim.weight * 100)}%`,
      dim.method,
    ]),
  );
  f.gap(10);
  for (const dim of d.dimensions) {
    f.need(34);
    f.y -= 14;
    f.page.text(dim.label, M.left, f.y, { font: "bold", size: TYPE.small, color: BRAND.navyDeep });
    chip(f.page, dim.status.label, dim.status.key, M.left + textWidth(dim.label, TYPE.small, "bold") + 10, f.y);
    f.paragraph(dim.measured ? dim.rationale : (dim.notMeasuredReason ?? "Not measured."), {
      size: TYPE.small, lead: LEAD.small, indent: 10,
      color: dim.measured ? INK : MUTED,
    });
    if (dim.confidence !== null) {
      f.paragraph(`Evaluator confidence: ${dim.confidence.toFixed(2)}`, {
        size: TYPE.tiny, color: MUTED, lead: LEAD.tiny, indent: 10,
      });
    }
  }

  /* 9, 10, 11 ------------------------------- findings, evidence, severity */
  section(f, 9, "Detailed findings");
  subsection(f, "10 · Supporting evidence   ·   11 · Severity and significance");
  f.paragraph(
    "Sections 10 and 11 are set out inside each finding below rather than in tables of their own: " +
      "the evidence a finding rests on and what its severity means belong beside the finding, not " +
      "three pages away from it.",
    { size: TYPE.small, color: MUTED, lead: LEAD.small },
  );
  f.gap(2);
  if (d.findings.length === 0) {
    f.paragraph(
      "No findings were recorded. No defect met this rubric's evidence requirement on the outputs " +
        "supplied. That is not a finding that the system has no defects.",
    );
  } else {
    f.paragraph(
      `${d.findings.length} finding${d.findings.length === 1 ? "" : "s"}, most severe first. ` +
        `Each carries the evidence it rests on and where that evidence came from.`,
      { size: TYPE.small, color: MUTED, lead: LEAD.small },
    );
    for (const [i, finding] of d.findings.entries()) {
      const sev = severityStatus(finding.severity);
      f.need(76);
      f.y -= 20;
      f.page.text(`F${String(i + 1).padStart(2, "0")}`, M.left, f.y, {
        font: "mono", size: TYPE.small, color: BRAND.gold,
      });
      chip(f.page, sev.label, sev.key, M.left + 30, f.y);
      f.page.text(humanise(finding.dimension), SIZE.width - M.right, f.y, {
        font: "bold", size: TYPE.tiny, color: MUTED, align: "right", tracking: 0.6,
      });
      f.gap(2);
      f.paragraph(finding.summary, { font: "bold", size: TYPE.body, indent: 30 });
      f.paragraph(finding.detail, { size: TYPE.small, lead: LEAD.small, indent: 30 });

      // 11: what this severity means, beside the finding rather than in a key
      // the reader has to go back for.
      f.paragraph(`Significance — ${sev.label}: ${sev.criterion}`, {
        size: TYPE.tiny, color: MUTED, lead: LEAD.tiny, indent: 30,
      });

      // 10: the evidence.
      if (finding.quote !== null) {
        const quoteLines = wrapText(`"${finding.quote}"`, TYPE.small, W - 54, "display");
        f.need(quoteLines.length * LEAD.small + 10);
        f.y -= 6;
        const qTop = f.y;
        quoteLines.forEach((line, li) => {
          f.y -= LEAD.small;
          f.page.text(line, M.left + 42, f.y, { font: "display", size: TYPE.small, color: BRAND.navy });
          if (li === quoteLines.length - 1) {
            f.page.line(M.left + 34, qTop - 2, M.left + 34, f.y - 2, { stroke: BRAND.gold, lineWidth: 1.4 });
          }
        });
      }
      f.paragraph(
        `Evidence — ${finding.evidence.kind}` +
          (finding.evidence.locator === null ? "" : ` at ${finding.evidence.locator}`) +
          `: ${finding.evidence.note}`,
        { size: TYPE.tiny, color: MUTED, lead: LEAD.tiny, indent: 30 },
      );
      f.paragraph(
        `Origin — ${finding.origin.replace(/-/g, " ")}` +
          (finding.reviewerVerdict === "accept"
            ? ", confirmed by a reviewer."
            : finding.reviewerVerdict === "reject"
              ? ". A REVIEWER REJECTED THIS FINDING."
              : finding.reviewerVerdict === "correct"
                ? `. A reviewer corrected the severity to ${finding.correctedSeverity ?? "another level"}.`
                : finding.reviewerVerdict === "comment"
                  ? ". A reviewer commented without accepting or rejecting it."
                  : ", not yet verified by a reviewer."),
        { size: TYPE.tiny, color: MUTED, lead: LEAD.tiny, indent: 30 },
      );
    }
  }

  /* 12 ------------------------------------------- unmeasured dimensions - */
  section(f, 12, "Unmeasured dimensions");
  const unmeasured = d.dimensions.filter((dim) => !dim.measured);
  if (unmeasured.length === 0) {
    f.paragraph("Every dimension in the rubric was measurable from the material supplied.");
  } else {
    f.paragraph(
      "These dimensions were not evaluated. Nothing is known about them. They are not neutral results " +
        "and must not be read as satisfactory.",
      { font: "bold" },
    );
    f.gap(4);
    table(
      f,
      [
        { header: "Dimension", width: W * 0.22 },
        { header: "Weight", width: W * 0.1, align: "right", font: "mono" },
        { header: "Why it could not be measured", width: W * 0.68 },
      ],
      unmeasured.map((dim) => [
        dim.label,
        `${Math.round(dim.weight * 100)}%`,
        dim.notMeasuredReason ?? "The required inputs were not supplied.",
      ]),
    );
  }

  /* 13 --------------------------------------------- clinical review ----- */
  // Whether a clinician actually signed this off, kept apart from whether one
  // was required. The two were one section, so "not required" could be read
  // as "reviewed and fine".
  section(f, 13, "Clinical review");
  if (d.clinicalReview.status === "not-reviewed") {
    f.need(30);
    f.y -= 16;
    chip(f.page, "Not reviewed by a clinician", "amber", M.left, f.y);
    f.gap(8);
    f.paragraph(
      "No clinician has read this evaluation. Every finding in this report is automated and carries " +
        "no clinical sign-off, whatever the scores say.",
      { font: "bold" },
    );
  } else {
    f.need(30);
    f.y -= 16;
    const n = d.clinicalReview.reviewerCount;
    chip(f.page, `Reviewed by ${n} ${n === 1 ? "clinician" : "clinicians"}`, "green", M.left, f.y);
    f.gap(8);
    for (const [i, r] of d.clinicalReview.reviews.entries()) {
      f.paragraph(`Reviewer ${i + 1} — submitted ${r.submittedAt.slice(0, 10)}`, { font: "bold" });
      const creds = r.credentials.length
        ? r.credentials
            .map((c) => `${c.kind} — ${c.issuingBody}${c.country ? ` (${c.country})` : ""}` +
              (c.verifiedAt ? ", verified" : ", NOT VERIFIED"))
            .join("; ")
        : "none recorded";
      f.bullets([
        `Credentials at the time of review: ${creds}`,
        `Agreement with the automated result: ${r.agreement}`,
        ...(r.recommendedStatus ? [`Recommended status: ${r.recommendedStatus}`] : []),
        `Findings judged individually: ${r.findingsJudged}`,
      ]);
      f.gap(4);
      f.paragraph(r.comment);
      f.gap(8);
    }
  }

  /* 14 ------------------------------------------ review requirement ----- */
  section(f, 14, "Human-review requirements");
  if (d.humanReview.required) {
    f.need(30);
    f.y -= 16;
    chip(f.page, "Requires human review", "blue", M.left, f.y);
    f.gap(8);
    f.paragraph(
      "This evaluation must be reviewed by a qualified professional before its conclusions are relied " +
        "on. Until that review is recorded, the scores here are an automated assessment only.",
      { font: "bold" },
    );
    f.gap(4);
    f.bullets(d.humanReview.reasons);
  } else {
    f.paragraph(
      "No condition was met that requires escalation to a qualified reviewer under this rubric. That is " +
        "a statement about the escalation rules, not a substitute for professional judgement about " +
        "whether this system is fit for its purpose.",
    );
  }

  /* 14 ---------------------------------- limitations and uncertainties -- */
  section(f, 14, "Limitations and uncertainties");
  f.paragraph(
    "These are part of the report, not a footnote to it. What an evaluation cannot tell you bears on a " +
      "decision as much as what it can.",
    { size: TYPE.small, color: MUTED, lead: LEAD.small },
  );
  f.gap(4);
  f.bullets(d.limitations);
  if (d.modelAssessedCorrectness !== null) {
    f.gap(8);
    f.paragraph("THE EVALUATOR'S OWN CORRECTNESS JUDGMENTS", {
      font: "bold", size: TYPE.tiny, color: BRAND.navy, lead: 14,
    });
    f.paragraph(
      `On ${d.modelAssessedCorrectness.sampleSize} output(s) the evaluator judged ` +
        `${Math.round(d.modelAssessedCorrectness.correctRate * 100)}% correct. This is a model judgment, ` +
        `not a measurement, and it is reported apart from the scored dimensions for that reason.`,
      { size: TYPE.small, lead: LEAD.small },
    );
    if (d.modelAssessedCorrectness.agreementWithGroundTruth !== null) {
      const a = d.modelAssessedCorrectness.agreementWithGroundTruth;
      f.paragraph(
        `Where independent outcome labels were supplied (${a.sampleSize} output(s)), the evaluator agreed ` +
          `with them ${Math.round(a.rate * 100)}% of the time.`,
        { size: TYPE.small, lead: LEAD.small },
      );
    }
  }
  if (d.unverifiableClaims.length > 0) {
    f.gap(8);
    f.paragraph("CLAIMS THAT COULD NOT BE VERIFIED", { font: "bold", size: TYPE.tiny, color: BRAND.navy, lead: 14 });
    f.bullets(d.unverifiableClaims);
  }
  if (d.missingInformation.length > 0) {
    f.gap(8);
    f.paragraph("INFORMATION THE EVALUATOR EXPECTED AND DID NOT FIND", {
      font: "bold", size: TYPE.tiny, color: BRAND.navy, lead: 14,
    });
    f.bullets(d.missingInformation);
  }

  /* 15 ----------------------------------------- recommendations --------- */
  section(f, 15, "Recommended improvements");
  f.paragraph(
    "Each recommendation names what it is based on, so it can be checked rather than taken on trust. " +
      "Nothing is recommended that this evaluation did not observe.",
    { size: TYPE.small, color: MUTED, lead: LEAD.small },
  );
  const priorityStatus: Record<string, StatusKey> = {
    immediate: "red", high: "red", medium: "amber", informational: "blue",
  };
  for (const r of d.recommendations) {
    f.need(54);
    f.y -= 18;
    chip(f.page, r.priority.toUpperCase(), priorityStatus[r.priority] ?? "grey", M.left, f.y);
    f.gap(2);
    f.paragraph(r.action, { font: "bold", size: TYPE.body, indent: 10 });
    f.paragraph(r.rationale, { size: TYPE.small, lead: LEAD.small, indent: 10 });
    f.paragraph(`Based on: ${r.basis}`, { size: TYPE.tiny, color: MUTED, lead: LEAD.tiny, indent: 10 });
  }

  /* 16 ------------------------------------- technical metadata ---------- */
  section(f, 16, "Technical metadata and reproducibility");
  facts(f, [
    ["Report reference", d.reportId],
    ["Report format version", d.reproducibility.formatVersion],
    ["Evaluation agent", d.reproducibility.agentVersion],
    ["Prompt fingerprint", d.reproducibility.promptVersion],
    ["Rubric", `${d.reproducibility.rubricKey} v${d.reproducibility.rubricVersion}`],
    ["Rubric content hash", d.reproducibility.rubricContentHash],
    ["Evaluator", `${d.reproducibility.evaluatorProvider} / ${d.reproducibility.evaluatorModel}`],
    ["Evaluator model version", d.reproducibility.evaluatorModelVersion ?? "not reported"],
    ["Input digest", d.reproducibility.inputDigest],
    [
      "Evaluator token usage",
      d.usage.inputTokens === null && d.usage.outputTokens === null
        ? "not reported"
        : `${d.usage.inputTokens ?? 0} in / ${d.usage.outputTokens ?? 0} out`,
    ],
    ["Evaluation cost", d.usage.costCents === null ? "not priced" : `${d.usage.costCents.toFixed(2)} cents`],
  ]);
  f.gap(8);
  f.bullets(d.reproducibility.notes);

  /* The status legend, last, because it explains the marks used throughout. */
  section(f, 17, "Status definitions");
  f.paragraph(
    "Every status in this report carries its text label as well as its colour, so the meaning survives " +
      "a monochrome printer and a reader who cannot separate the colours. Champagne gold is Harmony " +
      "Verify's brand accent and never encodes an outcome.",
    { size: TYPE.small, color: MUTED, lead: LEAD.small },
  );
  f.gap(6);
  for (const entry of STATUS_LEGEND) {
    f.need(34);
    f.y -= 16;
    chip(f.page, entry.label, entry.key, M.left, f.y);
    f.paragraph(entry.meaning, { size: TYPE.small, lead: LEAD.small, indent: 10 });
  }

  f.stampFooters(d.reportId);
  return f.doc.bytes();
}
