import type { Deps } from "../deps.ts";
import { readJsonBody, type Router } from "../router.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import { Forbidden, ValidationFailed } from "../../lib/errors.ts";
import { obj, oneOf, str, tryParse, uuid } from "../../lib/validate.ts";
import {
  addMember,
  changeMemberRole,
  listMembers,
  organizationDetail,
  removeMember,
  ROLE_KEYS,
} from "../../db/members.ts";
import { formatMillicents } from "../../lib/money.ts";

const readBody = (ctx: { req: unknown }): Promise<unknown> => readJsonBody(ctx.req as never);

/**
 * The organization and the people in it.
 *
 * An organization could be created and could sign people in, and there was no
 * way to see who was in it or remove them. A customer whose clinical lead left
 * had to ask us to run SQL, which is not a support process — it is a standing
 * invitation to make a mistake in someone else's database.
 *
 * Three decisions worth stating.
 *
 * **Every change needs a signed-in person, not an API key.** A leaked key that
 * can add a member can grant itself a permanent second way in, outliving the
 * revocation of the key. Reading the member list is fine for a key; changing it
 * is not.
 *
 * **There is no invitation endpoint.** An invitation needs a token and an
 * email, and this deployment sends no email. An `/invite` route would create a
 * row nobody could ever act on, and a customer would reasonably believe the
 * person had been emailed. So the person registers first and is then added, and
 * the error message when they have not says exactly that.
 *
 * **The last-owner rule is not checked here.** It is a trigger in migration
 * 019. This layer only turns its refusal into something a customer can act on,
 * so the guarantee holds for a future admin tool and for a psql session during
 * an incident as well as for this route.
 */
export function registerMemberRoutes(router: Router, deps: Deps): void {
  /** Member changes need a person. See the note above. */
  function managingUser(ctx: { principal?: unknown }): { organizationId: string; userId: string } {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "organization:manage") as {
      organizationId: string;
      userId: string | null;
    };
    if (p.userId === null) {
      throw new Forbidden(
        "Changing who is in an organization needs a signed-in person. An API key identifies a " +
          "service, and a key that can add members can grant itself a second way in that outlives " +
          "revoking the key.",
      );
    }
    return { organizationId: p.organizationId, userId: p.userId };
  }

  /* ------------------------------------------------- the organization -- */

  router.get("/v1/organization", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "organization:read");
    const detail = await deps.db.withOrg(p.organizationId, (tx) => organizationDetail(tx));

    const limit = detail.dailySpendLimitMillicents;
    sendData(ctx.res, 200, {
      organization: {
        ...detail,
        dailySpendLimit: limit === null ? null : formatMillicents(limit),
        dailySpendLimitSource: limit === null ? "deployment-default" : "organization",
        retentionDaysSource: detail.retentionDays === null ? "deployment-default" : "organization",
      },
      note:
        "Read-only over the API. The spend ceiling and the retention period are held where the " +
        "organization being limited cannot change them: a party that can raise its own ceiling " +
        "does not have one. Ask us to change either.",
    });
  });

  /* ------------------------------------------------------- the people -- */

  router.get("/v1/members", async (ctx) => {
    // Readable by an API key: a service that lists members learns nothing it
    // could not learn from the audit log, and a dashboard needs it.
    const p = requirePermission(requirePrincipal(ctx.principal as never), "organization:read");
    const members = await deps.db.withOrg(p.organizationId, (tx) => listMembers(tx));
    sendData(ctx.res, 200, {
      members,
      roles: ROLE_KEYS.map((key) => ({
        key,
        canManageOrganization: key === "owner",
      })),
      note:
        "Owners are listed first. Only an owner can change this list, and an organization must " +
        "always keep at least one.",
    });
  });

  const addBody = obj({
    email: str({ min: 3, max: 320 }),
    roleKey: oneOf(ROLE_KEYS),
  });

  router.post("/v1/members", async (ctx) => {
    const acting = managingUser(ctx);
    const parsed = tryParse(addBody, await readBody(ctx));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);

    const membershipId = await deps.db.withOrg(acting.organizationId, (tx) =>
      addMember(tx, parsed.value.email, parsed.value.roleKey),
    );
    const members = await deps.db.withOrg(acting.organizationId, (tx) => listMembers(tx));

    sendData(ctx.res, 201, {
      membershipId,
      members,
      note:
        "No email was sent. Harmony Verify sends none, so tell the person yourself that they now " +
        "have access.",
    });
  });

  const roleBody = obj({ roleKey: oneOf(ROLE_KEYS) });

  router.put("/v1/members/:userId/role", async (ctx) => {
    const acting = managingUser(ctx);
    const target = tryParse(uuid(), ctx.params["userId"]);
    if (!target.ok) throw new ValidationFailed([{ path: "userId", message: "Not a valid id." }]);

    const parsed = tryParse(roleBody, await readBody(ctx));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);

    const member = await deps.db.withOrg(acting.organizationId, (tx) =>
      changeMemberRole(tx, target.value, parsed.value.roleKey),
    );

    sendData(ctx.res, 200, {
      member,
      // Stepping down is allowed when somebody else can take over; the trigger
      // refuses it when nobody can, so this needs no rule of its own.
      note:
        target.value === acting.userId && parsed.value.roleKey !== "owner"
          ? "You changed your own role. You no longer hold organization:manage and cannot change it back yourself."
          : "Role changed.",
    });
  });

  router.del("/v1/members/:userId", async (ctx) => {
    const acting = managingUser(ctx);
    const target = tryParse(uuid(), ctx.params["userId"]);
    if (!target.ok) throw new ValidationFailed([{ path: "userId", message: "Not a valid id." }]);

    await deps.db.withOrg(acting.organizationId, (tx) => removeMember(tx, target.value));

    sendData(ctx.res, 200, {
      removed: target.value,
      note:
        "Their membership is gone and they can no longer reach this organization's data. Their " +
        "account still exists, because it may belong to another organization, and any evaluation " +
        "they submitted stays on the record: removing a person must not quietly remove the audit " +
        "trail of what they did.",
    });
  });
}
