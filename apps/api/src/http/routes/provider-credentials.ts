/**
 * Bring your own key.
 *
 * A customer supplies their own Anthropic or OpenAI credential; their
 * evaluations run on it, billed to their vendor account. That removes the
 * one hard blocker on running the agents — somebody has to pay for
 * inference — and it is what an enterprise buyer tends to want anyway: their
 * data, their key, their bill, revocable by them without asking us.
 *
 * THREE RULES THESE ROUTES KEEP.
 *
 * 1. THE KEY IS NEVER READ BACK. No route returns it, to anyone, ever. The
 *    response to setting a key is a provider, a model and four characters.
 *    A customer who loses their key gets a new one from their vendor; a
 *    product that can show it to them is a product that can leak it.
 *
 * 2. THE KEY IS NEVER LOGGED. Not in an audit record, not in an error, not
 *    in a request log. The audit row says a credential was set, for which
 *    provider, by whom.
 *
 * 3. A KEY THAT CANNOT BE STORED SAFELY IS NOT STORED. With no encryption
 *    key configured these routes refuse with 503 rather than writing a
 *    customer's credential somewhere anyone with database access can read.
 */

import {
  deleteProviderCredential,
  listProviderCredentials,
  setProviderCredential,
  type ProviderName,
} from "../../db/provider-credentials.ts";
import { auditFromPrincipal } from "../../db/repositories.ts";
import { BadRequest, NotFound, ValidationFailed } from "../../lib/errors.ts";
import { createKeyRing, type KeyRing } from "../../lib/secret-box.ts";
import { obj, str, tryParse } from "../../lib/validate.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import { readJsonBody, type Router } from "../router.ts";
import type { Deps } from "../deps.ts";

const PROVIDERS: readonly ProviderName[] = ["anthropic", "openai"];

/**
 * What a provider key looks like, loosely.
 *
 * Deliberately not a precise pattern per vendor. A format check that is
 * stricter than the vendor's own rejects a valid key the day they change it,
 * and the real test — does it work — happens on the first call. This only
 * catches an empty box, a pasted sentence, or a key with a newline in it
 * that would otherwise fail confusingly much later.
 */
const KEY_SHAPE = /^[\x21-\x7e]{20,400}$/;

const setBody = obj({
  provider: str({ min: 1, max: 20 }),
  model: str({ min: 1, max: 120 }),
  apiKey: str({ min: 1, max: 400 }),
});

/** Built once per process. Absent means the feature is off, not broken. */
function ringOrNull(deps: Deps): KeyRing | null {
  const entries = deps.config.ai.credentialEncryptionKeys;
  if (entries.length === 0) return null;
  return createKeyRing(entries);
}

export function registerProviderCredentialRoutes(router: Router, deps: Deps): void {
  const ring = ringOrNull(deps);

  router.get("/v1/provider-credentials", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "provider:read");
    const credentials = await deps.db.withOrg(p.organizationId, (tx) => listProviderCredentials(tx));
    sendData(ctx.res, 200, {
      credentials,
      // Said plainly so an interface can explain itself rather than showing a
      // form that will fail.
      bringYourOwnKey: ring === null ? "unavailable" : "available",
      supportedProviders: PROVIDERS,
      notice:
        "A stored key is never returned by this API. Replace it if you need to change it; " +
        "there is no way to read it back.",
    });
  });

  router.put("/v1/provider-credentials", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "provider:manage");

    if (ring === null) {
      // 503 rather than 500: the service is working, this capability is off.
      ctx.res.statusCode = 503;
      ctx.res.setHeader("content-type", "application/json; charset=utf-8");
      ctx.res.end(
        JSON.stringify({
          error: {
            code: "byok_unavailable",
            message:
              "This deployment has no credential encryption key, so it will not store a provider key. " +
              "Set CREDENTIAL_ENCRYPTION_KEYS and restart.",
          },
        }),
      );
      return;
    }

    const parsed = tryParse(setBody, await readJsonBody(ctx.req));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);

    const provider = parsed.value.provider.toLowerCase() as ProviderName;
    if (!PROVIDERS.includes(provider)) {
      throw new BadRequest(`Provider must be one of ${PROVIDERS.join(", ")}.`);
    }

    const apiKey = parsed.value.apiKey.trim();
    if (!KEY_SHAPE.test(apiKey)) {
      // The message describes the shape, never echoes what was sent — an
      // error that quotes the input is an error that logs the key.
      throw new BadRequest(
        "That does not look like an API key: it must be 20 to 400 printable characters with no spaces.",
      );
    }

    const summary = await deps.db.withOrg(p.organizationId, async (tx) => {
      const stored = await setProviderCredential(
        tx,
        {
          organizationId: p.organizationId,
          provider,
          model: parsed.value.model.trim(),
          apiKey,
          createdByUserId: p.userId,
        },
        ring,
      );
      await auditFromPrincipal(tx, p, {
        action: "provider.credential.set",
        targetType: "provider_credential",
        targetId: null,
        outcome: "allowed",
        // Provider, model and four characters. Never the key.
        metadata: { provider, model: stored.model, lastFour: stored.lastFour },
      });
      return stored;
    });

    sendData(ctx.res, 200, {
      credential: summary,
      notice: "Stored. This key cannot be read back from the API; replace it to change it.",
    });
  });

  router.del("/v1/provider-credentials/:provider", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "provider:manage");
    const provider = String(ctx.params["provider"] ?? "").toLowerCase() as ProviderName;
    if (!PROVIDERS.includes(provider)) throw new NotFound("No credential for that provider.");

    const removed = await deps.db.withOrg(p.organizationId, async (tx) => {
      const ok = await deleteProviderCredential(tx, provider);
      await auditFromPrincipal(tx, p, {
        action: "provider.credential.delete",
        targetType: "provider_credential",
        targetId: null,
        outcome: ok ? "allowed" : "denied",
        reason: ok ? null : "No credential for that provider.",
        metadata: { provider },
      });
      return ok;
    });

    if (!removed) throw new NotFound("No credential for that provider.");
    sendData(ctx.res, 200, {
      removed: true,
      provider,
      notice: "Evaluations for this organization will not run until a credential is configured again.",
    });
  });
}
