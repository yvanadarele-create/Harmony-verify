import { createRepositories } from "@harmony/database";
import { nowIso } from "@harmony/database";
import type { Transport } from "@harmony/notifications";
import type { Id } from "@harmony/shared";
import { classify } from "./classify.js";
import { compose, lint } from "./compose.js";
import { importRows, type ImportOptions, type ImportResult, type RawRow } from "./import.js";
import { funnel, type FunnelReport } from "./metrics.js";
import type { SenderIdentity } from "./personalise.js";
import { UnresolvedTokenError } from "./personalise.js";
import {
  assertTransition,
  automationEligibility,
  checkSendable,
  DEFAULT_POLICY,
  type AutomationVerdict,
  type SendPolicy,
} from "./queue.js";
import { dueAt, nextStep } from "./sequence.js";
import { classifyResponse } from "./responses.js";
import type { OutreachRepositories } from "./repository.js";
import type { Contact, Pipeline, QueuedMessage, Step } from "./types.js";

/**
 * The pipeline, end to end:
 *
 *   import → classify → personalise → generate → queue → APPROVE → send → track →
 *   classify the reply → follow up
 *
 * Every stage is a separate call. Nothing chains automatically past the queue,
 * because the approval step is the point of the whole design: the machine prepares
 * work and a person decides whether it goes out.
 */

/* --- Import and classify ------------------------------------------------ */

export interface IngestResult extends ImportResult {
  created: number;
  alreadyKnown: number;
  qualified: number;
  disqualified: number;
}

/**
 * Reads rows, classifies each contact, and stores the result.
 *
 * Contacts that fail qualification are stored, not dropped. The reason they failed
 * is stored with them — a disqualification is a judgement worth being able to
 * revisit, and a list that silently loses rows cannot be audited.
 */
export function ingest(
  repo: OutreachRepositories,
  rows: readonly RawRow[],
  options: Omit<ImportOptions, "existingKeys">,
): IngestResult {
  const result = importRows(rows, {
    ...options,
    existingKeys: repo.contacts.existingKeys(),
    keepWithoutEmail: options.keepWithoutEmail ?? true,
  });

  let created = 0;
  let alreadyKnown = 0;
  let qualified = 0;
  let disqualified = 0;

  for (const imported of result.contacts) {
    const verdict = classify(imported, options.pipeline);
    const notes = [imported.notes, ...imported.warnings.map((w) => `[import] ${w}`)]
      .filter(Boolean)
      .join(" · ");

    const { created: isNew } = repo.contacts.upsert({
      pipeline: imported.pipeline,
      fullName: imported.fullName,
      ...(imported.email ? { email: imported.email } : {}),
      ...(imported.title ? { title: imported.title } : {}),
      ...(imported.organisation ? { organisation: imported.organisation } : {}),
      ...(imported.country ? { country: imported.country } : {}),
      ...(imported.domain ? { domain: imported.domain } : {}),
      ...(verdict.specialty ? { specialty: verdict.specialty } : {}),
      seniority: verdict.seniority,
      tier: verdict.tier,
      source: imported.source,
      ...(imported.sourceUrl ? { sourceUrl: imported.sourceUrl } : {}),
      sourcedAt: nowIso(),
      status: verdict.qualified ? "qualified" : "disqualified",
      ...(verdict.disqualifiedReason ? { disqualifiedReason: verdict.disqualifiedReason } : {}),
      dedupeKey: imported.dedupeKey,
      ...(imported.phone ? { phone: imported.phone } : {}),
      ...(notes ? { notes } : {}),
    });

    if (isNew) created += 1;
    else alreadyKnown += 1;
    if (verdict.qualified) qualified += 1;
    else disqualified += 1;
  }

  return { ...result, created, alreadyKnown, qualified, disqualified };
}

/* --- Generate and queue ------------------------------------------------- */

export interface QueueBuildResult {
  drafted: QueuedMessage[];
  /** Contacts skipped, with the reason — usually a fact the template needed. */
  skipped: Array<{ contactId: Id; name: string; reason: string }>;
  warnings: Array<{ contactId: Id; messageId: Id; warnings: string[] }>;
}

/**
 * Fills the approval queue: first approaches for qualified contacts, and follow-ups
 * for anyone whose next step has come due.
 *
 * Everything it creates lands in 'pending-approval'. Nothing here can send.
 */
export function buildQueue(
  repo: OutreachRepositories,
  options: { pipeline: Pipeline; sender: SenderIdentity; limit?: number; now?: Date },
): QueueBuildResult {
  const limit = options.limit ?? 25;
  const now = options.now ?? new Date();
  const drafted: QueuedMessage[] = [];
  const skipped: QueueBuildResult["skipped"] = [];
  const warnings: QueueBuildResult["warnings"] = [];

  const first = repo.contacts.readyForFirstContact(options.pipeline, limit);
  const followUps = repo.contacts
    .readyForFollowUp(options.pipeline, limit)
    .filter((c) => {
      const next = nextStep(c, now);
      return next.step !== null && (!next.dueAt || new Date(next.dueAt).getTime() <= now.getTime());
    });

  for (const contact of [...first, ...followUps].slice(0, limit)) {
    const next = nextStep(contact, now);
    if (next.step === null) {
      skipped.push({ contactId: contact.id, name: contact.fullName, reason: next.reason });
      continue;
    }
    if (repo.suppressions.has(contact.email)) {
      skipped.push({ contactId: contact.id, name: contact.fullName, reason: "on the suppression list" });
      continue;
    }

    let composed;
    try {
      composed = compose(contact, next.step, options.sender);
    } catch (err) {
      // A contact missing a fact the template needs is a data problem, not a send
      // problem: it is reported here and fixed in the sheet, never papered over.
      const reason =
        err instanceof UnresolvedTokenError
          ? `missing data for: ${err.tokens.join(", ")}`
          : err instanceof Error
            ? err.message
            : String(err);
      skipped.push({ contactId: contact.id, name: contact.fullName, reason });
      continue;
    }

    const scheduledFor =
      next.step > 0 && contact.firstContactedAt
        ? dueAt(contact.firstContactedAt, next.step, contact.pipeline)
        : undefined;

    const message = repo.messages.upsertDraft({
      contactId: contact.id,
      pipeline: contact.pipeline,
      step: next.step,
      subject: composed.subject,
      bodyText: composed.text,
      bodyHtml: composed.html,
      ...(scheduledFor ? { scheduledFor } : {}),
    });
    drafted.push(message);
    if (composed.warnings.length > 0) {
      warnings.push({ contactId: contact.id, messageId: message.id, warnings: composed.warnings });
    }
  }

  return { drafted, skipped, warnings };
}

/* --- Approval ----------------------------------------------------------- */

/**
 * Approves one message.
 *
 * `approver` is stored and must identify a person. "system" is reserved for
 * auto-approval and is deliberately excluded from the count that unlocks it — a
 * pipeline cannot bootstrap its own automation.
 */
export function approve(repo: OutreachRepositories, messageId: Id, approver: string): QueuedMessage {
  const message = requireMessage(repo, messageId);
  assertTransition(message.status, "approved");
  repo.messages.setStatus(messageId, "approved", { approvedBy: approver });
  recordAudit(repo, approver, "outreach.approve", messageId, {
    contactId: message.contactId,
    step: message.step,
  });
  return repo.messages.byId(messageId) as QueuedMessage;
}

export function reject(
  repo: OutreachRepositories,
  messageId: Id,
  approver: string,
  reason: string,
): QueuedMessage {
  const message = requireMessage(repo, messageId);
  assertTransition(message.status, "rejected");
  repo.messages.setStatus(messageId, "rejected", { rejectedReason: reason });
  recordAudit(repo, approver, "outreach.reject", messageId, { reason });
  return repo.messages.byId(messageId) as QueuedMessage;
}

/** Rewrites a queued message. The edit clears the approval, by design. */
export function editMessage(
  repo: OutreachRepositories,
  messageId: Id,
  editor: string,
  input: { subject: string; text: string; html?: string },
): QueuedMessage {
  const message = requireMessage(repo, messageId);
  if (message.status === "sent") throw new Error("A sent message cannot be edited.");
  repo.messages.edit(messageId, {
    subject: input.subject,
    bodyText: input.text,
    bodyHtml: input.html ?? message.bodyHtml,
  });
  recordAudit(repo, editor, "outreach.edit", messageId, {
    warnings: lint({ subject: input.subject, text: input.text }),
  });
  return repo.messages.byId(messageId) as QueuedMessage;
}

/* --- Send --------------------------------------------------------------- */

export interface SendOutcome {
  messageId: Id;
  contactId: Id;
  email: string;
  sent: boolean;
  reason?: string;
}

export interface SendOptions {
  pipeline: Pipeline;
  transport: Transport;
  from: string;
  policy?: SendPolicy;
  limit?: number;
  now?: Date;
  /** Runs every check and reports what would happen, without sending. */
  dryRun?: boolean;
}

/**
 * Sends approved messages, one at a time, re-checking every rule immediately before
 * each send.
 *
 * Sequential rather than parallel on purpose: the caps are counted from the database
 * as each send lands, so a batch cannot overshoot a limit by racing itself.
 */
export async function sendApproved(
  repo: OutreachRepositories,
  options: SendOptions,
): Promise<SendOutcome[]> {
  const policy = options.policy ?? DEFAULT_POLICY;
  const now = options.now ?? new Date();
  const limit = options.limit ?? policy.dailyCap;
  const queued = repo.messages.byStatus("approved", options.pipeline, limit);
  const outcomes: SendOutcome[] = [];

  for (const message of queued) {
    const contact = repo.contacts.byId(message.contactId);
    if (!contact?.email) {
      repo.messages.setStatus(message.id, "failed", { failureReason: "contact has no email" });
      outcomes.push({
        messageId: message.id,
        contactId: message.contactId,
        email: "",
        sent: false,
        reason: "contact has no email",
      });
      continue;
    }

    const context = repo.sendContext(options.pipeline, contact.email, now);
    const decision = checkSendable(message, contact, context, policy);
    if (!decision.ok) {
      outcomes.push({
        messageId: message.id,
        contactId: contact.id,
        email: contact.email,
        sent: false,
        reason: decision.reason,
      });
      continue;
    }

    if (options.dryRun) {
      outcomes.push({
        messageId: message.id,
        contactId: contact.id,
        email: contact.email,
        sent: false,
        reason: "dry run — would have sent",
      });
      continue;
    }

    try {
      const { id } = await options.transport.send({
        to: contact.email,
        subject: message.subject,
        text: message.bodyText,
        html: message.bodyHtml,
        channel: "email",
      });
      const at = new Date().toISOString();
      repo.messages.markSent(message.id, at, id);
      repo.contacts.recordTouch(contact.id, at);
      recordAudit(repo, options.from, "outreach.send", message.id, {
        contactId: contact.id,
        step: message.step,
        providerId: id,
      });
      outcomes.push({ messageId: message.id, contactId: contact.id, email: contact.email, sent: true });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      repo.messages.setStatus(message.id, "failed", { failureReason: reason });
      outcomes.push({
        messageId: message.id,
        contactId: contact.id,
        email: contact.email,
        sent: false,
        reason,
      });
    }
  }

  return outcomes;
}

/* --- Track and classify the reply --------------------------------------- */

export interface ResponseOutcome {
  contactId: Id;
  classification: string;
  confidence: number;
  nextAction: string;
  suppressed: boolean;
  /** True when a person has to do something about this reply. */
  needsHuman: boolean;
}

/**
 * Records an inbound reply and applies its consequences: the contact's status, the
 * suppression list, and whether the sequence continues.
 *
 * The one thing it never does is answer. A reply from a clinician is a conversation
 * with a person, and this system's job is to put it in front of one.
 */
export function recordResponse(
  repo: OutreachRepositories,
  input: { contactId: Id; body: string; messageId?: Id; receivedAt?: string },
): ResponseOutcome {
  const contact = repo.contacts.byId(input.contactId);
  if (!contact) throw new Error(`Unknown contact ${input.contactId}`);

  const verdict = classifyResponse(input.body);
  const receivedAt = input.receivedAt ?? nowIso();

  repo.responses.record({
    contactId: contact.id,
    ...(input.messageId ? { messageId: input.messageId } : {}),
    receivedAt,
    body: input.body,
    classification: verdict.classification,
    confidence: verdict.confidence,
    nextAction: verdict.nextAction,
  });

  if (verdict.suppress && contact.email) {
    repo.suppressions.add(contact.email, verdict.suppress, `from reply on ${receivedAt.slice(0, 10)}`);
    // Anything still queued for this address must not go out.
    for (const step of [0, 1, 2] as Step[]) {
      const queued = repo.messages.forContactStep(contact.id, step);
      if (queued && queued.status !== "sent") {
        repo.messages.setStatus(queued.id, "cancelled", { failureReason: verdict.classification });
      }
    }
  }

  // An auto-reply is not a reply: it must not stop the sequence or count as a
  // conversation, or every out-of-office becomes a false positive in the funnel.
  if (verdict.classification !== "auto-reply") {
    repo.contacts.recordResponded(
      contact.id,
      receivedAt,
      verdict.contactStatus,
      `${verdict.classification} → ${verdict.nextAction}`,
    );
  }

  return {
    contactId: contact.id,
    classification: verdict.classification,
    confidence: verdict.confidence,
    nextAction: verdict.nextAction,
    suppressed: Boolean(verdict.suppress),
    needsHuman: verdict.nextAction !== "suppress" && verdict.nextAction !== "close-lost",
  };
}

/** The end of Pipeline A or B: an active reviewer, or a signed pilot. */
export function markConverted(repo: OutreachRepositories, contactId: Id, outcome: string): void {
  repo.contacts.setStatus(contactId, "converted", { outcome });
}

/* --- Reporting ---------------------------------------------------------- */

export function report(repo: OutreachRepositories, pipeline: Pipeline): FunnelReport {
  return funnel(pipeline, repo.funnelCounts(pipeline));
}

/**
 * Whether this pipeline may stop asking for per-message approval yet.
 *
 * Read this before turning `autoApprove` on. It answers the question the founder
 * actually has — "do I know the messaging works?" — with the numbers rather than a
 * feeling about them.
 */
export function readyToAutomate(
  repo: OutreachRepositories,
  pipeline: Pipeline,
  policy: SendPolicy = DEFAULT_POLICY,
): AutomationVerdict {
  const counts = repo.funnelCounts(pipeline);
  const negativeRate =
    counts.messagesSent === 0 ? 0 : (counts.bounced + counts.unsubscribed) / counts.messagesSent;
  return automationEligibility(
    {
      pipeline,
      manuallyApproved: repo.messages.manuallyApprovedCount(pipeline),
      sent: counts.messagesSent,
      responded: counts.responded,
      negativeRate,
    },
    policy,
  );
}

/* --- Internals ---------------------------------------------------------- */

function requireMessage(repo: OutreachRepositories, messageId: Id): QueuedMessage {
  const message = repo.messages.byId(messageId);
  if (!message) throw new Error(`Unknown message ${messageId}`);
  return message;
}

/**
 * Outreach decisions go in the same audit log as everything else. Who approved a
 * message to a named clinician, and when, is exactly the kind of question that gets
 * asked months later.
 */
function recordAudit(
  repo: OutreachRepositories,
  actor: string,
  action: string,
  targetId: Id,
  metadata: Record<string, unknown>,
): void {
  createRepositories(repo.db).audit.record({
    actorId: actor,
    actorRole: "admin",
    action,
    targetType: "outreach_message",
    targetId,
    metadata,
  });
}

export type { Contact };
