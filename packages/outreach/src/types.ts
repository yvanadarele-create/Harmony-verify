import type { Id, IsoDateTime, Specialty } from "@harmony/shared";

/**
 * Outreach domain types.
 *
 * Two pipelines share this machinery and nothing else. Pipeline "expert" turns
 * clinician contacts into active reviewers; pipeline "customer" turns healthcare-AI
 * companies into pilot accounts. They have different qualification bars, different
 * messages, different volumes and different definitions of success, so every type
 * here carries the pipeline rather than assuming one.
 */

export const PIPELINES = ["expert", "customer"] as const;
export type Pipeline = (typeof PIPELINES)[number];

export const PIPELINE_LABELS: Record<Pipeline, string> = {
  expert: "Pipeline A — experts to reviewers",
  customer: "Pipeline B — companies to pilots",
};

/* --- Contacts ----------------------------------------------------------- */

export const SENIORITIES = [
  "executive",
  "professor",
  "senior-faculty",
  "faculty",
  "researcher",
  "clinician",
  /** A shared departmental or office mailbox, not a person. */
  "institutional",
  "unknown",
] as const;
export type Seniority = (typeof SENIORITIES)[number];

/** A is worth a hand-written first line; C is worth a slot only once A and B run dry. */
export const TIERS = ["a", "b", "c"] as const;
export type Tier = (typeof TIERS)[number];

export const CONTACT_STATUSES = [
  "new",
  "qualified",
  "disqualified",
  "queued",
  "contacted",
  "responded",
  "converted",
  "closed",
] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];

export interface Contact {
  id: Id;
  pipeline: Pipeline;
  fullName: string;
  email?: string;
  title?: string;
  organisation?: string;
  country?: string;
  /** The contact's own words for their field, before it is mapped to a Specialty. */
  domain?: string;
  specialty?: Specialty;
  seniority: Seniority;
  tier: Tier;
  /**
   * Where this contact came from, in plain words — "public faculty directory,
   * <institution>", "conference speaker list 2025", "company website team page".
   * Required. A contact whose provenance nobody can state does not get mailed.
   */
  source: string;
  sourceUrl?: string;
  sourcedAt?: IsoDateTime;
  status: ContactStatus;
  disqualifiedReason?: string;
  dedupeKey: string;
  phone?: string;
  notes?: string;
  touchCount: number;
  firstContactedAt?: IsoDateTime;
  lastTouchAt?: IsoDateTime;
  respondedAt?: IsoDateTime;
  outcome?: string;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/* --- Messages ----------------------------------------------------------- */

/** 0 is the first approach. There is no step 3: three touches and the thread closes. */
export const MAX_STEP = 2;
export type Step = 0 | 1 | 2;

export const MESSAGE_STATUSES = [
  "draft",
  "pending-approval",
  "approved",
  "rejected",
  "sent",
  "failed",
  "cancelled",
] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export interface QueuedMessage {
  id: Id;
  contactId: Id;
  pipeline: Pipeline;
  step: Step;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  status: MessageStatus;
  approvedBy?: string;
  approvedAt?: IsoDateTime;
  rejectedReason?: string;
  /** True once a human has changed the generated wording. */
  edited: boolean;
  scheduledFor?: IsoDateTime;
  sentAt?: IsoDateTime;
  providerId?: string;
  failureReason?: string;
  createdAt: IsoDateTime;
}

/* --- Responses ---------------------------------------------------------- */

export const RESPONSE_CLASSES = [
  "interested",
  "meeting-requested",
  "referral",
  "question",
  "not-now",
  "not-interested",
  "unsubscribe",
  "bounce",
  "auto-reply",
  "unclear",
] as const;
export type ResponseClass = (typeof RESPONSE_CLASSES)[number];

export const NEXT_ACTIONS = [
  "schedule-call",
  "send-materials",
  "record-referral",
  "follow-up-later",
  "close-lost",
  "suppress",
  "human-review",
] as const;
export type NextAction = (typeof NEXT_ACTIONS)[number];

export interface ResponseRecord {
  id: Id;
  contactId: Id;
  messageId?: Id;
  receivedAt: IsoDateTime;
  body: string;
  classification: ResponseClass;
  confidence: number;
  nextAction: NextAction;
  handled: boolean;
  handledNote?: string;
}

/* --- Suppression -------------------------------------------------------- */

export const SUPPRESSION_REASONS = [
  "unsubscribe",
  "bounce",
  "complaint",
  "manual",
  "do-not-contact",
] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];

export interface Suppression {
  email: string;
  reason: SuppressionReason;
  note?: string;
  createdAt: IsoDateTime;
}
