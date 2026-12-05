import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Db } from "@harmony/database";
import { canonicalJson } from "@harmony/shared";
import type { EvaluationRecord } from "./types.js";

const GENESIS = "0".repeat(64);
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const id = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 24)}`;

export const newEvaluationId = (): string => id("evl");

/* --- Tenants and API keys ------------------------------------------------ */

export interface Tenant {
  id: string;
  name: string;
}

export interface Caller {
  tenantId: string;
  keyId: string;
}

export function createTenant(db: Db, name: string): Tenant {
  const tenant = { id: id("ten"), name };
  db.prepare("INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)").run(tenant.id, name, new Date().toISOString());
  return tenant;
}

/**
 * Issues an API key. The plaintext is returned once and never stored: the database
 * holds only its SHA-256, so a leaked database does not leak working keys.
 */
export function createApiKey(db: Db, tenantId: string, label: string): { keyId: string; apiKey: string } {
  const keyId = id("key");
  const apiKey = `hv_${randomBytes(32).toString("base64url")}`;
  db.prepare("INSERT INTO api_keys (id, tenant_id, label, key_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(
    keyId,
    tenantId,
    label,
    sha256(apiKey),
    new Date().toISOString(),
  );
  return { keyId, apiKey };
}

export function revokeApiKey(db: Db, keyId: string): void {
  db.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(new Date().toISOString(), keyId);
}

/** Null for unknown or revoked keys. Lookup is by hash, so timing reveals nothing useful. */
export function authenticateApiKey(db: Db, apiKey: string): Caller | null {
  if (!apiKey.startsWith("hv_")) return null;
  const row = db
    .prepare("SELECT id, tenant_id FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL")
    .get(sha256(apiKey)) as { id: string; tenant_id: string } | undefined;
  return row ? { tenantId: row.tenant_id, keyId: row.id } : null;
}

/* --- Evaluations --------------------------------------------------------- */

export function saveEvaluation(db: Db, record: EvaluationRecord): void {
  db.prepare(
    `INSERT INTO evaluations (id, tenant_id, status, rubric_id, rubric_version, output_sha256, record, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.id,
    record.tenantId,
    record.status,
    record.provenance.rubric.id,
    record.provenance.rubric.version,
    record.provenance.outputSha256,
    JSON.stringify(record),
    record.createdAt,
  );
}

/** Tenant-scoped: another tenant's evaluation is indistinguishable from a missing one. */
export function getEvaluation(db: Db, tenantId: string, evaluationId: string): EvaluationRecord | null {
  const row = db
    .prepare("SELECT record FROM evaluations WHERE id = ? AND tenant_id = ?")
    .get(evaluationId, tenantId) as { record: string } | undefined;
  return row ? (JSON.parse(row.record) as EvaluationRecord) : null;
}

/* --- Audit --------------------------------------------------------------- */

export interface AuditEvent {
  seq: number;
  tenantId: string;
  evaluationId: string;
  event: string;
  data: Record<string, unknown>;
  at: string;
  prevHash: string;
  hash: string;
}

function hashEntry(e: Omit<AuditEvent, "seq" | "hash">): string {
  return sha256(
    canonicalJson({ prevHash: e.prevHash, tenantId: e.tenantId, evaluationId: e.evaluationId, event: e.event, data: e.data, at: e.at }),
  );
}

/**
 * Appends one event. Never pass customer content or model text in `data`: the audit
 * trail records what happened and to which record, not what the record says.
 */
export function appendAudit(db: Db, tenantId: string, evaluationId: string, event: string, data: Record<string, unknown> = {}): void {
  const last = db.prepare("SELECT hash FROM evaluation_audit ORDER BY seq DESC LIMIT 1").get() as { hash: string } | undefined;
  const entry = { tenantId, evaluationId, event, data, at: new Date().toISOString(), prevHash: last?.hash ?? GENESIS };
  db.prepare(
    "INSERT INTO evaluation_audit (tenant_id, evaluation_id, event, data, at, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(entry.tenantId, entry.evaluationId, entry.event, JSON.stringify(entry.data), entry.at, entry.prevHash, hashEntry(entry));
}

export function auditTrail(db: Db, tenantId: string, evaluationId: string): AuditEvent[] {
  const rows = db
    .prepare("SELECT * FROM evaluation_audit WHERE tenant_id = ? AND evaluation_id = ? ORDER BY seq ASC")
    .all(tenantId, evaluationId) as Record<string, unknown>[];
  return rows.map(toAuditEvent);
}

/** Recomputes the whole chain. Returns the first broken sequence number, or null if intact. */
export function verifyAuditChain(db: Db): { ok: true } | { ok: false; brokenAt: number } {
  const rows = db.prepare("SELECT * FROM evaluation_audit ORDER BY seq ASC").all() as Record<string, unknown>[];
  let prev = GENESIS;
  for (const row of rows) {
    const e = toAuditEvent(row);
    if (e.prevHash !== prev || hashEntry(e) !== e.hash) return { ok: false, brokenAt: e.seq };
    prev = e.hash;
  }
  return { ok: true };
}

function toAuditEvent(r: Record<string, unknown>): AuditEvent {
  return {
    seq: Number(r["seq"]),
    tenantId: String(r["tenant_id"]),
    evaluationId: String(r["evaluation_id"]),
    event: String(r["event"]),
    data: JSON.parse(String(r["data"])) as Record<string, unknown>,
    at: String(r["at"]),
    prevHash: String(r["prev_hash"]),
    hash: String(r["hash"]),
  };
}
