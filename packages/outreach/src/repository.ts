import { newId } from "@harmony/shared";
import type { Id } from "@harmony/shared";
import { fromDbBool, nowIso, orUndefined, type Db } from "@harmony/database";
import type {
  Contact,
  ContactStatus,
  MessageStatus,
  Pipeline,
  QueuedMessage,
  ResponseClass,
  ResponseRecord,
  Step,
  Suppression,
  SuppressionReason,
} from "./types.js";
import type { FunnelCounts } from "./metrics.js";
import { emailDomain } from "./queue.js";

/**
 * Persistence for the outreach tables.
 *
 * Written in the same shape as @harmony/database's repositories — row mappers, one
 * factory per table, a facade at the bottom — so a reader who knows that file knows
 * this one. It lives in this package rather than in the database package because
 * outreach is a business the platform runs, not part of the verification record.
 */

type Row = Record<string, unknown>;

const toContact = (r: Row): Contact => ({
  id: r["id"] as string,
  pipeline: r["pipeline"] as Pipeline,
  fullName: r["full_name"] as string,
  email: orUndefined(r["email"] as string | null),
  title: orUndefined(r["title"] as string | null),
  organisation: orUndefined(r["organisation"] as string | null),
  country: orUndefined(r["country"] as string | null),
  domain: orUndefined(r["domain"] as string | null),
  specialty: orUndefined(r["specialty"] as Contact["specialty"] | null),
  seniority: r["seniority"] as Contact["seniority"],
  tier: r["tier"] as Contact["tier"],
  source: r["source"] as string,
  sourceUrl: orUndefined(r["source_url"] as string | null),
  sourcedAt: orUndefined(r["sourced_at"] as string | null),
  status: r["status"] as ContactStatus,
  disqualifiedReason: orUndefined(r["disqualified_reason"] as string | null),
  dedupeKey: r["dedupe_key"] as string,
  phone: orUndefined(r["phone"] as string | null),
  notes: orUndefined(r["notes"] as string | null),
  touchCount: Number(r["touch_count"]),
  firstContactedAt: orUndefined(r["first_contacted_at"] as string | null),
  lastTouchAt: orUndefined(r["last_touch_at"] as string | null),
  respondedAt: orUndefined(r["responded_at"] as string | null),
  outcome: orUndefined(r["outcome"] as string | null),
  createdAt: r["created_at"] as string,
  updatedAt: r["updated_at"] as string,
});

const toMessage = (r: Row): QueuedMessage => ({
  id: r["id"] as string,
  contactId: r["contact_id"] as string,
  pipeline: r["pipeline"] as Pipeline,
  step: Number(r["step"]) as Step,
  subject: r["subject"] as string,
  bodyText: r["body_text"] as string,
  bodyHtml: r["body_html"] as string,
  status: r["status"] as MessageStatus,
  approvedBy: orUndefined(r["approved_by"] as string | null),
  approvedAt: orUndefined(r["approved_at"] as string | null),
  rejectedReason: orUndefined(r["rejected_reason"] as string | null),
  edited: fromDbBool(r["edited"]) ?? false,
  scheduledFor: orUndefined(r["scheduled_for"] as string | null),
  sentAt: orUndefined(r["sent_at"] as string | null),
  providerId: orUndefined(r["provider_id"] as string | null),
  failureReason: orUndefined(r["failure_reason"] as string | null),
  createdAt: r["created_at"] as string,
});

const toResponse = (r: Row): ResponseRecord => ({
  id: r["id"] as string,
  contactId: r["contact_id"] as string,
  messageId: orUndefined(r["message_id"] as string | null),
  receivedAt: r["received_at"] as string,
  body: r["body"] as string,
  classification: r["classification"] as ResponseClass,
  confidence: Number(r["confidence"]),
  nextAction: r["next_action"] as ResponseRecord["nextAction"],
  handled: fromDbBool(r["handled"]) ?? false,
  handledNote: orUndefined(r["handled_note"] as string | null),
});

/* --- Contacts ----------------------------------------------------------- */

export interface NewContact {
  pipeline: Pipeline;
  fullName: string;
  email?: string;
  title?: string;
  organisation?: string;
  country?: string;
  domain?: string;
  specialty?: Contact["specialty"];
  seniority: Contact["seniority"];
  tier: Contact["tier"];
  source: string;
  sourceUrl?: string;
  sourcedAt?: string;
  status: ContactStatus;
  disqualifiedReason?: string;
  dedupeKey: string;
  phone?: string;
  notes?: string;
}

export const contacts = (db: Db) => ({
  /**
   * Inserts, or leaves an existing contact alone.
   *
   * Re-importing a spreadsheet is normal and must be safe: the second import adds
   * the new rows and touches nothing else, because the existing row may already
   * carry a send history that the sheet knows nothing about.
   */
  upsert(input: NewContact): { contact: Contact; created: boolean } {
    const existing = this.byDedupeKey(input.dedupeKey);
    if (existing) return { contact: existing, created: false };

    const id = newId("contact");
    const at = nowIso();
    db.prepare(
      `INSERT INTO outreach_contacts
         (id, pipeline, full_name, email, title, organisation, country, domain, specialty,
          seniority, tier, source, source_url, sourced_at, status, disqualified_reason,
          dedupe_key, phone, notes, touch_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(
      id, input.pipeline, input.fullName, input.email ?? null, input.title ?? null,
      input.organisation ?? null, input.country ?? null, input.domain ?? null,
      input.specialty ?? null, input.seniority, input.tier, input.source,
      input.sourceUrl ?? null, input.sourcedAt ?? null, input.status,
      input.disqualifiedReason ?? null, input.dedupeKey, input.phone ?? null,
      input.notes ?? null, at, at,
    );
    return { contact: this.byId(id) as Contact, created: true };
  },

  byId(id: Id): Contact | undefined {
    const r = db.prepare(`SELECT * FROM outreach_contacts WHERE id = ?`).get(id) as Row | undefined;
    return r ? toContact(r) : undefined;
  },

  byDedupeKey(key: string): Contact | undefined {
    const r = db.prepare(`SELECT * FROM outreach_contacts WHERE dedupe_key = ?`).get(key) as Row | undefined;
    return r ? toContact(r) : undefined;
  },

  existingKeys(): string[] {
    const rows = db.prepare(`SELECT dedupe_key FROM outreach_contacts`).all() as Row[];
    return rows.map((r) => r["dedupe_key"] as string);
  },

  /** Qualified contacts with no message yet, best tier first. */
  readyForFirstContact(pipeline: Pipeline, limit: number): Contact[] {
    const rows = db
      .prepare(
        `SELECT c.* FROM outreach_contacts c
         WHERE c.pipeline = ? AND c.status = 'qualified' AND c.email IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM outreach_messages m WHERE m.contact_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM outreach_suppressions s WHERE s.email = c.email)
         ORDER BY c.tier ASC, c.created_at ASC
         LIMIT ?`,
      )
      .all(pipeline, limit) as Row[];
    return rows.map(toContact);
  },

  /** Contacted, unanswered, and carrying no message for the step they are due. */
  readyForFollowUp(pipeline: Pipeline, limit: number): Contact[] {
    const rows = db
      .prepare(
        `SELECT c.* FROM outreach_contacts c
         WHERE c.pipeline = ? AND c.status = 'contacted' AND c.touch_count BETWEEN 1 AND 2
           AND c.email IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM outreach_messages m
             WHERE m.contact_id = c.id AND m.step = c.touch_count
           )
           AND NOT EXISTS (SELECT 1 FROM outreach_suppressions s WHERE s.email = c.email)
         ORDER BY c.last_touch_at ASC
         LIMIT ?`,
      )
      .all(pipeline, limit) as Row[];
    return rows.map(toContact);
  },

  setStatus(id: Id, status: ContactStatus, extra: { outcome?: string; reason?: string } = {}): void {
    db.prepare(
      `UPDATE outreach_contacts
       SET status = ?, outcome = COALESCE(?, outcome),
           disqualified_reason = COALESCE(?, disqualified_reason), updated_at = ?
       WHERE id = ?`,
    ).run(status, extra.outcome ?? null, extra.reason ?? null, nowIso(), id);
  },

  recordTouch(id: Id, at: string): void {
    db.prepare(
      `UPDATE outreach_contacts
       SET touch_count = touch_count + 1,
           first_contacted_at = COALESCE(first_contacted_at, ?),
           last_touch_at = ?,
           status = CASE WHEN status IN ('qualified','queued') THEN 'contacted' ELSE status END,
           updated_at = ?
       WHERE id = ?`,
    ).run(at, at, nowIso(), id);
  },

  recordResponded(id: Id, at: string, status: ContactStatus, outcome?: string): void {
    db.prepare(
      `UPDATE outreach_contacts
       SET responded_at = COALESCE(responded_at, ?), status = ?, outcome = COALESCE(?, outcome), updated_at = ?
       WHERE id = ?`,
    ).run(at, status, outcome ?? null, nowIso(), id);
  },

  list(pipeline: Pipeline, status?: ContactStatus, limit = 100): Contact[] {
    const rows = status
      ? db.prepare(
          `SELECT * FROM outreach_contacts WHERE pipeline = ? AND status = ?
           ORDER BY tier ASC, created_at ASC LIMIT ?`,
        ).all(pipeline, status, limit) as Row[]
      : db.prepare(
          `SELECT * FROM outreach_contacts WHERE pipeline = ? ORDER BY tier ASC, created_at ASC LIMIT ?`,
        ).all(pipeline, limit) as Row[];
    return rows.map(toContact);
  },
});

/* --- Messages ----------------------------------------------------------- */

export const messages = (db: Db) => ({
  /**
   * Creates the draft for a step, or replaces the wording of one that has not been
   * approved yet. A regenerated draft always drops back to 'pending-approval': the
   * approval was given to the words a human read, not to the row.
   */
  upsertDraft(input: {
    contactId: Id;
    pipeline: Pipeline;
    step: Step;
    subject: string;
    bodyText: string;
    bodyHtml: string;
    scheduledFor?: string;
  }): QueuedMessage {
    const existing = this.forContactStep(input.contactId, input.step);
    const at = nowIso();

    if (existing) {
      if (existing.status === "sent") return existing;
      db.prepare(
        `UPDATE outreach_messages
         SET subject = ?, body_text = ?, body_html = ?, status = 'pending-approval',
             approved_by = NULL, approved_at = NULL, rejected_reason = NULL,
             scheduled_for = COALESCE(?, scheduled_for)
         WHERE id = ?`,
      ).run(input.subject, input.bodyText, input.bodyHtml, input.scheduledFor ?? null, existing.id);
      return this.byId(existing.id) as QueuedMessage;
    }

    const id = newId("outreachMessage");
    db.prepare(
      `INSERT INTO outreach_messages
         (id, contact_id, pipeline, step, subject, body_text, body_html, status, edited,
          scheduled_for, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending-approval', 0, ?, ?)`,
    ).run(
      id, input.contactId, input.pipeline, input.step, input.subject, input.bodyText,
      input.bodyHtml, input.scheduledFor ?? null, at,
    );
    return this.byId(id) as QueuedMessage;
  },

  byId(id: Id): QueuedMessage | undefined {
    const r = db.prepare(`SELECT * FROM outreach_messages WHERE id = ?`).get(id) as Row | undefined;
    return r ? toMessage(r) : undefined;
  },

  forContactStep(contactId: Id, step: Step): QueuedMessage | undefined {
    const r = db
      .prepare(`SELECT * FROM outreach_messages WHERE contact_id = ? AND step = ?`)
      .get(contactId, step) as Row | undefined;
    return r ? toMessage(r) : undefined;
  },

  byStatus(status: MessageStatus, pipeline?: Pipeline, limit = 100): QueuedMessage[] {
    const rows = pipeline
      ? db.prepare(
          `SELECT * FROM outreach_messages WHERE status = ? AND pipeline = ?
           ORDER BY created_at ASC LIMIT ?`,
        ).all(status, pipeline, limit) as Row[]
      : db.prepare(
          `SELECT * FROM outreach_messages WHERE status = ? ORDER BY created_at ASC LIMIT ?`,
        ).all(status, limit) as Row[];
    return rows.map(toMessage);
  },

  setStatus(
    id: Id,
    status: MessageStatus,
    extra: { approvedBy?: string; rejectedReason?: string; failureReason?: string } = {},
  ): void {
    db.prepare(
      `UPDATE outreach_messages
       SET status = ?,
           approved_by = COALESCE(?, approved_by),
           approved_at = CASE WHEN ? = 'approved' THEN ? ELSE approved_at END,
           rejected_reason = COALESCE(?, rejected_reason),
           failure_reason = COALESCE(?, failure_reason)
       WHERE id = ?`,
    ).run(
      status, extra.approvedBy ?? null, status, nowIso(),
      extra.rejectedReason ?? null, extra.failureReason ?? null, id,
    );
  },

  /** Records the edit and drops approval: edited words have not been approved. */
  edit(id: Id, input: { subject: string; bodyText: string; bodyHtml: string }): void {
    db.prepare(
      `UPDATE outreach_messages
       SET subject = ?, body_text = ?, body_html = ?, edited = 1,
           status = 'pending-approval', approved_by = NULL, approved_at = NULL
       WHERE id = ? AND status <> 'sent'`,
    ).run(input.subject, input.bodyText, input.bodyHtml, id);
  },

  markSent(id: Id, at: string, providerId?: string): void {
    db.prepare(
      `UPDATE outreach_messages SET status = 'sent', sent_at = ?, provider_id = ? WHERE id = ?`,
    ).run(at, providerId ?? null, id);
  },

  sentSince(pipeline: Pipeline, sinceIso: string): number {
    const r = db
      .prepare(
        `SELECT COUNT(*) AS n FROM outreach_messages
         WHERE pipeline = ? AND status = 'sent' AND sent_at >= ?`,
      )
      .get(pipeline, sinceIso) as Row;
    return Number(r["n"]);
  },

  sentSinceToDomain(pipeline: Pipeline, domain: string, sinceIso: string): number {
    const r = db
      .prepare(
        `SELECT COUNT(*) AS n FROM outreach_messages m
         JOIN outreach_contacts c ON c.id = m.contact_id
         WHERE m.pipeline = ? AND m.status = 'sent' AND m.sent_at >= ?
           AND lower(substr(c.email, instr(c.email, '@') + 1)) = ?`,
      )
      .get(pipeline, sinceIso, domain.toLowerCase()) as Row;
    return Number(r["n"]);
  },

  /** How many messages a human approved individually — the automation gate reads this. */
  manuallyApprovedCount(pipeline: Pipeline): number {
    const r = db
      .prepare(
        `SELECT COUNT(*) AS n FROM outreach_messages
         WHERE pipeline = ? AND approved_by IS NOT NULL AND approved_by <> 'system'`,
      )
      .get(pipeline) as Row;
    return Number(r["n"]);
  },
});

/* --- Responses ---------------------------------------------------------- */

export const responses = (db: Db) => ({
  record(input: Omit<ResponseRecord, "id" | "handled">): ResponseRecord {
    const id = newId("outreachResponse");
    db.prepare(
      `INSERT INTO outreach_responses
         (id, contact_id, message_id, received_at, body, classification, confidence, next_action, handled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    ).run(
      id, input.contactId, input.messageId ?? null, input.receivedAt, input.body,
      input.classification, input.confidence, input.nextAction,
    );
    return { ...input, id, handled: false };
  },

  forContact(contactId: Id): ResponseRecord[] {
    const rows = db
      .prepare(`SELECT * FROM outreach_responses WHERE contact_id = ? ORDER BY received_at ASC`)
      .all(contactId) as Row[];
    return rows.map(toResponse);
  },

  /** The work queue: replies a machine should not be trusted to answer alone. */
  needingHuman(limit = 50): ResponseRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM outreach_responses
         WHERE handled = 0 AND next_action IN ('human-review','schedule-call','send-materials','record-referral')
         ORDER BY received_at ASC LIMIT ?`,
      )
      .all(limit) as Row[];
    return rows.map(toResponse);
  },

  markHandled(id: Id, note?: string): void {
    db.prepare(`UPDATE outreach_responses SET handled = 1, handled_note = ? WHERE id = ?`)
      .run(note ?? null, id);
  },

  countByClass(pipeline: Pipeline, classification: ResponseClass): number {
    const r = db
      .prepare(
        `SELECT COUNT(*) AS n FROM outreach_responses r
         JOIN outreach_contacts c ON c.id = r.contact_id
         WHERE c.pipeline = ? AND r.classification = ?`,
      )
      .get(pipeline, classification) as Row;
    return Number(r["n"]);
  },
});

/* --- Suppression -------------------------------------------------------- */

export const suppressions = (db: Db) => ({
  add(email: string, reason: SuppressionReason, note?: string): void {
    db.prepare(
      `INSERT INTO outreach_suppressions (email, reason, note, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET reason = excluded.reason, note = excluded.note`,
    ).run(email.trim().toLowerCase(), reason, note ?? null, nowIso());
  },

  has(email: string | undefined): boolean {
    if (!email) return false;
    const r = db.prepare(`SELECT 1 AS x FROM outreach_suppressions WHERE email = ?`).get(email) as Row | undefined;
    return Boolean(r);
  },

  list(limit = 200): Suppression[] {
    const rows = db
      .prepare(`SELECT * FROM outreach_suppressions ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as Row[];
    return rows.map((r) => ({
      email: r["email"] as string,
      reason: r["reason"] as SuppressionReason,
      note: orUndefined(r["note"] as string | null),
      createdAt: r["created_at"] as string,
    }));
  },

  count(): number {
    const r = db.prepare(`SELECT COUNT(*) AS n FROM outreach_suppressions`).get() as Row;
    return Number(r["n"]);
  },
});

/* --- Facade ------------------------------------------------------------- */

export function createOutreachRepositories(db: Db) {
  return {
    db,
    contacts: contacts(db),
    messages: messages(db),
    responses: responses(db),
    suppressions: suppressions(db),

    /** Everything the funnel report needs, counted in the database. */
    funnelCounts(pipeline: Pipeline): FunnelCounts {
      const one = (sql: string, ...params: unknown[]): number =>
        Number((db.prepare(sql).get(...(params as never[])) as Row)["n"]);

      const conversations = one(
        `SELECT COUNT(DISTINCT r.contact_id) AS n FROM outreach_responses r
         JOIN outreach_contacts c ON c.id = r.contact_id
         WHERE c.pipeline = ? AND r.classification IN
           ('interested','meeting-requested','question','referral','not-now')`,
        pipeline,
      );

      return {
        imported: one(`SELECT COUNT(*) AS n FROM outreach_contacts WHERE pipeline = ?`, pipeline),
        qualified: one(
          `SELECT COUNT(*) AS n FROM outreach_contacts WHERE pipeline = ? AND status <> 'disqualified' AND status <> 'new'`,
          pipeline,
        ),
        contacted: one(
          `SELECT COUNT(*) AS n FROM outreach_contacts WHERE pipeline = ? AND touch_count > 0`,
          pipeline,
        ),
        responded: one(
          `SELECT COUNT(*) AS n FROM outreach_contacts WHERE pipeline = ? AND responded_at IS NOT NULL`,
          pipeline,
        ),
        conversations,
        converted: one(
          `SELECT COUNT(*) AS n FROM outreach_contacts WHERE pipeline = ? AND status = 'converted'`,
          pipeline,
        ),
        messagesSent: one(
          `SELECT COUNT(*) AS n FROM outreach_messages WHERE pipeline = ? AND status = 'sent'`,
          pipeline,
        ),
        bounced: responses(db).countByClass(pipeline, "bounce"),
        unsubscribed: responses(db).countByClass(pipeline, "unsubscribe"),
      };
    },

    /** Send-time context for one message, read fresh at the moment of sending. */
    sendContext(pipeline: Pipeline, email: string, now: Date) {
      const dayStart = new Date(now);
      dayStart.setUTCHours(0, 0, 0, 0);
      const since = dayStart.toISOString();
      return {
        suppressed: suppressions(db).has(email),
        sentToday: messages(db).sentSince(pipeline, since),
        sentTodayToDomain: messages(db).sentSinceToDomain(pipeline, emailDomain(email), since),
        now,
      };
    },
  };
}

export type OutreachRepositories = ReturnType<typeof createOutreachRepositories>;
