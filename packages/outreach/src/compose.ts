import { escapeHtml } from "@harmony/ui";
import type { Contact, Pipeline, Step } from "./types.js";
import { canRender, render, tokensFor, type SenderIdentity, type Tokens } from "./personalise.js";

/**
 * The messages themselves.
 *
 * Plain text is authored first and is what most of these recipients will actually
 * read. The HTML part is a faithful rendering of the same words with no images, no
 * tracking pixel and no branded letterhead: a first approach to a senior clinician
 * should look like an email from a person, because it is one.
 *
 * Every template ends with an unsubscribe line and a postal address. That is not
 * decoration — it is the difference between outreach and spam, in law and in the
 * recipient's judgement.
 */

export interface Template {
  subject: string;
  body: string;
  /** Why this message exists, shown to the approver next to the draft. */
  intent: string;
}

const SIGNOFF = [
  "{{senderName}}",
  "{{senderRole}}, {{company}}",
  "{{siteUrl}}",
].join("\n");

/**
 * The footer states, truthfully, why this email exists. That sentence differs by
 * pipeline: a clinician's address came from their institution's directory, a
 * commercial contact's from their company's own site. Saying the wrong one is a
 * small lie in the one paragraph whose whole job is to be trustworthy.
 */
const footer = (why: string): string =>
  [
    "---",
    why,
    'If you would rather not hear from me again, reply with "no thanks" or use {{unsubscribeUrl}} and I will remove you the same day.',
    "{{company}} — {{postalAddress}}",
  ].join("\n");

const EXPERT_FOOTER = footer(
  "You are receiving this because your professional contact details are published by your institution.",
);

const CUSTOMER_FOOTER = footer(
  "You are receiving this because your role and contact details are published on your company's website.",
);

/* --- Pipeline A: experts to reviewers ----------------------------------- */

const EXPERT_SEQUENCE: Record<Step, Template> = {
  0: {
    subject: "Paid clinical review of AI-generated {{specialty}} output",
    intent: "First approach. States the ask, the pay, and the time cost in the first three lines.",
    body: [
      "{{salutation}},",
      "",
      "I am building {{company}}, a service that has qualified clinicians check the output of medical AI systems before those systems are relied on in care. Companies send us the AI's answer; a specialist reads it and says plainly whether it is accurate, unsafe, or missing something.",
      "",
      "I am looking for {{specialty}} reviewers, and your work at {{organisation}} is why I am writing to you specifically.",
      "",
      "What it involves: a case takes 30–45 minutes. Reviews are paid per case, you choose which ones you accept, and there is no minimum commitment. You would be named as the reviewer on the report unless you ask not to be.",
      "",
      "If that sounds worth ten minutes, reply and I will send the reviewer brief and a sample case. If it is not for you, a one-line no is genuinely useful and I will not write again.",
      "",
      SIGNOFF,
      "",
      EXPERT_FOOTER,
    ].join("\n"),
  },
  1: {
    subject: "Following up — a sample review case",
    intent: "Day 5 bump. Adds the concrete detail the first email left out, and nothing else.",
    body: [
      "{{salutation}},",
      "",
      "Following up once on the reviewer panel at {{company}}.",
      "",
      "To make it concrete: a review is a structured form — is the AI's answer accurate, did it hallucinate anything, did it omit anything that matters, is it safe to act on, and your comments. Most reviewers do two or three a month.",
      "",
      "Happy to send a real (de-identified) sample case so you can see the work before deciding. Just reply \"sample\".",
      "",
      SIGNOFF,
      "",
      EXPERT_FOOTER,
    ].join("\n"),
  },
  2: {
    subject: "Closing the loop",
    intent: "Day 14 close. Ends the sequence cleanly and leaves the door open.",
    body: [
      "{{salutation}},",
      "",
      "I will stop here so I am not cluttering your inbox.",
      "",
      "If reviewing AI clinical output ever becomes interesting — or if a colleague in {{specialty}} would be better placed than you — my address is below and it stays open.",
      "",
      "Thank you for your time.",
      "",
      SIGNOFF,
      "",
      EXPERT_FOOTER,
    ].join("\n"),
  },
};

/* --- Pipeline B: companies to pilots ------------------------------------ */

const CUSTOMER_SEQUENCE: Record<Step, Template> = {
  0: {
    subject: "Independent clinical review of {{organisation}}'s output",
    intent: "First approach. Names the specific risk the buyer already worries about.",
    body: [
      "{{salutation}},",
      "",
      "{{company}} provides independent clinical verification for healthcare AI: named specialist clinicians review your system's output and issue a signed report on accuracy, hallucination, omission and safety.",
      "",
      "The reason I am writing to {{organisation}} rather than sending this widely: teams shipping clinical output are the ones being asked, by buyers and regulators, to show that a clinician has checked it — and internal review does not answer that question.",
      "",
      "The pilot is small on purpose: we verify a batch of your real outputs, you get the reports and the reviewer findings, and you decide from there.",
      "",
      "Worth twenty minutes? {{bookingUrl}}, or reply with a time that suits you.",
      "",
      SIGNOFF,
      "",
      CUSTOMER_FOOTER,
    ].join("\n"),
  },
  1: {
    subject: "Following up — what a verification pilot looks like",
    intent: "Day 5 bump. Removes the friction by making the first step nearly free.",
    body: [
      "{{salutation}},",
      "",
      "One follow-up, then I will leave it.",
      "",
      "A pilot is: you send a batch of real outputs, we route each to a matched specialist, and you get back a report per output plus a summary of where the system was accurate, where it was thin, and where it was unsafe. Turnaround is measured in days, not weeks.",
      "",
      "If it is useful, I am happy to run a handful first so you can judge the reviewers' work before any commitment.",
      "",
      "{{bookingUrl}}",
      "",
      SIGNOFF,
      "",
      CUSTOMER_FOOTER,
    ].join("\n"),
  },
  2: {
    subject: "Closing the loop",
    intent: "Day 14 close.",
    body: [
      "{{salutation}},",
      "",
      "I will stop following up.",
      "",
      "If clinical verification moves up the list at {{organisation}} — or if the right person for this is someone else there — my address is below.",
      "",
      "Thank you for your time.",
      "",
      SIGNOFF,
      "",
      CUSTOMER_FOOTER,
    ].join("\n"),
  },
};

const SEQUENCES: Record<Pipeline, Record<Step, Template>> = {
  expert: EXPERT_SEQUENCE,
  customer: CUSTOMER_SEQUENCE,
};

export function templateFor(pipeline: Pipeline, step: Step): Template {
  return SEQUENCES[pipeline][step];
}

/* --- Composition -------------------------------------------------------- */

export interface ComposedMessage {
  subject: string;
  text: string;
  html: string;
  intent: string;
  /** Non-blocking observations for the approver — see `lint`. */
  warnings: string[];
}

/**
 * Composes one message, or throws `UnresolvedTokenError` if the contact is missing
 * a fact the template needs. Callers that want to skip such contacts rather than
 * handle an error should check `canCompose` first.
 */
export function compose(contact: Contact, step: Step, sender: SenderIdentity): ComposedMessage {
  const template = templateFor(contact.pipeline, step);
  const tokens = tokensFor(contact, sender);
  const subject = render(template.subject, tokens);
  const text = render(template.body, tokens);
  return {
    subject,
    text,
    html: toHtml(text),
    intent: template.intent,
    warnings: lint({ subject, text }),
  };
}

export function canCompose(contact: Contact, step: Step, sender: SenderIdentity): boolean {
  const template = templateFor(contact.pipeline, step);
  const tokens: Tokens = tokensFor(contact, sender);
  return canRender(template.subject, tokens) && canRender(template.body, tokens);
}

/**
 * Text to HTML, conservatively: paragraphs and links, nothing else. No pixel, no
 * remote image, no styling that would make this look like a campaign.
 */
export function toHtml(text: string): string {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const escaped = escapeHtml(block)
        .replace(/\n/g, "<br>")
        .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
      return `<p style="margin:0 0 14px">${escaped}</p>`;
    });
  return `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#111">${paragraphs.join("")}</div>`;
}

/* --- Lint --------------------------------------------------------------- */

/** Words that get a first-contact email filtered before a human ever sees it. */
const SPAM_WORDS = [
  "act now", "limited time", "guarantee", "risk-free", "free trial", "click here",
  "buy now", "special offer", "no obligation", "100%", "urgent!", "$$$",
];

/**
 * Advisory checks shown beside a draft at approval time. These never block a send —
 * a human read the message and said yes, and this module does not get a veto over
 * that — but they catch the small errors that a tired approver waves through.
 */
export function lint(message: { subject: string; text: string }): string[] {
  const warnings: string[] = [];
  const lower = `${message.subject}\n${message.text}`.toLowerCase();

  if (message.subject.length > 78) warnings.push("subject is longer than 78 characters and will be truncated on mobile");
  if (/[A-Z]{5,}/.test(message.subject)) warnings.push("subject contains shouting capitals");
  if ((message.subject.match(/[!?]/g) ?? []).length > 1) warnings.push("subject has more than one exclamation or question mark");
  if (!/unsubscribe|no thanks|remove you/i.test(message.text)) warnings.push("no opt-out line — do not send this");
  if (/\{\{/.test(message.text)) warnings.push("unresolved token left in the body");
  // A "Re:" on a message that was never replied to fakes a conversation that did
  // not happen. It lifts open rates and costs exactly the trust this is built on.
  if (/^\s*(re|fwd?)\s*:/i.test(message.subject)) warnings.push("subject fakes a reply thread");

  const hits = SPAM_WORDS.filter((w) => lower.includes(w));
  if (hits.length > 0) warnings.push(`marketing language a clinician will discount: ${hits.join(", ")}`);

  const words = message.text.split(/\s+/).filter(Boolean).length;
  if (words > 260) warnings.push(`${words} words — a first approach that long usually goes unread`);

  return warnings;
}
