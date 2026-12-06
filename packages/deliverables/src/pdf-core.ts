/**
 * A PDF engine: pages, text, rectangles, lines, and the file around them.
 *
 * Hand-rolled rather than pulled from a library, for the reason the report
 * writer above it was: these documents are a customer's evidence, and the
 * fewer third-party packages sit between a clinician's judgement and the file
 * a governance committee opens, the fewer ways that file can be wrong or that
 * supply chain can be compromised. The subset needed — text in the standard
 * fonts, filled and stroked boxes, laid out on a fixed page — is a few hundred
 * lines of well-specified format.
 *
 * This file knows nothing about any report. It was extracted from the
 * verification report writer, which now draws through it, so that the
 * evaluation report could be built on the same proven emitter instead of a
 * second copy of it. Everything here is deterministic: the same calls produce
 * the same bytes, which is what makes a report reproducible.
 *
 * The standard 14 fonts mean no embedding: no licensing question, a small
 * file, and identical rendering in every reader. It also means the typefaces
 * are Helvetica, Times and Courier. A brand face would have to be embedded as
 * a subset, which is real work and a licence to check, and is deliberately not
 * done here.
 */

/* --- Geometry --------------------------------------------------------------- */

export interface PageSize {
  width: number;
  height: number;
}

/** Points, at 72 per inch. */
export const PAGE = {
  a4: { width: 595.28, height: 841.89 } as PageSize,
  letter: { width: 612, height: 792 } as PageSize,
};

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** #0A1325 and friends, so a palette can be written the way a designer wrote it. */
export function rgb(hex: string): Rgb {
  const h = hex.replace("#", "");
  const n = Number.parseInt(h.length === 3 ? h.replace(/./g, (c) => c + c) : h, 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

const fmt = (n: number): string => {
  // Three decimals is below the resolution of any viewer and keeps the byte
  // stream stable: "0.1" and "0.100000000001" are the same picture and
  // different files, and a reproducible report cannot have both.
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? "0" : String(r);
};

const col = (c: Rgb): string => `${fmt(c.r)} ${fmt(c.g)} ${fmt(c.b)}`;

/* --- Fonts ------------------------------------------------------------------ */

export type FontKey = "body" | "bold" | "display" | "displayBold" | "mono";

/** Widths at 1000 units per em for character codes 32–126. From the Adobe
 *  core font metrics; wrapping is wrong without them, and a report whose
 *  tables do not line up does not look like evidence. */
const WIDTHS: Record<FontKey, readonly number[]> = {
  body: [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
    556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
    611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
    667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
    222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
  ],
  bold: [
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
    556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
    611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
    667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
    278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
  ],
  display: [
    250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278, 500, 500, 500,
    500, 500, 500, 500, 500, 500, 500, 278, 278, 564, 564, 564, 444, 921, 722, 667, 667, 722, 611,
    556, 722, 722, 333, 389, 722, 611, 889, 722, 722, 556, 722, 667, 556, 611, 722, 722, 944, 722,
    722, 611, 333, 278, 333, 469, 500, 333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500,
    278, 778, 500, 500, 500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541,
  ],
  displayBold: [
    250, 333, 555, 500, 500, 1000, 833, 278, 333, 333, 500, 570, 250, 333, 250, 278, 500, 500, 500,
    500, 500, 500, 500, 500, 500, 500, 333, 333, 570, 570, 570, 500, 930, 722, 667, 722, 722, 667,
    611, 778, 778, 389, 500, 778, 667, 944, 722, 778, 611, 778, 722, 556, 667, 722, 722, 1000, 722,
    722, 667, 333, 278, 333, 581, 500, 333, 500, 556, 444, 556, 444, 333, 500, 556, 278, 333, 556,
    278, 833, 556, 500, 556, 556, 444, 389, 333, 556, 500, 722, 500, 500, 444, 394, 220, 394, 520,
  ],
  // Courier is monospaced; the table would be 95 copies of one number.
  mono: [],
};

const BASE_FONT: Record<FontKey, string> = {
  body: "Helvetica",
  bold: "Helvetica-Bold",
  display: "Times-Roman",
  displayBold: "Times-Bold",
  mono: "Courier",
};

const FONT_REF: Record<FontKey, string> = {
  body: "F1",
  bold: "F2",
  display: "F3",
  displayBold: "F4",
  mono: "F5",
};

export function textWidth(text: string, size: number, font: FontKey = "body"): number {
  if (font === "mono") return text.length * 0.6 * size;
  const table = WIDTHS[font];
  let total = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    total += code >= 32 && code <= 126 ? (table[code - 32] ?? 556) : 556;
  }
  return (total / 1000) * size;
}

/** Greedy wrap on spaces. A single word longer than the measure is broken,
 *  because silently running past the margin is worse than an ugly break. */
export function wrapText(text: string, size: number, width: number, font: FontKey = "body"): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const candidate = line === "" ? word : `${line} ${word}`;
      if (textWidth(candidate, size, font) <= width || line === "") {
        if (textWidth(candidate, size, font) > width && line === "") {
          // One unbreakable word wider than the measure.
          let piece = "";
          for (const ch of word) {
            if (textWidth(piece + ch, size, font) > width && piece !== "") {
              lines.push(piece);
              piece = ch;
            } else {
              piece += ch;
            }
          }
          line = piece;
          continue;
        }
        line = candidate;
      } else {
        lines.push(line);
        line = word;
      }
    }
    if (line !== "") lines.push(line);
  }
  return lines;
}

/** How tall `wrapText` will be, without drawing it. */
export const wrappedHeight = (
  text: string,
  size: number,
  width: number,
  leading: number,
  font: FontKey = "body",
): number => wrapText(text, size, width, font).length * leading;

/* --- Encoding --------------------------------------------------------------- */

/**
 * WinAnsi is the declared encoding, so anything outside it is transliterated
 * rather than emitted raw — an en dash written as a raw byte renders as a
 * random glyph, which reads as corruption in a document whose whole job is to
 * be trusted.
 */
const TRANSLITERATE: Record<string, string> = {
  "—": "\\227",
  "–": "\\226",
  "’": "'",
  "‘": "'",
  "“": '"',
  "”": '"',
  "…": "...",
  "·": "\\267",
  "−": "-",
  "×": "x",
  "≥": ">=",
  "≤": "<=",
  "→": "->",
  "£": "\\243",
  "€": "\\200",
  "°": "\\260",
  "✓": "\\326",
  "•": "\\267",
};

export function escapeText(text: string): string {
  let out = "";
  for (const char of text) {
    const mapped = TRANSLITERATE[char];
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    const code = char.charCodeAt(0);
    if (char === "\\") out += "\\\\";
    else if (char === "(") out += "\\(";
    else if (char === ")") out += "\\)";
    else if (code >= 32 && code <= 126) out += char;
    else if (code <= 255) out += "\\" + code.toString(8).padStart(3, "0");
    else out += "?";
  }
  return out;
}

/* --- Drawing ---------------------------------------------------------------- */

export interface TextOptions {
  font?: FontKey;
  size?: number;
  color?: Rgb;
  /** Where x refers to. Default "left". */
  align?: "left" | "center" | "right";
  /** Extra space between glyphs, for small-caps-style labels. */
  tracking?: number;
}

export interface BoxOptions {
  fill?: Rgb;
  stroke?: Rgb;
  lineWidth?: number;
}

const BLACK: Rgb = { r: 0, g: 0, b: 0 };

/**
 * One page's content stream.
 *
 * Coordinates are PDF's own: the origin is bottom-left and y grows upward.
 * Layout code above this works in the same space rather than being given a
 * flipped one, because two coordinate systems in one renderer is a bug
 * generator and the flip buys nothing once it is written down here.
 */
export class PdfPage {
  private ops = "";
  readonly size: PageSize;

  constructor(size: PageSize) {
    this.size = size;
  }

  text(content: string, x: number, y: number, o: TextOptions = {}): void {
    if (content === "") return;
    const font = o.font ?? "body";
    const size = o.size ?? 10;
    const color = o.color ?? BLACK;
    const tracking = o.tracking ?? 0;

    let left = x;
    if (o.align !== undefined && o.align !== "left") {
      const w = textWidth(content, size, font) + tracking * Math.max(0, content.length - 1);
      left = o.align === "center" ? x - w / 2 : x - w;
    }

    this.ops +=
      `BT /${FONT_REF[font]} ${fmt(size)} Tf ${col(color)} rg ` +
      (tracking === 0 ? "" : `${fmt(tracking)} Tc `) +
      `1 0 0 1 ${fmt(left)} ${fmt(y)} Tm (${escapeText(content)}) Tj ET\n` +
      (tracking === 0 ? "" : "BT 0 Tc ET\n");
  }

  rect(x: number, y: number, w: number, h: number, o: BoxOptions = {}): void {
    if (o.fill === undefined && o.stroke === undefined) return;
    let s = "";
    if (o.fill !== undefined) s += `${col(o.fill)} rg `;
    if (o.stroke !== undefined) s += `${col(o.stroke)} RG ${fmt(o.lineWidth ?? 0.5)} w `;
    s += `${fmt(x)} ${fmt(y)} ${fmt(w)} ${fmt(h)} re `;
    s += o.fill !== undefined && o.stroke !== undefined ? "B\n" : o.fill !== undefined ? "f\n" : "S\n";
    this.ops += s;
  }

  line(x1: number, y1: number, x2: number, y2: number, o: { stroke: Rgb; lineWidth?: number } = { stroke: BLACK }): void {
    this.ops +=
      `${col(o.stroke)} RG ${fmt(o.lineWidth ?? 0.5)} w ` +
      `${fmt(x1)} ${fmt(y1)} m ${fmt(x2)} ${fmt(y2)} l S\n`;
  }

  stream(): string {
    return this.ops;
  }
}

/* --- The file --------------------------------------------------------------- */

export class PdfDocument {
  private readonly pages: PdfPage[] = [];
  readonly size: PageSize;

  constructor(size: PageSize = PAGE.a4) {
    this.size = size;
  }

  addPage(): PdfPage {
    const page = new PdfPage(this.size);
    this.pages.push(page);
    return page;
  }

  get pageCount(): number {
    return this.pages.length;
  }

  /**
   * Every page, in order.
   *
   * Exposed for the one thing that cannot be done while laying out: a footer
   * reading "page 3 of 9" needs a total that is not known until the last page
   * exists. Content is appended to a page's stream, so stamping each page
   * after the body is complete works and needs no second rendering pass.
   */
  get allPages(): readonly PdfPage[] {
    return this.pages;
  }

  /** The finished file. Deterministic for a given sequence of drawing calls. */
  bytes(): Uint8Array {
    const objects: string[] = ["", ""]; // 1 catalog, 2 pages
    const add = (body: string): number => {
      objects.push(body);
      return objects.length;
    };

    const fontIds = (Object.keys(BASE_FONT) as FontKey[]).map((key) => ({
      ref: FONT_REF[key],
      id: add(
        `<< /Type /Font /Subtype /Type1 /BaseFont /${BASE_FONT[key]} /Encoding /WinAnsiEncoding >>`,
      ),
    }));
    const fontDict = `<< ${fontIds.map((f) => `/${f.ref} ${f.id} 0 R`).join(" ")} >>`;

    const pageIds: number[] = [];
    for (const page of this.pages) {
      const stream = page.stream();
      const contentId = add(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
      pageIds.push(
        add(
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(this.size.width)} ${fmt(this.size.height)}] ` +
            `/Resources << /Font ${fontDict} >> /Contents ${contentId} 0 R >>`,
        ),
      );
    }

    objects[0] = "<< /Type /Catalog /Pages 2 0 R >>";
    objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

    let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
    const offsets: number[] = [];
    for (let i = 0; i < objects.length; i += 1) {
      offsets.push(pdf.length);
      pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    }

    const xrefAt = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;

    // Latin-1: every character in the string is already one byte in the file.
    const bytes = new Uint8Array(pdf.length);
    for (let i = 0; i < pdf.length; i += 1) bytes[i] = pdf.charCodeAt(i) & 0xff;
    return bytes;
  }
}
