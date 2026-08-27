#!/usr/bin/env node
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { readSheet } from "./lib/sheet.mjs";
import { transportFor } from "./lib/transport.mjs";

/**
 * The outreach console.
 *
 * One command per stage, run by hand, in this order:
 *
 *   import  → read a spreadsheet, classify every contact, store the result
 *   queue   → draft the messages that are due; nothing is sent
 *   review  → read the drafts, in full, one at a time
 *   approve → say yes to one message, by id, as yourself
 *   send    → deliver only what was approved, under the caps
 *   respond → record a reply and let it decide what happens next
 *   metrics → the funnel, against the north-star numbers
 *
 * There is no command that does all of it. That is the design.
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");

async function loadPackages() {
  for (const name of ["database", "outreach", "config"]) {
    if (!existsSync(resolve(root, `packages/${name}/dist/index.js`))) {
      console.error(`The ${name} package is not built. Run: pnpm build`);
      process.exit(1);
    }
  }
  const [database, outreach, config] = await Promise.all([
    import(resolve(root, "packages/database/dist/index.js")),
    import(resolve(root, "packages/outreach/dist/index.js")),
    import(resolve(root, "packages/config/dist/index.js")),
  ]);
  return { database, outreach, config };
}

/* --- Arguments ---------------------------------------------------------- */

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const [key, inline] = arg.slice(2).split("=");
      if (inline !== undefined) flags[key] = inline;
      else if (argv[i + 1] && !argv[i + 1].startsWith("--")) { flags[key] = argv[i + 1]; i += 1; }
      else flags[key] = "true";
    } else positional.push(arg);
  }
  return { positional, flags };
}

const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;

function openDb(database, flags) {
  const path = flags["db"] ?? process.env["OUTREACH_DB_PATH"] ?? "./data/outreach.db";
  if (path !== ":memory:") mkdirSync(dirname(resolve(root, path)), { recursive: true });
  return database.openDatabase(path === ":memory:" ? path : resolve(root, path));
}

function pipelineOf(flags) {
  const value = flags["pipeline"] ?? "expert";
  if (value !== "expert" && value !== "customer") {
    console.error('--pipeline must be "expert" or "customer" (Pipeline A or Pipeline B).');
    process.exit(1);
  }
  return value;
}

/** The identity in every message. Missing pieces fail here, before anything is drafted. */
function senderFrom(config) {
  try {
    return config.outreachSender();
  } catch (err) {
    console.error(`${err.message}\n\nSet it in .env — see .env.example.`);
    process.exit(1);
  }
}

/* --- Commands ----------------------------------------------------------- */

const COMMANDS = {
  async import({ positional, flags }, { database, outreach }) {
    const file = positional[1];
    if (!file) return usage('import <file.xlsx|file.csv> --pipeline expert --source "..."');
    const source = flags["source"];
    if (!source) {
      console.error(
        "--source is required: state in plain words where these contacts came from,\n" +
          'e.g. --source "public faculty directories, collected Aug 2026".',
      );
      process.exit(1);
    }

    const rows = readSheet(resolve(process.cwd(), file), flags["sheet"]);
    const db = openDb(database, flags);
    const repo = outreach.createOutreachRepositories(db);
    const pipeline = pipelineOf(flags);

    const result = outreach.ingest(repo, rows, {
      pipeline,
      source,
      ...(flags["source-url"] ? { sourceUrl: flags["source-url"] } : {}),
      keepWithoutEmail: flags["drop-without-email"] !== "true",
    });

    console.log(bold(`\nImported ${file} into Pipeline ${pipeline === "expert" ? "A" : "B"}\n`));
    console.log(`  rows read          ${result.stats.rows}`);
    console.log(`  contacts           ${result.stats.imported}  (${result.created} new, ${result.alreadyKnown} already known)`);
    console.log(`  with an address    ${result.stats.withEmail}`);
    console.log(`  without an address ${result.stats.withoutEmail}`);
    console.log(`  rows split         ${result.stats.splitRows}  ${dim("(two people in one row)")}`);
    console.log(`  duplicates dropped ${result.stats.duplicates}`);
    console.log(`  rows skipped       ${result.stats.skipped}`);
    console.log("");
    console.log(`  ${bold("qualified")}          ${result.qualified}`);
    console.log(`  disqualified       ${result.disqualified}`);

    // Qualified means "may be written to", not "will be". The A pool is the one
    // to work through first, and its size is the number that matters.
    const tiers = { a: 0, b: 0, c: 0 };
    for (const contact of repo.contacts.list(pipeline, "qualified", 100000)) tiers[contact.tier] += 1;
    console.log("");
    console.log(`  tier A             ${tiers.a}  ${dim("(write to these first)")}`);
    console.log(`  tier B             ${tiers.b}`);
    console.log(`  tier C             ${tiers.c}`);

    const reasons = new Map();
    for (const contact of repo.contacts.list(pipeline, "disqualified", 10000)) {
      const reason = contact.disqualifiedReason ?? "unspecified";
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
    if (reasons.size > 0) {
      console.log(`\n  ${dim("why contacts were held back:")}`);
      for (const [reason, count] of [...reasons].sort((a, b) => b[1] - a[1])) {
        console.log(`    ${String(count).padStart(5)}  ${reason}`);
      }
    }
    console.log(`\nNext: ${bold("pnpm outreach queue --pipeline " + pipeline)}\n`);
    db.close();
  },

  async queue({ flags }, { database, outreach, config }) {
    const db = openDb(database, flags);
    const repo = outreach.createOutreachRepositories(db);
    const pipeline = pipelineOf(flags);
    const sender = senderFrom(config);
    const limit = Number(flags["limit"] ?? 25);

    const result = outreach.buildQueue(repo, { pipeline, sender, limit });
    console.log(bold(`\nDrafted ${result.drafted.length} message(s) — all pending approval\n`));
    for (const message of result.drafted) {
      const contact = repo.contacts.byId(message.contactId);
      console.log(`  ${message.id}  step ${message.step}  ${contact.fullName} <${contact.email}>`);
    }
    if (result.warnings.length > 0) {
      console.log(`\n  ${bold("drafts with warnings:")}`);
      for (const w of result.warnings) console.log(`    ${w.messageId}: ${w.warnings.join("; ")}`);
    }
    if (result.skipped.length > 0) {
      console.log(`\n  ${dim(`${result.skipped.length} contact(s) skipped:`)}`);
      for (const s of result.skipped.slice(0, 15)) console.log(`    ${s.name}: ${s.reason}`);
      if (result.skipped.length > 15) console.log(`    …and ${result.skipped.length - 15} more`);
    }
    console.log(`\nNext: ${bold("pnpm outreach review --pipeline " + pipeline)}\n`);
    db.close();
  },

  async review({ flags }, { database, outreach }) {
    const db = openDb(database, flags);
    const repo = outreach.createOutreachRepositories(db);
    const pipeline = pipelineOf(flags);
    const pending = repo.messages.byStatus("pending-approval", pipeline, Number(flags["limit"] ?? 10));

    if (pending.length === 0) {
      console.log("\nNothing waiting for approval.\n");
      db.close();
      return;
    }

    for (const message of pending) {
      const contact = repo.contacts.byId(message.contactId);
      const warnings = outreach.lint({ subject: message.subject, text: message.bodyText });
      console.log("\n" + "=".repeat(74));
      console.log(bold(message.id) + dim(`  step ${message.step}  tier ${contact.tier.toUpperCase()}  ${contact.seniority}`));
      console.log(`${contact.fullName} <${contact.email}>`);
      console.log(dim(`${contact.title ?? "—"} · ${contact.organisation ?? "—"} · ${contact.country ?? "—"}`));
      console.log(dim(`source: ${contact.source}`));
      console.log("-".repeat(74));
      console.log(bold(message.subject));
      console.log("");
      console.log(message.bodyText);
      if (warnings.length > 0) console.log("\n" + bold("! ") + warnings.join("\n! "));
      console.log("-".repeat(74));
      console.log(`approve:  pnpm outreach approve ${message.id} --as you@example.com`);
      console.log(`reject:   pnpm outreach reject ${message.id} --as you@example.com --reason "..."`);
    }
    console.log("");
    db.close();
  },

  async approve({ positional, flags }, { database, outreach }) {
    const id = positional[1];
    const approver = flags["as"];
    if (!id || !approver) return usage("approve <messageId> --as you@example.com");
    // "system" is what auto-approval would write. A person approving must be a person.
    if (approver === "system") {
      console.error("--as must identify a person.");
      process.exit(1);
    }
    const db = openDb(database, flags);
    const repo = outreach.createOutreachRepositories(db);
    const message = outreach.approve(repo, id, approver);
    const contact = repo.contacts.byId(message.contactId);
    console.log(`\nApproved ${id} → ${contact.fullName} <${contact.email}>`);
    console.log(`Nothing has been sent. Run: ${bold("pnpm outreach send --pipeline " + message.pipeline)}\n`);
    db.close();
  },

  async reject({ positional, flags }, { database, outreach }) {
    const id = positional[1];
    if (!id || !flags["as"] || !flags["reason"]) {
      return usage('reject <messageId> --as you@example.com --reason "why"');
    }
    const db = openDb(database, flags);
    const repo = outreach.createOutreachRepositories(db);
    outreach.reject(repo, id, flags["as"], flags["reason"]);
    console.log(`\nRejected ${id}: ${flags["reason"]}\n`);
    db.close();
  },

  async send({ flags }, { database, outreach, config }) {
    const db = openDb(database, flags);
    const repo = outreach.createOutreachRepositories(db);
    const pipeline = pipelineOf(flags);
    const sender = senderFrom(config);
    // Live sending is opt-in per run. A missing flag can only ever mean "do not send".
    const live = flags["live"] === "true";
    const transport = transportFor(live ? config.outreachTransport() : "console", sender);
    const policy = { ...outreach.DEFAULT_POLICY, dailyCap: config.outreachDailyCap() };

    const outcomes = await outreach.sendApproved(repo, {
      pipeline,
      transport,
      from: sender.from,
      policy,
      ...(flags["limit"] ? { limit: Number(flags["limit"]) } : {}),
      dryRun: !live,
    });

    const sent = outcomes.filter((o) => o.sent);
    console.log(bold(`\n${live ? "Sent" : "Dry run"}: ${sent.length}/${outcomes.length} message(s)\n`));
    for (const outcome of outcomes) {
      const mark = outcome.sent ? "sent" : "hold";
      console.log(`  [${mark}] ${outcome.email}${outcome.reason ? dim(` — ${outcome.reason}`) : ""}`);
    }
    if (!live) console.log(`\n${dim("Nothing left the building. Add --live to send for real.")}\n`);
    db.close();
  },

  async respond({ positional, flags }, { database, outreach }) {
    const contactId = positional[1];
    const body = flags["file"] ? readFileSync(resolve(process.cwd(), flags["file"]), "utf8") : flags["body"];
    if (!contactId || !body) return usage('respond <contactId> --body "their reply" | --file reply.txt');

    const db = openDb(database, flags);
    const repo = outreach.createOutreachRepositories(db);
    const outcome = outreach.recordResponse(repo, { contactId, body });
    console.log(`\n${bold(outcome.classification)} at ${Math.round(outcome.confidence * 100)}% → ${outcome.nextAction}`);
    if (outcome.suppressed) console.log("Added to the suppression list; queued messages cancelled.");
    if (outcome.needsHuman) console.log("This one needs you, not the machine.");
    console.log("");
    db.close();
  },

  async suppress({ positional, flags }, { database, outreach }) {
    const email = positional[1];
    if (!email) return usage("suppress <email> --reason unsubscribe|bounce|complaint|manual|do-not-contact");
    const db = openDb(database, flags);
    const repo = outreach.createOutreachRepositories(db);
    repo.suppressions.add(email, flags["reason"] ?? "manual", flags["note"]);
    console.log(`\n${email} will never be written to again.\n`);
    db.close();
  },

  async metrics({ flags }, { database, outreach }) {
    const db = openDb(database, flags);
    const repo = outreach.createOutreachRepositories(db);
    const pipelines = flags["pipeline"] ? [pipelineOf(flags)] : ["expert", "customer"];
    for (const pipeline of pipelines) {
      const counts = repo.funnelCounts(pipeline);
      console.log("\n" + outreach.renderFunnel(outreach.funnel(pipeline, counts), counts));
      const verdict = outreach.readyToAutomate(repo, pipeline);
      console.log(
        verdict.eligible
          ? `\n  ${bold("Ready to widen the caps:")} ${verdict.reasons.join("; ")}`
          : `\n  ${dim("Not ready to automate further: " + verdict.reasons.join("; "))}`,
      );
    }
    console.log("");
    db.close();
  },

  async pending({ flags }, { database, outreach }) {
    const db = openDb(database, flags);
    const repo = outreach.createOutreachRepositories(db);
    const replies = repo.responses.needingHuman(Number(flags["limit"] ?? 25));
    if (replies.length === 0) console.log("\nNo replies waiting on you.\n");
    for (const reply of replies) {
      const contact = repo.contacts.byId(reply.contactId);
      console.log(`\n${bold(contact.fullName)} <${contact.email}> — ${reply.classification} → ${reply.nextAction}`);
      console.log(dim(reply.body.split("\n").slice(0, 4).join("\n")));
    }
    console.log("");
    db.close();
  },
};

function usage(line) {
  console.error(`\nUsage: pnpm outreach ${line}\n`);
  process.exit(1);
}

/* --- Entry -------------------------------------------------------------- */

const parsed = parseArgs(process.argv.slice(2));
const command = parsed.positional[0];

if (!command || command === "help" || !COMMANDS[command]) {
  console.log(`
${bold("Harmony Verify — outreach")}

  import <file>     Read a spreadsheet, classify contacts, store them
                    --pipeline expert|customer --source "where these came from"
                    [--sheet "Medical Experts"] [--source-url URL]
  queue             Draft the messages that are due          [--limit 25]
  review            Read every draft in full before deciding [--limit 10]
  approve <id>      Approve one message                       --as you@example.com
  reject <id>       Reject one message      --as you@example.com --reason "why"
  send              Deliver approved messages    [--live] [--limit N]
                    Without --live this is a dry run and nothing is sent.
  respond <id>      Record a reply    --body "..." | --file reply.txt
  pending           Replies waiting on a human
  suppress <email>  Never write to this address again  [--reason ...]
  metrics           The funnel against the north-star numbers

  Every command takes --pipeline expert|customer and --db <path>.
`);
  process.exit(command && command !== "help" ? 1 : 0);
}

const packages = await loadPackages();
try {
  await COMMANDS[command](parsed, packages);
} catch (err) {
  console.error(`\n${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
