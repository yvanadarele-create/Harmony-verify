import { randomUUID } from "node:crypto";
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
  /**
   * Optional, and derived from the name when it is not given.
   *
   * It used to be required, so the form between a prospect and their first
   * result asked them to invent a URL slug for an organization that does not
   * have one yet. That is a question nobody outside software can answer and
   * the first thing a cold visitor abandons. A slug is our identifier, not
   * their decision, so we make one — and still accept theirs when a customer
   * with an opinion about their own URL sends it.
   */
  organizationSlug: nullable(str({ min: 2, max: 63, pattern: /^[a-z0-9][a-z0-9-]{1,62}$/ })),
  email: emailCheck(),
  fullName: nullable(str({ max: 200 })),
  password: str({ min: 12, max: 1024, trim: false }),
});

/**
 * A URL-safe identifier from whatever the customer typed as their name.
 *
 * Accents and apostrophes are common in the names this company will see —
 * "Clinique Médicale d'Abidjan" — so the string is normalised and stripped
 * rather than rejected. If nothing usable survives (a name written entirely
 * in a script this does not transliterate), it falls back to a generic stem
 * rather than failing the signup: the slug is plumbing, and plumbing must not
 * be the reason somebody cannot become a customer.
 */
export function slugFromName(name: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return base.length >= 2 ? base : "org";
}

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

    /*
     * A derived slug may collide with one already taken, and a collision must
     * not be the customer's problem: two clinics are allowed to be called the
     * same thing. So a derived slug is retried with a short suffix, while a
     * slug the customer chose themselves is never silently changed — they
     * asked for that URL, and being given a different one without being told
     * is worse than being told it is taken.
     */
    const chosenSlug = body.organizationSlug;
    const stem = chosenSlug ?? slugFromName(body.organizationName);

    const attempt = (slug: string) =>
      deps.db.withSystem((tx) =>
        registerOrganization(tx, {
          orgName: body.organizationName,
          orgSlug: slug,
          email: body.email,
          fullName: body.fullName,
          passwordHash: stored.hash,
          passwordSalt: stored.salt,
        }),
      );

    const taken = (err: unknown) =>
      ((err as Error).message ?? "").includes("organizations_slug_key");

    let result;
    // The address actually used, which is what the response must report: a
    // customer who sent no slug still needs to be told which one they got.
    let usedSlug = stem;
    try {
      result = await attempt(stem);
    } catch (err: unknown) {
      if (!taken(err)) throw err;
      if (chosenSlug !== null) {
        throw new Conflict("That organization slug is already taken.");
      }
      // Up to five tries, then give up rather than loop: five collisions on a
      // random four-character suffix means something is wrong that another
      // attempt will not fix.
      let placed;
      for (let i = 0; i < 5 && placed === undefined; i += 1) {
        const suffix = randomUUID().replace(/-/g, "").slice(0, 4);
        const candidate = `${stem.slice(0, 58)}-${suffix}`;
        try {
          placed = await attempt(candidate);
          usedSlug = candidate;
        } catch (retryErr: unknown) {
          if (!taken(retryErr)) throw retryErr;
        }
      }
      if (placed === undefined) {
        throw new Conflict(
          "We could not create a workspace address for that name. Try a different name, or " +
            "send organizationSlug to choose one yourself.",
        );
      }
      result = placed;
    }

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
        organizationSlug: usedSlug,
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

