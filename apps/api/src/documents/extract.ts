/**
 * Reading a customer's outputs out of a document.
 *
 * The reason this exists is adoption rather than technology. A clinical team's
 * AI outputs live in a discharge summary, a report, a Word file a registrar
 * exported — not in a textarea. Asking someone to copy and paste each one
 * into a form is asking them to do an hour of clerical work before they can
 * evaluate anything, and that is where an evaluation never happens.
 *
 * Two formats, deliberately different in how they are read:
 *
 *   DOCX is a ZIP holding `word/document.xml`, and Node can open both without
 *   a dependency. This matters more than it sounds: it means Word upload works
 *   on any deployment, including one with no system packages installed.
 *
 *   PDF needs a real parser, and `pdftotext` from poppler is the one already
 *   present rather than a new npm dependency — the same choice Adam made with
 *   ffmpeg. A deployment without poppler therefore cannot read PDFs, and this
 *   module SAYS so rather than returning empty text that looks like an empty
 *   document.
 *
 * Everything here treats the file as hostile. It is an upload from the
 * internet: the archive may be a bomb, the XML may be enormous, the filename
 * may be an attack. Nothing derived from the upload reaches a shell, the
 * inflate is bounded, and the extractor is given our own temporary filename
 * rather than the customer's.
 */

import { execFile } from "node:child_process";
import { inflateRawSync } from "node:zlib";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Beyond this, a document is not an evaluation input; it is a corpus. */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

/**
 * The inflate ceiling. A 10 MB archive that expands to gigabytes is the
 * classic ZIP bomb, and `inflateRawSync` will happily allocate all of it
 * unless told not to.
 */
const MAX_INFLATED_BYTES = 40 * 1024 * 1024;

/** Enough prose for an evaluation; past this the reader is the wrong tool. */
export const MAX_EXTRACTED_CHARS = 200_000;

export type DocumentKind = "docx" | "pdf" | "text";

export type Extraction =
  | {
      readonly ok: true;
      readonly kind: DocumentKind;
      /** The whole document, paragraphs separated by blank lines. */
      readonly text: string;
      /** Non-empty paragraphs, in order. One candidate output each. */
      readonly paragraphs: readonly string[];
      readonly truncated: boolean;
    }
  | {
      readonly ok: false;
      /** Said plainly, because the customer can often act on it. */
      readonly reason: string;
      /** True when the fault is ours (a missing tool), not the file's. */
      readonly operational: boolean;
    };

/* ------------------------------------------------------------------ zip -- */

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

/**
 * Finds one file in a ZIP, through the central directory.
 *
 * Scanning the raw bytes for the name is tempting and wrong: the name can
 * occur inside compressed data, and a crafted archive can use that to point
 * the reader at bytes of its choosing. The central directory is the
 * authoritative index, so that is what is read.
 */
function readZipEntry(buf: Buffer, wanted: string): Buffer | null {
  // The end-of-central-directory record lives in the last 64 KiB.
  let eocd = -1;
  const from = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= from; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;

  const entries = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);

  for (let n = 0; n < entries; n += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) return null;
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("latin1");

    if (name === wanted) {
      if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOC_SIG) return null;
      // The local header repeats the lengths and is the one that locates the
      // data; the central directory's copy is only used to find it.
      const locNameLen = buf.readUInt16LE(localOffset + 26);
      const locExtraLen = buf.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + locNameLen + locExtraLen;
      const end = compressedSize > 0 ? start + compressedSize : buf.length;
      if (start >= buf.length) return null;
      const raw = buf.subarray(start, Math.min(end, buf.length));
      if (method === 0) return raw;
      if (method !== 8) return null;
      return inflateRawSync(raw, { maxOutputLength: MAX_INFLATED_BYTES });
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

/* ----------------------------------------------------------------- docx -- */

function xmlToParagraphs(xml: string): string[] {
  return xml
    // A paragraph end is a line break; a <w:br/> is one too.
    .replace(/<w:br[^>]*\/?>/g, "\n")
    .replace(/<\/w:p>/g, "\n\n")
    // Tab characters are their own element and read as nothing otherwise.
    .replace(/<w:tab[^>]*\/?>/g, "\t")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    // &amp; last, so "&amp;lt;" does not become "<".
    .replace(/&amp;/g, "&")
    .split(/\n{2,}/)
    .map((p) => p.replace(/[ \t]+/g, " ").trim())
    .filter((p) => p.length > 0);
}

function extractDocx(bytes: Buffer): Extraction {
  let xml: Buffer | null;
  try {
    xml = readZipEntry(bytes, "word/document.xml");
  } catch {
    // Thrown by the inflate ceiling, among others.
    return {
      ok: false,
      operational: false,
      reason: "That .docx could not be unpacked. It may be corrupt, or larger than this reader allows.",
    };
  }
  if (!xml) {
    return {
      ok: false,
      operational: false,
      reason:
        "That file is not a Word document this reader understands. A .doc saved in the old binary " +
        "format is not a .docx — re-save it as .docx and try again.",
    };
  }
  return finish("docx", xmlToParagraphs(xml.toString("utf8")));
}

/* ------------------------------------------------------------------ pdf -- */

async function extractPdf(bytes: Buffer): Promise<Extraction> {
  let dir: string | null = null;
  try {
    dir = await mkdtemp(join(tmpdir(), "hv-doc-"));
    // OUR filename, never the customer's: the upload's name is not allowed to
    // influence a path, and `execFile` takes an argv so nothing reaches a shell.
    const path = join(dir, "input.pdf");
    await writeFile(path, bytes);

    const { stdout } = await run("pdftotext", ["-q", "-enc", "UTF-8", path, "-"], {
      timeout: 20_000,
      maxBuffer: MAX_EXTRACTED_CHARS * 4,
    });
    const paragraphs = stdout
      .replace(/\r/g, "")
      .split(/\n{2,}/)
      .map((p) => p.replace(/[ \t]+/g, " ").trim())
      .filter((p) => p.length > 0);

    if (paragraphs.length === 0) {
      return {
        ok: false,
        operational: false,
        reason:
          "No text could be read from that PDF. A scanned document is a picture of text, and this " +
          "reader does not perform OCR — export a text PDF, or paste the text directly.",
      };
    }
    return finish("pdf", paragraphs);
  } catch (err) {
    const code = (err as { code?: unknown })?.code;
    if (code === "ENOENT") {
      return {
        ok: false,
        operational: true,
        reason:
          "This server cannot read PDFs: the pdftotext tool is not installed on it. This is an " +
          "operational fault on our side. Word documents and pasted text are unaffected.",
      };
    }
    return {
      ok: false,
      operational: false,
      reason: "That PDF could not be read. It may be encrypted, corrupt, or password-protected.",
    };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ---------------------------------------------------------------- shared -- */

function finish(kind: DocumentKind, paragraphs: readonly string[]): Extraction {
  let total = 0;
  const kept: string[] = [];
  let truncated = false;
  for (const p of paragraphs) {
    if (total + p.length > MAX_EXTRACTED_CHARS) {
      truncated = true;
      break;
    }
    kept.push(p);
    total += p.length;
  }
  if (kept.length === 0) {
    return {
      ok: false,
      operational: false,
      reason: "That document contained no readable text.",
    };
  }
  return { ok: true, kind, text: kept.join("\n\n"), paragraphs: kept, truncated };
}

/** What the bytes actually are, which is not what the extension says. */
export function sniffDocument(bytes: Buffer, filename: string): DocumentKind | null {
  if (bytes.length >= 4 && bytes.readUInt32LE(0) === LOC_SIG) return "docx";
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  // Plain text has no signature, so the name is all there is — and it is only
  // trusted for the format with no parser behind it.
  if (/\.(txt|md|markdown)$/i.test(filename)) return "text";
  return null;
}

/**
 * Reads a submitted document.
 *
 * The format is decided by the BYTES, not the extension: a .docx that is
 * really a PDF is read as a PDF rather than failing, and a file renamed to
 * .pdf cannot steer the reader into the wrong parser.
 */
export async function extractDocument(bytes: Buffer, filename: string): Promise<Extraction> {
  if (bytes.length === 0) {
    return { ok: false, operational: false, reason: "That file was empty." };
  }
  if (bytes.length > MAX_DOCUMENT_BYTES) {
    return {
      ok: false,
      operational: false,
      reason: `That file is larger than ${Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))} MB.`,
    };
  }

  switch (sniffDocument(bytes, filename)) {
    case "docx":
      return extractDocx(bytes);
    case "pdf":
      return extractPdf(bytes);
    case "text":
      return finish(
        "text",
        bytes
          .toString("utf8")
          .split(/\n{2,}/)
          .map((p) => p.replace(/[ \t]+/g, " ").trim())
          .filter((p) => p.length > 0),
      );
    default:
      return {
        ok: false,
        operational: false,
        reason:
          "That file type is not supported. Send a Word document (.docx), a text PDF, or plain text.",
      };
  }
}

/**
 * Whether `pdftotext` is actually on this machine.
 *
 * Probed rather than assumed, for the same reason the media tools are: the
 * code existing says nothing about the deployment having the binary, and a
 * product that advertises PDF upload on a server that cannot read PDFs sends
 * the customer to a 503 after they have already chosen the file.
 *
 * Word files do not appear here because they need nothing: a .docx is a ZIP
 * and Node opens it unaided, so that path works on every deployment.
 */
export async function pdfToolAvailable(): Promise<boolean> {
  try {
    await run("pdftotext", ["-v"], { timeout: 5_000, maxBuffer: 1024 * 64 });
    return true;
  } catch {
    return false;
  }
}
