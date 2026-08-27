import type { Contact, Pipeline, Step } from "./types.js";
import { MAX_STEP } from "./types.js";

/**
 * Follow-up timing.
 *
 * Three touches, then silence. Not because three is magic, but because the fourth
 * email is the one that converts "not right now" into "this company does not
 * listen" — and this list is small and irreplaceable, so it must not be burned for
 * a marginal reply.
 *
 * Any response at all ends the sequence immediately. The follow-up exists to reach
 * someone who never saw the first message, not to press someone who did.
 */

/** Days after the first contact that each step becomes due. */
export const SEQUENCE_DAYS: Record<Pipeline, readonly [number, number, number]> = {
  // Clinicians read email in gaps between clinics; a five-day gap is invisible to
  // them and a two-day gap is not.
  expert: [0, 6, 16],
  // A commercial contact who is interested moves faster, and a shorter cadence
  // matches how they already work.
  customer: [0, 4, 12],
};

const DAY_MS = 86_400_000;

export function dueAt(firstContactedAt: string, step: Step, pipeline: Pipeline): string {
  const days = SEQUENCE_DAYS[pipeline][step];
  return new Date(new Date(firstContactedAt).getTime() + days * DAY_MS).toISOString();
}

export interface NextStep {
  step: Step | null;
  /** When the step becomes due; undefined for a first contact, which is due now. */
  dueAt?: string;
  reason: string;
}

/**
 * What, if anything, comes next for this contact.
 *
 * Returns `step: null` with a reason whenever the sequence is over — that reason is
 * shown in the queue view, so an operator can see at a glance why a contact is not
 * being written to.
 */
export function nextStep(contact: Contact, now: Date = new Date()): NextStep {
  if (contact.status === "disqualified") {
    return { step: null, reason: contact.disqualifiedReason ?? "disqualified" };
  }
  if (contact.status === "responded" || contact.status === "converted") {
    return { step: null, reason: "they replied — this is a conversation now, not a sequence" };
  }
  if (contact.status === "closed") {
    return { step: null, reason: contact.outcome ?? "closed" };
  }
  if (!contact.email) {
    return { step: null, reason: "no email address" };
  }
  if (contact.status === "new") {
    return { step: null, reason: "not qualified yet" };
  }
  if (contact.touchCount === 0) {
    return { step: 0, reason: "first approach" };
  }
  if (contact.touchCount > MAX_STEP) {
    return { step: null, reason: `${contact.touchCount} touches and no reply — the sequence is finished` };
  }

  const step = contact.touchCount as Step;
  const anchor = contact.firstContactedAt ?? contact.lastTouchAt;
  if (!anchor) return { step, reason: `follow-up ${step}` };

  const due = dueAt(anchor, step, contact.pipeline);
  const ready = new Date(due).getTime() <= now.getTime();
  return {
    step,
    dueAt: due,
    reason: ready
      ? `follow-up ${step} is due`
      : `follow-up ${step} is due ${new Date(due).toISOString().slice(0, 10)}`,
  };
}

/** True when a contact has run out of sequence and should be closed as no-reply. */
export function shouldClose(contact: Contact, now: Date = new Date()): boolean {
  if (contact.touchCount <= MAX_STEP) return false;
  if (contact.status !== "contacted") return false;
  const last = contact.lastTouchAt ? new Date(contact.lastTouchAt).getTime() : 0;
  // A fortnight after the last touch, a non-reply is an answer.
  return now.getTime() - last >= 14 * DAY_MS;
}
