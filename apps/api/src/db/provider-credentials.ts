/**
 * A customer's own model-provider credential.
 *
 * The plaintext key lives in exactly two places in this process: the request
 * body that set it, and the moment it is handed to a provider adapter. It is
 * never held on a long-lived object, never returned by a route, and never
 * written to a log. Everything else in the system sees a provider name, a
 * model, and four characters.
 *
 * Reads go through `withOrg`, so row-level security scopes them. The owner id
 * is also passed to the cipher as additional authenticated data, so a row
 * reached outside its tenant fails to open rather than decrypting.
 */

import type { OrgScope } from "./pool.ts";
import { open, seal, lastFour, type KeyRing } from "../lib/secret-box.ts";

export type ProviderName = "anthropic" | "openai";

/** What a route may return. Deliberately has no field that could carry the key. */
export interface ProviderCredentialSummary {
  readonly provider: ProviderName;
  readonly model: string;
  readonly lastFour: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastUsedAt: string | null;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

const summarise = (r: Record<string, unknown>): ProviderCredentialSummary => ({
  provider: r["provider"] as ProviderName,
  model: r["model"] as string,
  lastFour: r["last_four"] as string,
  createdAt: iso(r["created_at"]),
  updatedAt: iso(r["updated_at"]),
  lastUsedAt: r["last_used_at"] ? iso(r["last_used_at"]) : null,
});

/** Everything this organization has configured. Never the keys themselves. */
export async function listProviderCredentials(tx: OrgScope): Promise<ProviderCredentialSummary[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT provider, model, last_four, created_at, updated_at, last_used_at
       FROM organization_provider_credentials
      ORDER BY provider`,
  );
  return rows.map(summarise);
}

export interface SetCredentialInput {
  readonly organizationId: string;
  readonly provider: ProviderName;
  readonly model: string;
  readonly apiKey: string;
  readonly createdByUserId: string | null;
}

/**
 * Stores or replaces this organization's credential for one provider.
 *
 * An upsert rather than insert-then-update, so there is never a window where
 * an organization has two credentials for one provider and the call site has
 * to decide which is live.
 */
export async function setProviderCredential(
  tx: OrgScope,
  input: SetCredentialInput,
  ring: KeyRing,
): Promise<ProviderCredentialSummary> {
  const sealed = seal(input.apiKey, input.organizationId, ring);
  const { rows } = await tx.query<Record<string, unknown>>(
    `INSERT INTO organization_provider_credentials
       (organization_id, provider, model, ciphertext, iv, auth_tag, key_version, last_four, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (organization_id, provider) DO UPDATE
        SET model       = EXCLUDED.model,
            ciphertext  = EXCLUDED.ciphertext,
            iv          = EXCLUDED.iv,
            auth_tag    = EXCLUDED.auth_tag,
            key_version = EXCLUDED.key_version,
            last_four   = EXCLUDED.last_four,
            updated_at  = now(),
            -- Replacing the key makes the old usage stamp meaningless: this
            -- is a different credential that has never been used.
            last_used_at = NULL
     RETURNING provider, model, last_four, created_at, updated_at, last_used_at`,
    [
      input.organizationId, input.provider, input.model,
      sealed.ciphertext, sealed.iv, sealed.authTag, sealed.keyVersion,
      lastFour(input.apiKey), input.createdByUserId,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error("The credential was not stored.");
  return summarise(row);
}

export async function deleteProviderCredential(tx: OrgScope, provider: ProviderName): Promise<boolean> {
  const { rowCount } = await tx.query(
    `DELETE FROM organization_provider_credentials WHERE provider = $1`,
    [provider],
  );
  return (rowCount ?? 0) > 0;
}

export interface UsableCredential {
  readonly provider: ProviderName;
  readonly model: string;
  /** The plaintext. Hand it to an adapter and let it go out of scope. */
  readonly apiKey: string;
}

/**
 * The credential to run this organization's work with, decrypted.
 *
 * `organizationId` is taken as an argument rather than read from the row on
 * purpose. It is what the cipher is asked to authenticate, so it must be the
 * id the *caller* believes it is working for. Reading it from the row would
 * make the binding circular and check nothing: a row moved between tenants
 * would carry its own id along and open happily.
 */
export async function usableCredential(
  tx: OrgScope,
  organizationId: string,
  provider: ProviderName,
  ring: KeyRing,
): Promise<UsableCredential | null> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT provider, model, ciphertext, iv, auth_tag, key_version
       FROM organization_provider_credentials
      WHERE provider = $1`,
    [provider],
  );
  const row = rows[0];
  if (!row) return null;

  const apiKey = open(
    {
      ciphertext: row["ciphertext"] as Buffer,
      iv: row["iv"] as Buffer,
      authTag: row["auth_tag"] as Buffer,
      keyVersion: row["key_version"] as number,
    },
    organizationId,
    ring,
  );

  return { provider: row["provider"] as ProviderName, model: row["model"] as string, apiKey };
}

/** Stamped after a credential is actually used, so an unused key is visible as one. */
export async function touchProviderCredential(tx: OrgScope, provider: ProviderName): Promise<void> {
  await tx.query(
    `UPDATE organization_provider_credentials SET last_used_at = now() WHERE provider = $1`,
    [provider],
  );
}
