import { randomUUID, randomBytes } from "node:crypto";

export const newId = (): string => randomUUID();

/** URL-safe, no padding, no ambiguity about where a token ends. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}
