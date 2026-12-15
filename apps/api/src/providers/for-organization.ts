/**
 * Which provider an organization's work runs on.
 *
 * Extracted from the job worker so the conversational route resolves a
 * customer's key through exactly the same code. Two copies of this would be
 * the worst kind of duplication to have: one of them would eventually keep
 * using a revoked key, or stop honouring the binding to the organization, and
 * nothing would look wrong until it was spending the wrong account's money.
 */

import type { Config } from "../config.ts";
import type { Db } from "../db/pool.ts";
import type { Logger } from "../lib/log.ts";
import {
  listProviderCredentials,
  touchProviderCredential,
  usableCredential,
} from "../db/provider-credentials.ts";
import { createKeyRing, type KeyRing } from "../lib/secret-box.ts";
import { createProviderForCredential, withResilience, type CompletionProvider } from "./index.ts";

export type ResolvedProvider =
  /** The deployment's own provider. Null when it has none configured. */
  | { kind: "platform"; provider: CompletionProvider | null }
  /** The organization's own key. */
  | { kind: "byok"; provider: CompletionProvider }
  /**
   * A credential is stored and will not open. Deliberately distinct from
   * having none: the customer asked for their account, so falling back to
   * anyone else's would succeed at the wrong thing.
   */
  | { kind: "unusable"; providerName: string };

export interface ResolverDeps {
  db: Db;
  config: Config;
  log: Logger;
  /** The process-wide provider, already wrapped. Null if none is configured. */
  platform: CompletionProvider | null;
  /** Resilience budget for a per-organization provider. */
  overallTimeoutMs: number;
}

/**
 * Builds the resolver. The ring is built once; the credential is read per
 * call, because a cache would keep spending a key the customer had revoked.
 */
export function createProviderResolver(
  deps: ResolverDeps,
): (organizationId: string) => Promise<ResolvedProvider> {
  const ring: KeyRing | null =
    deps.config.ai.credentialEncryptionKeys.length > 0
      ? createKeyRing(deps.config.ai.credentialEncryptionKeys)
      : null;

  return async function providerFor(organizationId: string): Promise<ResolvedProvider> {
    if (ring === null) return { kind: "platform", provider: deps.platform };

    const found = await deps.db.withOrg(organizationId, async (tx) => {
      const stored = await listProviderCredentials(tx);
      if (stored.length === 0) return null;

      // If they have a key for the provider this deployment is configured
      // for, that is the one they meant. Otherwise take the only one they
      // have — `stored` is ordered by provider, so two keys resolve the same
      // way every time rather than alternating between them.
      const preferred = stored.find((c) => c.provider === deps.config.ai.provider) ?? stored[0];
      if (!preferred) return null;

      let usable;
      try {
        usable = await usableCredential(tx, organizationId, preferred.provider, ring);
      } catch {
        return { unusable: preferred.provider };
      }
      if (!usable) return null;

      await touchProviderCredential(tx, preferred.provider);
      return usable;
    });

    if (!found) return { kind: "platform", provider: deps.platform };
    if ("unusable" in found) return { kind: "unusable", providerName: found.unusable };

    return {
      kind: "byok",
      provider: withResilience(createProviderForCredential(found, deps.config), {
        timeoutMs: deps.config.ai.timeoutMs,
        maxAttempts: deps.config.ai.maxAttempts,
        log: deps.log,
        overallTimeoutMs: deps.overallTimeoutMs,
      }),
    };
  };
}
