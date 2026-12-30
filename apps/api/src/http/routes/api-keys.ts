import { newApiKey } from "../../auth/tokens.ts";
import { auditFromPrincipal, createApiKey, listApiKeys, revokeApiKey } from "../../db/repositories.ts";
import { BadRequest, NotFound, ValidationFailed } from "../../lib/errors.ts";
import { arr, obj, str, tryParse, uuid, withDefault } from "../../lib/validate.ts";
import { defaultRegistry } from "../../agents/index.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import { readJsonBody, type Router } from "../router.ts";
import type { Deps } from "../deps.ts";

const createBody = obj({
  name: str({ min: 1, max: 120 }),
  /**
   * Agent ids this key may run. Omitted or empty means every agent, which is
   * what every key was before this existed.
   */
  agents: withDefault(arr(str({ min: 1, max: 60 }), { max: 50 }), []),
});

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

    /*
     * A scope naming an agent that does not exist is refused rather than
     * stored. The alternative is a key that looks configured, is accepted at
     * submission, and runs nothing — the failure would surface as an empty
     * report hours later, with nothing to point at.
     */
    const known = new Set(defaultRegistry().ids());
    const requested = parsed.value.agents ?? [];
    const unknown = requested.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new BadRequest(
        `No such agent: ${unknown.join(", ")}. Known agents are ${[...known].sort().join(", ")}.`,
      );
    }
    const agentScope = requested.length > 0 ? [...new Set(requested)] : null;

    const generated = newApiKey(deps.config.isProduction ? "live" : "test");
    const row = await deps.db.withOrg(p.organizationId, async (tx) => {
      const created = await createApiKey(tx, {
        name: parsed.value.name,
        prefix: generated.prefix,
        tokenHash: generated.tokenHash,
        createdBy: p.userId,
        agentScope,
      });
      await auditFromPrincipal(tx, p, {
        action: "apikey.create",
        targetType: "api_key",
        targetId: created.id,
        outcome: "allowed",
        metadata: { prefix: created.prefix, agents: agentScope ? agentScope.join(",") : "all" },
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
