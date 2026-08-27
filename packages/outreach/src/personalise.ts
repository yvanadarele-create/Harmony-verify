import type { Contact } from "./types.js";

/**
 * Personalisation.
 *
 * The rule this module exists to enforce: a message with an unresolved token never
 * leaves the building. "Dear {{firstName}}" is the single most recognisable mark of
 * a bulk send, and one of them undoes the credibility of the other ninety-nine.
 *
 * So rendering is fail-closed. A missing token is an error, not an empty string.
 */

export type Tokens = Record<string, string>;

export class UnresolvedTokenError extends Error {
  readonly status = 422;
  constructor(readonly tokens: string[]) {
    super(`Message still contains unresolved tokens: ${tokens.join(", ")}`);
    this.name = "UnresolvedTokenError";
  }
}

/* --- Names -------------------------------------------------------------- */

const TITLE_NOISE = /\b(mr|mrs|ms|miss|dr|prof|professor|sir|dame)\b\.?/gi;

/** "Alice Shaw" → "Alice"; "Shaw, Alice" → "Alice"; "Dr. A. B. Shaw" → "Shaw". */
export function firstName(fullName: string): string {
  const cleaned = fullName.replace(TITLE_NOISE, " ").replace(/\s+/g, " ").trim();
  if (cleaned.includes(",")) {
    const given = cleaned.split(",")[1]?.trim();
    if (given) return given.split(" ")[0] as string;
  }
  const parts = cleaned.split(" ").filter(Boolean);
  const first = parts[0] ?? cleaned;
  // An initial is not a name to greet someone by; fall back to the surname.
  if (/^[A-Z]\.?$/.test(first) && parts.length > 1) return parts[parts.length - 1] as string;
  return first;
}

export function lastName(fullName: string): string {
  const cleaned = fullName.replace(TITLE_NOISE, " ").replace(/\s+/g, " ").trim();
  if (cleaned.includes(",")) return cleaned.split(",")[0]?.trim() ?? cleaned;
  const parts = cleaned.split(" ").filter(Boolean);
  return (parts[parts.length - 1] ?? cleaned).replace(/[.,]$/, "");
}

/**
 * How to open the email.
 *
 * Professor outranks Doctor when both are evidenced, and a contact with no
 * evidenced title is greeted by name rather than being awarded one. Calling a
 * research nurse "Professor" is worse than calling a professor "Dear Jane".
 */
export function salutation(contact: Pick<Contact, "fullName" | "title" | "seniority">): string {
  const surname = lastName(contact.fullName);
  const title = contact.title ?? "";
  if (contact.seniority === "professor" || /\bprof(essor)?\b/i.test(title)) return `Dear Professor ${surname}`;
  if (/\b(md|do|mbbs|phd|dr)\b/i.test(title) || contact.seniority === "clinician") return `Dear Dr ${surname}`;
  if (contact.seniority === "senior-faculty" || contact.seniority === "faculty") return `Dear Dr ${surname}`;

  // "R. Mensah" has no given name to use, and "Dear Mensah" reads as a mistake.
  // Falling back to the name as written is the one form that is never wrong.
  const given = firstName(contact.fullName);
  return given === surname ? `Dear ${contact.fullName}` : `Dear ${given}`;
}

/* --- Fields ------------------------------------------------------------- */

/**
 * How to name the recipient's field in a sentence.
 *
 * The platform's taxonomy has six specialties and files everything else under
 * "other" — which is fine for routing a case and unusable in an email, because
 * "AI-generated other output" is the sort of line that ends a conversation before
 * it starts. So a contact outside the six is described in their own words, taken
 * from the list, and only a contact with no stated field at all is skipped.
 */
export function specialtyPhrase(contact: Pick<Contact, "specialty" | "domain">): string | undefined {
  if (contact.specialty && contact.specialty !== "other") {
    return contact.specialty.replace("-", " ");
  }
  const stated = contact.domain?.split("/")[0]?.trim();
  if (!stated) return undefined;
  // Leave acronyms alone — "MRI" and "AI" are not sentence case.
  return /[A-Z]{2,}/.test(stated) ? stated : stated.toLowerCase();
}

/* --- Tokens ------------------------------------------------------------- */

export interface SenderIdentity {
  name: string;
  role: string;
  company: string;
  replyTo: string;
  bookingUrl: string;
  siteUrl: string;
  /** Where a recipient goes to never hear from us again. Never optional. */
  unsubscribeUrl: string;
  postalAddress: string;
}

/**
 * The facts a template may refer to. Everything here is either a fact from the
 * contact record or a constant about the sender — there is no room for a generated
 * flattery line, which is the other thing recipients recognise instantly.
 */
export function tokensFor(contact: Contact, sender: SenderIdentity): Tokens {
  const tokens: Tokens = {
    salutation: salutation(contact),
    firstName: firstName(contact.fullName),
    lastName: lastName(contact.fullName),
    fullName: contact.fullName,
    senderName: sender.name,
    senderRole: sender.role,
    company: sender.company,
    replyTo: sender.replyTo,
    bookingUrl: sender.bookingUrl,
    siteUrl: sender.siteUrl,
    unsubscribeUrl: sender.unsubscribeUrl,
    postalAddress: sender.postalAddress,
  };
  if (contact.organisation) tokens["organisation"] = contact.organisation;
  const specialty = specialtyPhrase(contact);
  if (specialty) tokens["specialty"] = specialty;
  if (contact.domain) tokens["domain"] = contact.domain;
  if (contact.country) tokens["country"] = contact.country;
  return tokens;
}

/* --- Rendering ---------------------------------------------------------- */

const TOKEN = /\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g;

/** Which tokens a template needs. Used to pick a template a contact can satisfy. */
export function tokensRequired(template: string): string[] {
  return [...new Set([...template.matchAll(TOKEN)].map((m) => m[1] as string))];
}

/**
 * Renders a template, or throws. There is no lenient mode: every caller that wants
 * to know whether a contact has enough data can ask `tokensRequired` first.
 */
export function render(template: string, tokens: Tokens): string {
  const missing: string[] = [];
  const out = template.replace(TOKEN, (_match, name: string) => {
    const value = tokens[name];
    if (value === undefined || value.trim() === "") {
      missing.push(name);
      return "";
    }
    return value;
  });
  if (missing.length > 0) throw new UnresolvedTokenError([...new Set(missing)]);
  return out;
}

/** True when this contact carries every fact the template refers to. */
export function canRender(template: string, tokens: Tokens): boolean {
  return tokensRequired(template).every((t) => (tokens[t] ?? "").trim() !== "");
}
