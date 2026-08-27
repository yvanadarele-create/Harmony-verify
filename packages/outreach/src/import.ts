import type { Pipeline, Seniority } from "./types.js";

/**
 * Turning a spreadsheet into contacts.
 *
 * Real contact lists are messy in specific, repeatable ways: em dashes where an
 * email should be, two people crammed into one row, a departmental mailbox filed as
 * a person, the same address typed twice with different capitalisation. Every one of
 * those is a mistake that would otherwise be discovered by a clinician receiving two
 * copies of an email addressed to a colleague.
 *
 * So this module is strict and loud. It never invents an address, never guesses at a
 * name, and reports every row it refuses along with the reason.
 */

export interface RawRow {
  [column: string]: string | number | null | undefined;
}

/** What the importer produces: a contact that still has to be classified. */
export interface ImportedContact {
  pipeline: Pipeline;
  fullName: string;
  email?: string;
  title?: string;
  organisation?: string;
  country?: string;
  domain?: string;
  seniorityHint?: string;
  phone?: string;
  notes?: string;
  source: string;
  sourceUrl?: string;
  dedupeKey: string;
  /** Set when the row is usable but something about it needs a human eye. */
  warnings: string[];
}

export interface SkippedRow {
  index: number;
  reason: string;
  name?: string;
}

export interface ImportResult {
  contacts: ImportedContact[];
  skipped: SkippedRow[];
  stats: {
    rows: number;
    imported: number;
    withEmail: number;
    withoutEmail: number;
    duplicates: number;
    skipped: number;
    splitRows: number;
  };
}

export interface ImportOptions {
  pipeline: Pipeline;
  /** Required provenance, applied to every row that does not carry its own. */
  source: string;
  sourceUrl?: string;
  /** Keys already present in the database, so a re-import adds only what is new. */
  existingKeys?: Iterable<string>;
  /** Keep rows with no usable email; they are imported but can never be queued. */
  keepWithoutEmail?: boolean;
}

/* --- Cell hygiene ------------------------------------------------------- */

/** Placeholders that mean "empty" in a hand-maintained sheet. */
const EMPTY_MARKERS = new Set([
  "", "-", "--", "—", "–", "n/a", "na", "none", "null", "tbd", "tba", "?", "unknown",
]);

export function cell(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const text = String(value).replace(/\s+/g, " ").trim();
  if (EMPTY_MARKERS.has(text.toLowerCase())) return undefined;
  return text || undefined;
}

/**
 * Splits a cell that holds several values. Slashes and semicolons separate; commas
 * do not, because "Shaw, Alice" and "MD, PhD" are single values that happen to
 * contain one.
 */
export function splitMulti(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(/\s*[/;]\s*|\s+\|\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !EMPTY_MARKERS.has(part.toLowerCase()));
}

/**
 * Deliberately conservative. A bounced send costs sender reputation, which is the
 * one resource a young domain cannot buy back, so anything unusual is refused rather
 * than attempted.
 */
export function isValidEmail(value: string): boolean {
  const email = value.trim();
  if (email.length < 6 || email.length > 254) return false;
  if (/\s/.test(email)) return false;
  if ((email.match(/@/g) ?? []).length !== 1) return false;
  const [local, domain] = email.split("@") as [string, string];
  if (!local || local.length > 64 || local.startsWith(".") || local.endsWith(".")) return false;
  if (!/^[A-Za-z0-9._%+'-]+$/.test(local)) return false;
  if (!/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(domain)) return false;
  if (domain.includes("..") || domain.startsWith("-") || domain.includes(".-")) return false;
  return true;
}

/** Shared mailboxes: real addresses, but nobody there is a person we can address. */
const ROLE_LOCALS = [
  "info", "admin", "office", "contact", "enquiries", "inquiries", "support", "hello",
  "mail", "mailbox", "secretary", "reception", "general", "help", "team", "press",
  "media", "webmaster", "noreply", "no-reply", "donotreply",
];

/** Words that are never part of a person's name, wherever they appear. */
const ROLE_FRAGMENTS = /mailbox|noreply|no-reply|donotreply|enquir|inquir|helpdesk/;

export function isRoleMailbox(email: string): boolean {
  const local = email.split("@")[0]?.toLowerCase() ?? "";
  if (ROLE_LOCALS.includes(local)) return true;
  // "ctomailbox" is a department; "Robin Foster" is not, so short words that could
  // sit inside a surname are matched only at a boundary.
  if (ROLE_FRAGMENTS.test(local)) return true;
  return /(^|[._-])(office|admin|info|contact|support|general)([._-]|$)/.test(local);
}

/**
 * One row per real person. Email is the identity when there is one; otherwise the
 * name and organisation together, which is weaker but stops the same professor being
 * imported three times from three sheets.
 */
export function dedupeKeyFor(input: { email?: string; fullName: string; organisation?: string }): string {
  if (input.email) return `email:${input.email.trim().toLowerCase()}`;
  const name = input.fullName.toLowerCase().replace(/[^a-z]+/g, "");
  const org = (input.organisation ?? "").toLowerCase().replace(/[^a-z]+/g, "").slice(0, 24);
  return `name:${name}@${org}`;
}

/* --- Column mapping ----------------------------------------------------- */

/**
 * Header aliases, because the sheet is maintained by hand and the column will be
 * called "Institution" this quarter and "Organisation" next.
 */
const COLUMN_ALIASES: Record<keyof typeof FIELDS, readonly string[]> = {
  fullName: ["full name", "name", "contact", "contact name", "person"],
  email: ["email", "e-mail", "email address", "emails"],
  title: ["title / role", "title", "role", "position", "job title"],
  organisation: ["institution", "organisation", "organization", "company", "employer", "affiliation"],
  country: ["country", "location", "region"],
  domain: ["domain / specialty", "specialty", "speciality", "domain", "field", "focus", "sector"],
  seniorityHint: ["level", "seniority", "rank", "grade"],
  phone: ["phone", "telephone", "tel", "mobile"],
  notes: ["notes", "note", "comment", "comments", "remarks"],
  source: ["source", "provenance", "found via", "sourced from"],
  sourceUrl: ["source url", "url", "link", "profile", "website"],
};

const FIELDS = {
  fullName: "", email: "", title: "", organisation: "", country: "", domain: "",
  seniorityHint: "", phone: "", notes: "", source: "", sourceUrl: "",
} as const;

type Field = keyof typeof FIELDS;

/** Maps this sheet's actual headers onto the fields the importer understands. */
export function mapColumns(headers: readonly string[]): Partial<Record<Field, string>> {
  const mapping: Partial<Record<Field, string>> = {};
  for (const header of headers) {
    const key = header.toLowerCase().replace(/\s+/g, " ").trim();
    for (const [field, aliases] of Object.entries(COLUMN_ALIASES) as Array<[Field, readonly string[]]>) {
      if (mapping[field]) continue;
      if (aliases.includes(key)) mapping[field] = header;
    }
  }
  return mapping;
}

/* --- Import ------------------------------------------------------------- */

/**
 * Normalises raw rows into contacts.
 *
 * A row holding two people and two addresses becomes two contacts, paired in order.
 * A row holding two people and one address becomes one contact for the addressed
 * person and a warning, because guessing which of them owns the mailbox is exactly
 * the kind of confident error that gets a domain blocked.
 */
export function importRows(rows: readonly RawRow[], options: ImportOptions): ImportResult {
  const headers = rows.length > 0 ? Object.keys(rows[0] as RawRow) : [];
  const columns = mapColumns(headers);
  const seen = new Set<string>(options.existingKeys ?? []);
  const contacts: ImportedContact[] = [];
  const skipped: SkippedRow[] = [];
  let duplicates = 0;
  let splitRows = 0;

  const read = (row: RawRow, field: Field): string | undefined => {
    const column = columns[field];
    return column ? cell(row[column]) : undefined;
  };

  rows.forEach((row, index) => {
    // A hand-maintained sheet is full of banner rows — "▶ FULL PROFESSOR" — that
    // group the list. They carry one cell and no other detail, whichever column
    // they happen to sit in, and they are not contacts. Calling them "no name"
    // would make the import report look like it had lost data.
    const filled = Object.values(row).filter((v) => cell(v) !== undefined);
    if (filled.length === 1) {
      skipped.push({ index, reason: `section heading: ${cell(filled[0])}` });
      return;
    }

    const rawName = read(row, "fullName");
    if (!rawName) {
      skipped.push({ index, reason: "no name" });
      return;
    }

    const names = splitMulti(rawName);
    const emails = splitMulti(read(row, "email")).filter((e) => {
      if (isValidEmail(e)) return true;
      return false;
    });
    const invalidEmails = splitMulti(read(row, "email")).filter((e) => !isValidEmail(e));

    const base = {
      pipeline: options.pipeline,
      title: read(row, "title"),
      organisation: read(row, "organisation"),
      country: read(row, "country"),
      domain: read(row, "domain"),
      seniorityHint: read(row, "seniorityHint"),
      phone: read(row, "phone"),
      notes: read(row, "notes"),
      source: read(row, "source") ?? options.source,
      sourceUrl: read(row, "sourceUrl") ?? options.sourceUrl,
    };

    // Pair names to addresses only when the counts line up. Anything else is
    // ambiguous, and ambiguity here means mailing the wrong person.
    const pairs: Array<{ name: string; email?: string; warnings: string[] }> = [];
    if (names.length > 1 && emails.length === names.length) {
      splitRows += 1;
      names.forEach((name, i) => pairs.push({ name, email: emails[i], warnings: [] }));
    } else if (names.length > 1 && emails.length === 1) {
      splitRows += 1;
      pairs.push({
        name: names[0] as string,
        email: emails[0],
        warnings: [`row listed ${names.length} names against one address; kept the first name only`],
      });
    } else if (names.length > 1) {
      splitRows += 1;
      names.forEach((name) => pairs.push({ name, warnings: ["row listed several names and no address"] }));
    } else {
      pairs.push({
        name: names[0] ?? rawName,
        email: emails[0],
        warnings: emails.length > 1 ? [`row held ${emails.length} addresses; kept the first`] : [],
      });
    }

    for (const pair of pairs) {
      const warnings = [...pair.warnings];
      if (invalidEmails.length > 0) warnings.push(`discarded unusable address: ${invalidEmails.join(", ")}`);
      if (pair.email && isRoleMailbox(pair.email)) warnings.push("shared mailbox, not a named person");

      if (!pair.email && !options.keepWithoutEmail) {
        skipped.push({ index, reason: "no usable email", name: pair.name });
        continue;
      }

      const contact: ImportedContact = {
        pipeline: base.pipeline,
        fullName: pair.name,
        organisation: base.organisation,
        dedupeKey: dedupeKeyFor({
          fullName: pair.name,
          ...(pair.email ? { email: pair.email } : {}),
          ...(base.organisation ? { organisation: base.organisation } : {}),
        }),
        source: base.source,
        warnings,
      };
      if (pair.email) contact.email = pair.email;
      if (base.title) contact.title = base.title;
      if (base.country) contact.country = base.country;
      if (base.domain) contact.domain = base.domain;
      if (base.seniorityHint) contact.seniorityHint = base.seniorityHint;
      if (base.phone) contact.phone = base.phone;
      if (base.notes) contact.notes = base.notes;
      if (base.sourceUrl) contact.sourceUrl = base.sourceUrl;

      if (seen.has(contact.dedupeKey)) {
        duplicates += 1;
        skipped.push({ index, reason: "duplicate of a contact already imported", name: pair.name });
        continue;
      }
      seen.add(contact.dedupeKey);
      contacts.push(contact);
    }
  });

  const withEmail = contacts.filter((c) => c.email).length;
  return {
    contacts,
    skipped,
    stats: {
      rows: rows.length,
      imported: contacts.length,
      withEmail,
      withoutEmail: contacts.length - withEmail,
      duplicates,
      skipped: skipped.length,
      splitRows,
    },
  };
}

/** Seniority words that a "Level" or "Title" column tends to hold. */
export const SENIORITY_HINTS: ReadonlyArray<readonly [RegExp, Seniority]> = [
  [/chief|ceo|cto|cmo|founder|president|director|vp |vice[- ]president|head of|executive/i, "executive"],
  [/full professor|^professor|chair of|emeritus/i, "professor"],
  [/senior faculty|associate professor|reader|consultant|attending/i, "senior-faculty"],
  [/assistant professor|lecturer|faculty|instructor/i, "faculty"],
  [/research|scientist|fellow|postdoc|phd candidate/i, "researcher"],
  [/^dr\b|\bmd\b|physician|clinician|surgeon|registrar|resident/i, "clinician"],
  [/office|mailbox|department|centre|center|institutional|administration/i, "institutional"],
];
