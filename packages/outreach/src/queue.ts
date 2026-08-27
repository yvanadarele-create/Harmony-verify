import type { Contact, MessageStatus, Pipeline, QueuedMessage, Step } from "./types.js";

/**
 * The approval gate.
 *
 * Everything in this file exists to make one thing true: no message reaches a
 * mailbox that a human has not read and approved, and no approved message goes out
 * in a way that would embarrass the company — not to the wrong person, not twice,
 * not forty of them to one department in one afternoon.
 *
 * The rules are checked at send time rather than at queue time, because the world
 * changes while a message waits in the queue. An unsubscribe that arrives an hour
 * after approval must still stop the send.
 */

export interface SendPolicy {
  /** Total messages per day across a pipeline. Deliberately small at the start. */
  dailyCap: number;
  /** Per recipient domain per day — one institution should never see a blast. */
  perDomainDailyCap: number;
  /** Minimum gap between two messages to the same person. */
  minHoursBetweenTouches: number;
  /**
   * How many messages must be individually approved by a human before this pipeline
   * may use auto-approval at all. The number is the point of the exercise: it is the
   * test batch that tells you whether the messaging works.
   */
  manualApprovalsBeforeAutomation: number;
  /**
   * Off by default and per pipeline. Turning it on is a decision made once, with
   * evidence, not a default that quietly holds from day one.
   */
  autoApprove: boolean;
}

/** Conservative enough to survive a mistake: 20 sends is a recoverable error. */
export const DEFAULT_POLICY: SendPolicy = {
  dailyCap: 20,
  perDomainDailyCap: 3,
  minHoursBetweenTouches: 72,
  manualApprovalsBeforeAutomation: 30,
  autoApprove: false,
};

/** Wider, for a pipeline that has already proved its messaging. */
export const SCALED_POLICY: SendPolicy = {
  dailyCap: 120,
  perDomainDailyCap: 5,
  minHoursBetweenTouches: 96,
  manualApprovalsBeforeAutomation: 30,
  autoApprove: false,
};

export type SendDecision = { ok: true } | { ok: false; reason: string };

export interface SendContext {
  /** True if the recipient is on the suppression list, checked at this instant. */
  suppressed: boolean;
  /** Messages already sent today for this pipeline. */
  sentToday: number;
  /** Messages already sent today to this recipient's email domain. */
  sentTodayToDomain: number;
  now: Date;
}

/* --- State machine ------------------------------------------------------ */

/**
 * Legal transitions. A draft cannot become "sent" without passing through a human,
 * and a sent message is terminal — there is no un-sending an email, so the record
 * must not pretend otherwise.
 */
const TRANSITIONS: Record<MessageStatus, readonly MessageStatus[]> = {
  draft: ["pending-approval", "cancelled"],
  "pending-approval": ["approved", "rejected", "draft", "cancelled"],
  approved: ["sent", "failed", "cancelled", "pending-approval"],
  rejected: ["draft", "cancelled"],
  sent: [],
  failed: ["pending-approval", "cancelled"],
  cancelled: [],
};

export function canTransition(from: MessageStatus, to: MessageStatus): boolean {
  return (TRANSITIONS[from] ?? []).includes(to);
}

export class IllegalTransitionError extends Error {
  readonly status = 409;
  constructor(from: MessageStatus, to: MessageStatus) {
    super(`A message cannot go from ${from} to ${to}.`);
    this.name = "IllegalTransitionError";
  }
}

export function assertTransition(from: MessageStatus, to: MessageStatus): void {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to);
}

/* --- Send eligibility --------------------------------------------------- */

/**
 * The last gate before a send. Ordered so the most important refusals are reported
 * first: a suppressed recipient is a different kind of problem from a full daily cap,
 * and the operator should see it named.
 */
export function checkSendable(
  message: QueuedMessage,
  contact: Contact,
  context: SendContext,
  policy: SendPolicy = DEFAULT_POLICY,
): SendDecision {
  if (message.status !== "approved") {
    return { ok: false, reason: `message is ${message.status}, not approved` };
  }
  if (!contact.email) {
    return { ok: false, reason: "contact has no email address" };
  }
  if (context.suppressed) {
    return { ok: false, reason: "recipient is on the suppression list" };
  }
  if (contact.status === "disqualified") {
    return { ok: false, reason: `contact is disqualified: ${contact.disqualifiedReason ?? "unspecified"}` };
  }
  // A reply ends the sequence. Following up on someone who already answered is the
  // fastest way to turn an interested clinician into an annoyed one.
  if (contact.status === "responded" || contact.status === "converted" || contact.status === "closed") {
    return { ok: false, reason: `contact is ${contact.status}; the sequence has ended` };
  }
  if (message.step !== (contact.touchCount as Step)) {
    return {
      ok: false,
      reason: `step ${message.step} does not follow ${contact.touchCount} previous touches`,
    };
  }
  if (contact.lastTouchAt) {
    const hours = (context.now.getTime() - new Date(contact.lastTouchAt).getTime()) / 3_600_000;
    if (hours < policy.minHoursBetweenTouches) {
      return {
        ok: false,
        reason: `only ${hours.toFixed(1)}h since the last message; policy is ${policy.minHoursBetweenTouches}h`,
      };
    }
  }
  if (message.scheduledFor && new Date(message.scheduledFor).getTime() > context.now.getTime()) {
    return { ok: false, reason: `scheduled for ${message.scheduledFor}` };
  }
  if (context.sentToday >= policy.dailyCap) {
    return { ok: false, reason: `daily cap of ${policy.dailyCap} reached` };
  }
  if (context.sentTodayToDomain >= policy.perDomainDailyCap) {
    return {
      ok: false,
      reason: `daily cap of ${policy.perDomainDailyCap} for ${emailDomain(contact.email)} reached`,
    };
  }
  return { ok: true };
}

export function emailDomain(email: string): string {
  return (email.split("@")[1] ?? "").toLowerCase();
}

/* --- Automation gate ---------------------------------------------------- */

export interface AutomationEvidence {
  pipeline: Pipeline;
  /** Messages a human approved one at a time. */
  manuallyApproved: number;
  sent: number;
  responded: number;
  /** Bounces plus complaints plus unsubscribes, as a share of sends. */
  negativeRate: number;
}

export interface AutomationVerdict {
  eligible: boolean;
  reasons: string[];
}

/**
 * Whether a pipeline has earned the right to send without a per-message approval.
 *
 * The test is not "does the code work" — it is "do we know the messaging works".
 * That means a real batch approved by hand, a response rate that says the message
 * lands, and a negative rate that says it is not being treated as spam. Failing any
 * of the three, the answer is no, and the fix is more hand-approved sends.
 */
export function automationEligibility(
  evidence: AutomationEvidence,
  policy: SendPolicy = DEFAULT_POLICY,
): AutomationVerdict {
  const reasons: string[] = [];
  const need = policy.manualApprovalsBeforeAutomation;

  if (evidence.manuallyApproved < need) {
    reasons.push(`${evidence.manuallyApproved}/${need} messages approved by hand`);
  }
  if (evidence.sent < need) {
    reasons.push(`${evidence.sent}/${need} messages actually sent`);
  }
  const responseRate = evidence.sent === 0 ? 0 : evidence.responded / evidence.sent;
  if (responseRate < 0.05) {
    reasons.push(
      `response rate ${(responseRate * 100).toFixed(1)}% — below 5%, the messaging is not proven yet`,
    );
  }
  if (evidence.negativeRate > 0.03) {
    reasons.push(
      `bounce/complaint/unsubscribe rate ${(evidence.negativeRate * 100).toFixed(1)}% — above 3%, fix the list first`,
    );
  }

  return reasons.length === 0
    ? { eligible: true, reasons: [`${evidence.pipeline}: ${evidence.sent} sent, ${(responseRate * 100).toFixed(1)}% replied`] }
    : { eligible: false, reasons };
}
