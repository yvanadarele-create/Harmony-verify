import type { IncomingMessage } from "node:http";
import { can, type Principal } from "../auth/principal.ts";
import { hashesMatch, readApiKeyPrefix, sha256 } from "../auth/tokens.ts";
import type { Db } from "../db/pool.ts";
import { resolveApiKey, resolveSession, touchApiKey, touchSession } from "../db/repositories.ts";
import { Forbidden, Unauthorized } from "../lib/errors.ts";

export const SESSION_COOKIE = "harmony_session";

export function readCookie(req: IncomingMessage, name: string): string | null {
  const header = req.headers["cookie"];
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

export function sessionCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  const bits = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) bits.push("Secure");
  return bits.join("; ");
}

export const clearedSessionCookie = (secure: boolean): string =>
  `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;

/**
 * Resolves a request to a principal, or to null when no credential was
 * presented. A *bad* credential is also null rather than an error here, so
 * that the caller decides the status and the audit line in one place.
 *
 * Two credential types, one outcome: a principal always carries exactly one
 * organization, resolved now and pinned for the rest of the request.
 */
export async function authenticate(req: IncomingMessage, db: Db): Promise<Principal | null> {
  const auth = req.headers["authorization"];
  if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) {
    return authenticateApiKey(auth.slice(7).trim(), db);
  }

  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;

  const resolved = await db.withSystem((tx) => resolveSession(tx, sha256(token)));
  if (!resolved) return null;

  if (resolved.sessionId) {
    // Scoped, not unscoped: sessions now carries a tenant policy, and the
    // organization is already known by the time we get here.
    await db.withOrg(resolved.organizationId, (tx) => touchSession(tx, resolved.sessionId as string));
  }

  return {
    actorType: "user",
    actorId: resolved.userId as string,
    userId: resolved.userId,
    email: resolved.email,
    organizationId: resolved.organizationId,
    organizationSlug: resolved.organizationSlug,
    roleKey: resolved.roleKey,
    permissions: new Set(resolved.permissions),
    sessionId: resolved.sessionId,
    apiKeyId: null,
    // A signed-in person is never scoped: the scope restricts a key.
    agentScope: null,
  };
}

async function authenticateApiKey(presented: string, db: Db): Promise<Principal | null> {
  const prefix = readApiKeyPrefix(presented);
  if (!prefix) return null;

  const resolved = await db.withSystem((tx) => resolveApiKey(tx, prefix));
  if (!resolved?.tokenHash) return null;

  // The prefix only locates the row. Authentication is the constant-time
  // comparison of the full key's hash, so a guessed prefix proves nothing.
  if (!hashesMatch(resolved.tokenHash, sha256(presented))) return null;

  await db.withSystem((tx) => touchApiKey(tx, resolved.apiKeyId as string));

  return {
    actorType: "api_key",
    actorId: resolved.apiKeyId as string,
    userId: null,
    email: null,
    organizationId: resolved.organizationId,
    organizationSlug: resolved.organizationSlug,
    roleKey: resolved.roleKey,
    permissions: new Set(resolved.permissions),
    sessionId: null,
    apiKeyId: resolved.apiKeyId,
    agentScope: resolved.agentScope ?? null,
  };
}

export function requirePrincipal(principal: Principal | null | undefined): Principal {
  if (!principal) throw new Unauthorized("Sign in, or present an API key, to use this endpoint.");
  return principal;
}

export function requirePermission(principal: Principal, permission: string): Principal {
  if (!can(principal, permission)) {
    throw new Forbidden(`Your role (${principal.roleKey}) does not carry the ${permission} permission.`);
  }
  return principal;
}
