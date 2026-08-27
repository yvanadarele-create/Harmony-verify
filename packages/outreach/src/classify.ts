import type { Specialty } from "@harmony/shared";
import { detectSpecialty } from "@harmony/verification-engine";
import { isRoleMailbox, SENIORITY_HINTS, type ImportedContact } from "./import.js";
import type { Pipeline, Seniority, Tier } from "./types.js";

/**
 * Qualification: which contacts are worth a message, and how much hand-work each
 * one deserves.
 *
 * Deterministic and rule-based, in the same spirit as the clinical classifier: the
 * decision to write to a named clinician should be explainable in one sentence, and
 * it should not change because a model was warmer today than yesterday.
 *
 * The bar is deliberately high. The target is 100 contacted out of 2,000 imported —
 * this is the module that decides which 100, and the cost of being wrong is a
 * senior clinician deciding the company is a spam operation.
 */

export interface Classification {
  seniority: Seniority;
  specialty?: Specialty;
  tier: Tier;
  qualified: boolean;
  /** Set when `qualified` is false. Stored, so a later pass can revisit the call. */
  disqualifiedReason?: string;
  /** Every input that moved the decision, in words, for the audit trail and the UI. */
  reasons: string[];
  /** 0–100. Only used for ordering within a tier. */
  score: number;
}

/* --- Seniority ---------------------------------------------------------- */

export function detectSeniority(input: { title?: string; seniorityHint?: string; email?: string }): Seniority {
  const text = [input.seniorityHint, input.title].filter(Boolean).join(" ");
  if (input.email && isRoleMailbox(input.email) && !text) return "institutional";
  for (const [pattern, seniority] of SENIORITY_HINTS) {
    if (pattern.test(text)) return seniority;
  }
  if (input.email && isRoleMailbox(input.email)) return "institutional";
  return "unknown";
}

const SENIORITY_POINTS: Record<Seniority, number> = {
  executive: 30,
  professor: 30,
  "senior-faculty": 26,
  faculty: 18,
  clinician: 16,
  researcher: 12,
  institutional: 0,
  unknown: 6,
};

/* --- Specialty ---------------------------------------------------------- */

/**
 * Maps the contact's stated field onto the platform's taxonomy, so a reviewer
 * recruited here can be routed by the same specialty a submission carries.
 *
 * The clinical detector is tuned for case text, not job titles, so a short domain
 * string that it cannot place falls back to a title read before giving up.
 */
export function mapSpecialty(input: { domain?: string; title?: string }): Specialty | undefined {
  const domain = input.domain?.trim();
  if (domain) {
    const guess = detectSpecialty(domain);
    if (guess.specialty !== "other") return guess.specialty;
  }
  const title = input.title?.trim();
  if (title) {
    const guess = detectSpecialty(title);
    if (guess.specialty !== "other") return guess.specialty;
  }
  return domain || title ? "other" : undefined;
}

/* --- Pipeline B: is this a company we would pilot with? ----------------- */

/** What Pipeline B is looking for: someone shipping clinical AI to real patients. */
const CLINICAL_AI_TERMS = [
  "clinical ai", "medical ai", "health ai", "ai scribe", "clinical decision",
  "diagnostic", "triage", "digital health", "healthtech", "health tech", "ehr", "emr",
  "telehealth", "medtech", "radiology ai", "patient", "clinical", "medical device",
];

const BUYER_TITLES =
  /chief|ceo|cto|cmo|chief medical|founder|co-founder|head of (product|clinical|ai|ml|quality|regulatory)|vp |vice[- ]president|director of (product|clinical|ai|regulatory|quality)|regulatory|quality lead/i;

/* --- Qualification ------------------------------------------------------ */

export function classify(contact: ImportedContact, pipeline: Pipeline = contact.pipeline): Classification {
  return pipeline === "expert" ? classifyExpert(contact) : classifyCustomer(contact);
}

function classifyExpert(contact: ImportedContact): Classification {
  const reasons: string[] = [];
  const seniority = detectSeniority(contact);
  const specialty = mapSpecialty(contact);
  let score = SENIORITY_POINTS[seniority];
  reasons.push(`seniority read as ${seniority}`);

  if (!contact.email) {
    return {
      seniority, tier: "c", qualified: false, score: 0,
      disqualifiedReason: "no email address — nothing to send to",
      reasons: [...reasons, "no email address"],
      ...(specialty ? { specialty } : {}),
    };
  }

  if (isRoleMailbox(contact.email) || seniority === "institutional") {
    return {
      seniority: "institutional", tier: "c", qualified: false, score: 0,
      // Not a rejection of the address — a shared mailbox is simply the wrong
      // target for a message that opens "Dear Dr —". Someone should write to it
      // by hand, asking for the right person.
      disqualifiedReason: "shared mailbox — needs a named contact before outreach",
      reasons: [...reasons, "a department or an office, not a named person"],
      ...(specialty ? { specialty } : {}),
    };
  }

  if (specialty && specialty !== "other") {
    score += 25;
    reasons.push(`specialty maps to ${specialty}, which the platform routes on`);
  } else if (specialty === "other") {
    score += 8;
    reasons.push("field stated but outside the core specialties");
  }

  // An institutional address is weak evidence of an active clinical post, and a
  // strong signal that the person is who the sheet says they are.
  const institutional = /\.(edu|ac\.[a-z]{2}|edu\.[a-z]{2})$/i.test(contact.email.split("@")[1] ?? "")
    || /hospital|health|clinic|nhs|hopital|krankenhaus/i.test(contact.email);
  if (institutional) {
    score += 15;
    reasons.push("institutional email domain");
  }

  if (contact.organisation) { score += 5; reasons.push("named institution"); }
  if (contact.country) score += 2;

  const tier = tierFor(score);
  const qualified = tier !== "c" || score >= 30;
  const result: Classification = {
    seniority, tier, qualified, score,
    reasons: [...reasons, `score ${score} → tier ${tier.toUpperCase()}`],
    ...(specialty ? { specialty } : {}),
  };
  if (!qualified) result.disqualifiedReason = "too little evidence of an active clinical or academic post";
  return result;
}

function classifyCustomer(contact: ImportedContact): Classification {
  const reasons: string[] = [];
  const seniority = detectSeniority(contact);
  // Deliberately excludes the notes column: an operator writing "no clinical
  // output" in the margin must not be read as evidence of clinical output.
  const haystack = [contact.organisation, contact.domain, contact.title]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const matched = CLINICAL_AI_TERMS.filter((t) => haystack.includes(t));
  let score = 0;

  if (!contact.email) {
    return {
      seniority, tier: "c", qualified: false, score: 0,
      disqualifiedReason: "no email address — nothing to send to",
      reasons: ["no email address"],
    };
  }

  if (!contact.organisation) {
    return {
      seniority, tier: "c", qualified: false, score: 0,
      disqualifiedReason: "no company named — Pipeline B qualifies companies, not individuals",
      reasons: ["no company named"],
    };
  }

  if (matched.length > 0) {
    score += Math.min(40, 15 + matched.length * 8);
    reasons.push(`clinical-AI signals: ${matched.slice(0, 4).join(", ")}`);
  } else {
    reasons.push("nothing in the record says this company touches clinical output");
  }

  const isBuyer = BUYER_TITLES.test(contact.title ?? "");
  if (isBuyer) {
    score += 30;
    reasons.push("title is someone who can authorise a pilot");
  } else if (contact.title) {
    score += 8;
    reasons.push("named role, but not obviously a decision-maker");
  }

  if (isRoleMailbox(contact.email)) {
    score -= 15;
    reasons.push("shared mailbox rather than a named person");
  }

  const tier = tierFor(score);
  // Pipeline B is 20 companies, not 2,000: a contact who fails either half of the
  // test — the company or the person — is not worth one of those twenty slots.
  const qualified = matched.length > 0 && isBuyer && score >= 45;
  const result: Classification = {
    seniority, tier, qualified, score,
    reasons: [...reasons, `score ${score} → tier ${tier.toUpperCase()}`],
  };
  if (!qualified) {
    result.disqualifiedReason =
      matched.length === 0
        ? "no evidence the company produces clinical AI output"
        : !isBuyer
          ? "not senior enough to open a pilot conversation"
          : "too little evidence to spend one of twenty slots";
  }
  return result;
}

function tierFor(score: number): Tier {
  if (score >= 65) return "a";
  if (score >= 45) return "b";
  return "c";
}
