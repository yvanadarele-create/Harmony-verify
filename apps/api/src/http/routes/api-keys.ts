import { newApiKey } from "../../auth/tokens.ts";
import { auditFromPrincipal, createApiKey, listApiKeys, revokeApiKey } from "../../db/repositories.ts";
import { NotFound, ValidationFailed } from "../../lib/errors.ts";
import { obj, str, tryParse, uuid } from "../../lib/validate.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import { readJsonBody, type Router } from "../router.ts";
import type { Deps } from "../deps.ts";

const createBody = obj({ name: str({ min: 1, max: 120 }) });

export function registerApiKeyRoutes(router: Router, deps: Deps): void {
  router.get("/v1/api-keys", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "apikey:read");
    const keys = await deps.db.withOrg(p.organizationId, (tx) => listApiKeys(tx));
    sendData(ctx.res, 200, { apiKeys: keys });
  });

  router.post("/v1/api-keys", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "apikey:manage");
    const parsed = tryParse(createBody, await readJsonBody(ctx.req));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);

    const generated = newApiKey(deps.config.isProduction ? "live" : "test");
    const row = await deps.db.withOrg(p.organizationId, async (tx) => {
      const created = await createApiKey(tx, {
        name: parsed.value.name,
        prefix: generated.prefix,
        tokenHash: generated.tokenHash,
        createdBy: p.userId,
      });
      await auditFromPrincipal(tx, p, {
        action: "apikey.create",
        targetType: "api_key",
        targetId: created.id,
        outcome: "allowed",
        metadata: { prefix: created.prefix },
      });
      return created;
    });

    // The only time the secret is ever returned. It is not stored and cannot
    // be shown again, which the message says plainly rather than implying.
    sendData(ctx.res, 201, {
      apiKey: row,
      secret: generated.token,
      notice: "This is the only time the key is shown. Store it now; it cannot be retrieved later.",
    });
  });

  router.del("/v1/api-keys/:id", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "apikey:manage");
    const parsed = tryParse(uuid(), ctx.params["id"]);
    if (!parsed.ok) throw new NotFound("No API key with that id.");

    const revoked = await deps.db.withOrg(p.organizationId, async (tx) => {
      const ok = await revokeApiKey(tx, parsed.value);
      await auditFromPrincipal(tx, p, {
        action: "apikey.revoke",
        targetType: "api_key",
        targetId: parsed.value,
        outcome: ok ? "allowed" : "denied",
        reason: ok ? null : "No such key, or already revoked.",
      });
      return ok;
    });

    // Row-level security means a key belonging to another organization is
    // simply not there, so this is a 404 and not a 403.
    if (!revoked) throw new NotFound("No active API key with that id.");
    sendData(ctx.res, 200, { revoked: true, id: parsed.value });
  });
}
