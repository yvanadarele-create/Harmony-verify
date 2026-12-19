/**
 * Who is making this request, and what they may do.
 *
 * A principal always carries exactly one organization. There is no "current
 * organization" that can be changed mid-request and no ambient context: the
 * organization is resolved at authentication time and pinned, which is what
 * lets the database boundary set the tenant before any handler runs.
 */

export type ActorType = "user" | "api_key";

export interface Principal {
  actorType: ActorType;
  /** The user id, or the API key id for a machine caller. */
  actorId: string;
  userId: string | null;
  email: string | null;
  organizationId: string;
  organizationSlug: string;
  roleKey: string;
  permissions: ReadonlySet<string>;
  sessionId: string | null;
  apiKeyId: string | null;
  /**
   * Agent ids this caller may run, or null for every agent.
   *
   * Only an API key ever carries one. A signed-in person is not scoped: the
   * scope exists so a key handed to one integration cannot quietly run — and
   * be billed for — the other nine agents.
   */
  agentScope: readonly string[] | null;
}

export const can = (p: Principal, permission: string): boolean => p.permissions.has(permission);

export const describeActor = (p: Principal): Record<string, string> => ({
  actorType: p.actorType,
  actorId: p.actorId,
  organizationId: p.organizationId,
  role: p.roleKey,
});
