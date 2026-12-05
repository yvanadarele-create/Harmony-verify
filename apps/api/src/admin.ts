import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { databasePath } from "@harmony/config";
import { openDatabase } from "@harmony/database";
import { createApiKey, createTenant, revokeApiKey } from "@harmony/evaluation-engine";

/**
 * Operator CLI for API access. Run on the server, never exposed over HTTP.
 *
 *   node dist/admin.js create-tenant "Acme Health"      → tenant id + first API key
 *   node dist/admin.js create-key <tenantId> <label>     → another key for a tenant
 *   node dist/admin.js revoke-key <keyId>
 */
const [command, ...args] = process.argv.slice(2);
const location = databasePath();
if (location !== ":memory:") mkdirSync(dirname(location), { recursive: true });
const db = openDatabase(location);

switch (command) {
  case "create-tenant": {
    const name = args[0];
    if (!name) usage();
    const tenant = createTenant(db, name!);
    const key = createApiKey(db, tenant.id, "initial");
    print({ tenantId: tenant.id, keyId: key.keyId, apiKey: key.apiKey });
    break;
  }
  case "create-key": {
    const [tenantId, label] = args;
    if (!tenantId || !label) usage();
    print(createApiKey(db, tenantId!, label!));
    break;
  }
  case "revoke-key": {
    if (!args[0]) usage();
    revokeApiKey(db, args[0]!);
    print({ revoked: args[0] });
    break;
  }
  default:
    usage();
}

function print(v: unknown): void {
  console.log(JSON.stringify(v, null, 2));
  if (typeof v === "object" && v && "apiKey" in v) console.error("Store the apiKey now: it is not saved and cannot be shown again.");
}

function usage(): never {
  console.error("usage: admin create-tenant <name> | create-key <tenantId> <label> | revoke-key <keyId>");
  process.exit(1);
}
