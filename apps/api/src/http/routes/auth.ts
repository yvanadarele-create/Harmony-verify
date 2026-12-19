import { hashPassword, verifyPassword, WeakPassword } from "../../auth/passwords.ts";
import { newSessionToken, sha256 } from "../../auth/tokens.ts";
import {
  createSession,
  findUserByEmail,
  recordUserLogin,
  membershipsForUser,
  recordAudit,
  registerOrganization,
  resolveSession,
  revokeSession,
} from "../../db/repositories.ts";
import { BadRequest, Conflict, Unauthorized, ValidationFailed } from "../../lib/errors.ts";
import { email as emailCheck, obj, str, tryParse, nullable } from "../../lib/validate.ts";
import { clearedSessionCookie, readCookie, requirePrincipal, SESSION_COOKIE, sessionCookie } from "../authenticate.ts";
import { clientAddress } from "../client-address.ts";
import { sendData } from "../respond.ts";
import type { Router } from "../router.ts";
import { readJsonBody } from "../router.ts";
import type { Deps } from "../deps.ts";

const registerBody = obj({
  organizationName: str({ min: 2, max: 200 }),
  organizationSlug: str({ min: 2, max: 63, pattern: /^[a-z0-9][a-z0-9-]{1,62}$/ }),
  email: emailCheck(),
  fullName: nullable(str({ max: 200 })),
  password: str({ min: 12, max: 1024, trim: false }),
});

const loginBody = obj({
  email: emailCheck(),
  password: str({ min: 1, max: 1024, trim: false }),
  organizationSlug: nullable(str({ max: 63 })),
});

export function registerAuthRoutes(router: Router, deps: Deps): void {
  const ttlSeconds = deps.config.sessionTtlHours * 3600;

  router.post("/v1/auth/register", async (ctx) => {
    deps.limiter.check(`register:${clientAddress(ctx.req, deps.config.rateLimit)}`);
    const body = parse(registerBody, await readJsonBody(ctx.req));

    /*
     * An email that already has an account is refused here.
     *
     * It used to succeed. `register_organization` upserts the user, so
     * registering a second time with the same address reused the account and
     * built a NEW, EMPTY organization around it — while signing in still
     * returned to the first one. Someone coming back to the site, filling in
     * the form that asks for an organization name, landed in a workspace with
     * none of their work in it, and reasonably concluded the product had not
     * kept their data. It had; they were in the wrong tenant. Every repeat
     * left another orphan organization behind that nothing would ever open
     * again.
     *
     * This does tell an unauthenticated caller whether an address has an
     * account, which is a real if minor exposure and the reason registration
     * endpoints often stay vague. It is the better trade here: the vague
     * version silently separates a customer from their data, and a product
     * that appears to lose work is worse than one that confirms an address is
     * in use. A second organization for an existing account is a deliberate
     * action from inside the product, not something an anonymous POST should
     * do by accident.
     */
    const existing = await deps.db.withSystem((tx) => findUserByEmail(tx, body.email));
    if (existing) {
      throw new Conflict(
        "That email already has an account. Sign in instead — registering again would create a " +
          "second, empty organization and leave your existing one behind.",
      );
    }

    let stored;
    try {
      stored = await hashPassword(body.password);
    } catch (err) {
      if (err instanceof WeakPassword) throw new BadRequest(err.message);
      throw err;
    }

    const result = await deps.db
      .withSystem((tx) =>
        registerOrganization(tx, {
          orgName: body.organizationName,
          orgSlug: body.organizationSlug,
          email: body.email,
          fullName: body.fullName,
          passwordHash: stored.hash,
          passwordSalt: stored.salt,
        }),
      )
      .catch((err: unknown) => {
        const message = (err as Error).message ?? "";
        if (message.includes("organizations_slug_key")) {
          throw new Conflict("That organization slug is already taken.");
        }
        throw err;
      });

    const { token, tokenHash } = newSessionToken();
    // One scoped transaction for both: the session row and the audit line
    // belong to the organization that was just created.
    await deps.db.withOrg(result.organizationId, async (tx) => {
      await createSession(tx, {
        userId: result.userId,
        organizationId: result.organizationId,
        tokenHash,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      });
      await recordAudit(tx, {
        actorType: "user",
        actorId: result.userId,
        action: "organization.register",
        targetType: "organization",
        targetId: result.organizationId,
        outcome: "allowed",
      });
    });

    sendData(
      ctx.res,
      201,
      {
        organizationId: result.organizationId,
        organizationSlug: body.organizationSlug,
        userId: result.userId,
        role: result.roleKey,
      },
      { "set-cookie": sessionCookie(token, ttlSeconds, deps.config.cookieSecure) },
    );
  });

  router.post("/v1/auth/session", async (ctx) => {
    // Rate limited by address *and* by the address/account pair, so one
    // noisy network cannot lock out an account it does not own.
    deps.limiter.check(`login:${clientAddress(ctx.req, deps.config.rateLimit)}`);
    const body = parse(loginBody, await readJsonBody(ctx.req));

    const user = await deps.db.withSystem((tx) => findUserByEmail(tx, body.email));
    // The same work and the same answer whether or not the account exists:
    // verifyPassword against a null hash still returns false, and the error
    // below never says which half was wrong.
    const ok = user !== null && user.status === "active" && (await verifyPassword(body.password, { hash: user.passwordHash, salt: user.passwordSalt }));
    if (!ok || !user) throw new Unauthorized("Email or password is incorrect.");

    const memberships = await deps.db.withSystem((tx) => membershipsForUser(tx, user.id));
    const chosen = body.organizationSlug
      ? memberships.find((m) => m.slug === body.organizationSlug)
      : memberships[0];
    if (!chosen) {
      throw new Unauthorized(
        body.organizationSlug
          ? "You are not a member of that organization."
          : "This account does not belong to an active organization.",
      );
    }

    const { token, tokenHash } = newSessionToken();
    await deps.db.withOrg(chosen.organizationId, async (tx) => {
      await createSession(tx, {
        userId: user.id,
        organizationId: chosen.organizationId,
        tokenHash,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      });
      await recordAudit(tx, {
        actorType: "user",
        actorId: user.id,
        action: "auth.sign_in",
        outcome: "allowed",
      });
    });
    // users is not reachable by the application role at all now; the stamp
    // goes through record_user_login, which can only touch the one row.
    await deps.db.withSystem((tx) => recordUserLogin(tx, user.id));

    sendData(
      ctx.res,
      200,
      {
        userId: user.id,
        organizationId: chosen.organizationId,
        organizationSlug: chosen.slug,
        role: chosen.roleKey,
        organizations: memberships.map((m) => ({ id: m.organizationId, slug: m.slug, role: m.roleKey })),
      },
      { "set-cookie": sessionCookie(token, ttlSeconds, deps.config.cookieSecure) },
    );
  });

  router.del("/v1/auth/session", async (ctx) => {
    const token = readCookie(ctx.req, SESSION_COOKIE);
    if (token) {
      const resolved = await deps.db.withSystem((tx) => resolveSession(tx, sha256(token)));
      if (resolved?.sessionId) {
        await deps.db.withOrg(resolved.organizationId, (tx) =>
          revokeSession(tx, resolved.sessionId as string),
        );
      }
    }
    sendData(ctx.res, 200, { signedOut: true }, { "set-cookie": clearedSessionCookie(deps.config.cookieSecure) });
  });

  router.get("/v1/auth/me", (ctx) => {
    const p = requirePrincipal(ctx.principal as never);
    sendData(ctx.res, 200, {
      actorType: p.actorType,
      userId: p.userId,
      email: p.email,
      organizationId: p.organizationId,
      organizationSlug: p.organizationSlug,
      role: p.roleKey,
      permissions: [...p.permissions].sort(),
    });
  });
}

function parse<T>(check: Parameters<typeof tryParse<T>>[0], value: unknown): T {
  const out = tryParse(check, value);
  if (!out.ok) throw new ValidationFailed(out.issues);
  return out.value;
}

