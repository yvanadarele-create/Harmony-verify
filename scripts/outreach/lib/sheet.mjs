import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

/**
 * Reading a contact list off disk, with no dependencies.
 *
 * Contact lists arrive as spreadsheets, because that is what the people who build
 * them use. Asking an operator to export to CSV before every import is a step that
 * will eventually be skipped, and the import that follows will be of a stale file.
 * So this reads .xlsx directly — an xlsx is a zip of XML, and both are in Node's
 * standard library.
 */

/* --- CSV ---------------------------------------------------------------- */

/** RFC 4180: quoted fields, doubled quotes, newlines inside quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; }
        else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char === ",") { row.push(field); field = ""; continue; }
    if (char === "\r") continue;
    if (char === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
    field += char;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

/* --- Zip ---------------------------------------------------------------- */

/** Minimal reader: enough of the zip format to pull named entries out of an xlsx. */
function readZipEntries(buffer) {
  const EOCD = 0x06054b50;
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i > buffer.length - 66_000; i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a zip file (no end-of-central-directory record).");

  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();

  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    entries.set(name, { method, compressedSize, localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readEntry(buffer, entry) {
  const { localOffset, method, compressedSize } = entry;
  if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("Corrupt zip entry header.");
  const nameLength = buffer.readUInt16LE(localOffset + 26);
  const extraLength = buffer.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + nameLength + extraLength;
  const data = buffer.subarray(start, start + compressedSize);
  if (method === 0) return data;
  if (method === 8) return inflateRawSync(data);
  throw new Error(`Unsupported zip compression method ${method}.`);
}

/* --- XML ---------------------------------------------------------------- */

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeXml(text) {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (match, code) => {
    if (code[0] === "#") {
      const value = code[1] === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(value) ? String.fromCodePoint(value) : match;
    }
    return ENTITIES[code] ?? match;
  });
}

/** All text inside an element, which is how a styled cell stores its string. */
function textOf(xml) {
  return [...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1])).join("");
}

function columnIndex(reference) {
  const letters = reference.replace(/\d+/g, "");
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/* --- XLSX --------------------------------------------------------------- */

/**
 * Reads the first worksheet — or a named one — into rows of strings.
 *
 * Formulas are read as their cached value, which is what a tracker sheet's totals
 * column actually contains. Dates come back as the underlying serial number, so a
 * date column should be treated as text by the caller rather than trusted as a date.
 */
export function readXlsx(path, sheetName) {
  const buffer = readFileSync(path);
  const entries = readZipEntries(buffer);
  const read = (name) => {
    const entry = entries.get(name);
    if (!entry) return null;
    return readEntry(buffer, entry).toString("utf8");
  };

  const sharedXml = read("xl/sharedStrings.xml");
  const shared = sharedXml
    ? [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]))
    : [];

  let target = "xl/worksheets/sheet1.xml";
  const workbook = read("xl/workbook.xml");
  if (workbook) {
    const sheets = [...workbook.matchAll(/<sheet[^>]*name="([^"]*)"[^>]*r:id="rId(\d+)"[^>]*\/>/g)]
      .map((m) => ({ name: decodeXml(m[1]), rid: Number(m[2]) }));
    const wanted = sheetName
      ? sheets.find((s) => s.name.toLowerCase() === sheetName.toLowerCase())
      : sheets[0];
    if (sheetName && !wanted) {
      throw new Error(`No sheet named "${sheetName}". Found: ${sheets.map((s) => s.name).join(", ")}`);
    }
    if (wanted) {
      const rels = read("xl/_rels/workbook.xml.rels") ?? "";
      const match = rels.match(new RegExp(`Id="rId${wanted.rid}"[^>]*Target="([^"]*)"`));
      if (match) target = `xl/${match[1].replace(/^\/?xl\//, "")}`;
    }
  }

  const sheet = read(target);
  if (!sheet) throw new Error(`Worksheet ${target} not found inside ${path}.`);

  const rows = [];
  for (const rowMatch of sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attributes = cellMatch[1];
      const body = cellMatch[2];
      const reference = attributes.match(/r="([A-Z]+\d+)"/)?.[1];
      const type = attributes.match(/t="([^"]+)"/)?.[1];
      let value = "";
      if (type === "s") {
        const index = Number(body.match(/<v>(\d+)<\/v>/)?.[1] ?? -1);
        value = shared[index] ?? "";
      } else if (type === "inlineStr") {
        value = textOf(body);
      } else {
        value = decodeXml(body.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? "");
      }
      const index = reference ? columnIndex(reference) : cells.length;
      cells[index] = value;
    }
    rows.push([...cells].map((cell) => cell ?? ""));
  }
  return rows.filter((row) => row.some((cell) => String(cell).trim() !== ""));
}

/* --- Front door --------------------------------------------------------- */

/** Reads .csv or .xlsx into objects keyed by the header row. */
export function readSheet(path, sheetName) {
  const rows = path.toLowerCase().endsWith(".csv")
    ? parseCsv(readFileSync(path, "utf8"))
    : readXlsx(path, sheetName);

  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => String(h).trim());
  return rows.slice(1).map((row) => {
    const record = {};
    headers.forEach((header, i) => {
      if (header) record[header] = row[i] ?? "";
    });
    return record;
  });
}
