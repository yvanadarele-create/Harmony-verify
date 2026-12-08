#!/usr/bin/env node
/**
 * What one evaluation actually consumed, and what it cost.
 *
 * Read-only. It makes three GET requests against a running API and writes a
 * breakdown; it changes nothing, and it never calls a model provider.
 *
 *   node scripts/measure-evaluation-cost.mjs <base-url> <evaluation-id> [options]
 *
 *   --input-rate  <millicents per million input tokens>
 *   --output-rate <millicents per million output tokens>
 *   --json        machine-readable output instead of the table
 *
 * Credentials come from the environment, never the command line, so they do
 * not reach the process list or the shell history:
 *
 *   HARMONY_COOKIE="harmony_session=..."   (a browser session), or
 *   HARMONY_API_KEY="hv_live_..."          (an API key)
 *
 * ---------------------------------------------------------------------------
 * WHAT IS MEASURED AND WHAT IS NOT
 *
 * This file is deliberately pedantic about the difference, because a cost
 * report that blurs it is worse than no cost report.
 *
 *   MEASURED. Token counts per provider call, the number of provider calls,
 *   attempts per call, and the evaluation's total cost. All of these are
 *   recorded by the server at the time of the call: the per-call counts come
 *   from the agent trace, the total from the stored result, and the total is
 *   computed server-side from the model's row in `model_profiles`.
 *
 *   DERIVED, EXACTLY. Tokens spent on attempts that produced nothing. The
 *   stored result carries success + wasted tokens, because that is the figure
 *   the spend ceiling must read; the trace carries the successful call's
 *   tokens alone. The difference is therefore the wasted portion, and it is
 *   arithmetic rather than estimation.
 *
 *   DERIVED, APPROXIMATE, AND LABELLED AS SUCH. Cost per agent. Harmony's
 *   model-judgment agents compose their questions into ONE provider call
 *   rather than each paying for its own — that is a deliberate design choice
 *   and it is why an evaluation costs what it does. The consequence is that
 *   the vendor bills one joint token count for several agents, and no
 *   per-agent split exists to be read. An equal share is reported, named as
 *   an allocation, and never added to any total.
 *
 *   NOT MEASURABLE HERE. Compute and storage. The API exposes wall-clock
 *   duration, which is reported; Railway bills resource-time for the whole
 *   service, which cannot be attributed to one evaluation from outside it. No
 *   number is invented for either. Human review is likewise unpriced: the
 *   schema records that review is required and why, and carries no fee
 *   column, so this reports the flag and the reasons and stops there.
 */

const MOCK_PROVIDERS = new Set(["mock"]);

function usage(message) {
  if (message) process.stderr.write(`error: ${message}\n\n`);
  process.stderr.write(
    "usage: node scripts/measure-evaluation-cost.mjs <base-url> <evaluation-id> " +
      "[--input-rate N] [--output-rate N] [--json]\n" +
      "       auth via HARMONY_COOKIE or HARMONY_API_KEY in the environment\n",
  );
  process.exit(64);
}

/* --------------------------------------------------------------- arguments */

const argv = process.argv.slice(2);
const positional = [];
const opts = { inputRate: null, outputRate: null, json: false };

for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === "--json") opts.json = true;
  else if (a === "--input-rate") opts.inputRate = numberArg(argv[(i += 1)], "--input-rate");
  else if (a === "--output-rate") opts.outputRate = numberArg(argv[(i += 1)], "--output-rate");
  else if (a === "-h" || a === "--help") usage();
  else if (a.startsWith("--")) usage(`unknown option ${a}`);
  else positional.push(a);
}

function numberArg(raw, name) {
  if (raw === undefined) usage(`${name} needs a value`);
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) usage(`${name} must be a non-negative number, got ${JSON.stringify(raw)}`);
  return n;
}

const [baseArg, evaluationId] = positional;
if (!baseArg || !evaluationId) usage("a base URL and an evaluation id are required");
const base = baseArg.replace(/\/+$/, "");

// Both rates or neither: one alone would silently price half the tokens at
// zero, which is exactly the understatement this tool exists to prevent.
if ((opts.inputRate === null) !== (opts.outputRate === null)) {
  usage("--input-rate and --output-rate must be given together");
}
const rates = opts.inputRate === null ? null : { input: opts.inputRate, output: opts.outputRate };

const cookie = process.env["HARMONY_COOKIE"] ?? null;
const apiKey = process.env["HARMONY_API_KEY"] ?? null;
if (!cookie && !apiKey) usage("set HARMONY_COOKIE or HARMONY_API_KEY in the environment");

/* ------------------------------------------------------------------ client */

async function get(path) {
  const headers = { accept: "application/json" };
  if (cookie) headers["cookie"] = cookie;
  else headers["authorization"] = `Bearer ${apiKey}`;

  const res = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(60_000) });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* left null: reported with the status below */
  }
  // A credential is never echoed, whatever the server said.
  if (!res.ok) {
    const code = body?.error?.code ?? "unparseable";
    const message = body?.error?.message ?? `${text.slice(0, 200)}`;
    throw new Error(`GET ${path} returned HTTP ${res.status} (${code}): ${message}`);
  }
  if (body?.data === undefined) throw new Error(`GET ${path} returned no data envelope`);
  return body.data;
}

/* ------------------------------------------------------------- arithmetic */

/** Null in, null out: an unknown token count must not become a zero cost. */
function costMillicents(inputTokens, outputTokens, r) {
  if (r === null) return null;
  if (inputTokens === null && outputTokens === null) return null;
  const inp = ((inputTokens ?? 0) / 1_000_000) * r.input;
  const out = ((outputTokens ?? 0) / 1_000_000) * r.output;
  return Math.round(inp + out);
}

function money(millicents) {
  if (millicents === null || millicents === undefined) return "unknown";
  // 1 cent = 1000 millicents. Four decimal places of a cent is where this
  // stops being meaningful, and sub-cent evaluations are the normal case.
  const cents = millicents / 1000;
  if (cents === 0) return "$0.00 (zero-rated)";
  if (cents < 1) return `$${(cents / 100).toFixed(6)} (${cents.toFixed(4)}¢)`;
  return `$${(cents / 100).toFixed(4)} (${cents.toFixed(2)}¢)`;
}

function num(n) {
  return n === null || n === undefined ? "unknown" : n.toLocaleString("en-US");
}

/* ----------------------------------------------------------------- gather */

const evaluation = await get(`/v1/evaluations/${evaluationId}`);
const result = evaluation.result ?? null;

let trace = null;
try {
  trace = await get(`/v1/evaluations/${evaluationId}/trace`);
} catch (err) {
  // An older build may not serve /trace. The evaluation-level figures below
  // do not depend on it; the per-call breakdown does, and says so.
  process.stderr.write(`note: the agent trace is unavailable (${err.message})\n`);
}

if (result === null) {
  process.stderr.write(
    `This evaluation has no result yet (status: ${evaluation.evaluation?.status ?? "unknown"}). ` +
      `Nothing has been billed for it, so there is nothing to measure.\n`,
  );
  process.exit(1);
}

/* --------------------------------------------------------------- assemble */

const runs = trace?.runs ?? [];
const providerCalls = [];
const agentSteps = [];
let totalWallClockMs = null;

for (const run of runs) {
  if (run.startedAt && run.finishedAt) {
    const ms = new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime();
    totalWallClockMs = (totalWallClockMs ?? 0) + ms;
  }
  for (const step of run.steps ?? []) {
    const detail = step.detail ?? {};
    if (String(step.step).startsWith("provider-call:")) {
      providerCalls.push({
        label: String(step.step).slice("provider-call:".length),
        agents: Array.isArray(detail.agents) ? detail.agents : [],
        attempts: detail.attempts ?? null,
        inputTokens: detail.inputTokens ?? null,
        outputTokens: detail.outputTokens ?? null,
        durationMs: detail.durationMs ?? null,
        slicesReturned: detail.slicesReturned ?? null,
      });
    } else if (String(step.step).startsWith("agent:")) {
      agentSteps.push({
        id: String(step.step).slice("agent:".length),
        version: detail.version ?? null,
        execution: detail.execution ?? null,
        outcome: detail.outcome ?? null,
        durationMs: detail.durationMs ?? null,
        findings: detail.findings ?? null,
        error: detail.error ?? null,
      });
    }
  }
}

// Which call did each agent's tokens go through? The trace names the agents in
// every call, so this is read rather than assumed.
const callOfAgent = new Map();
for (const call of providerCalls) {
  for (const spec of call.agents) callOfAgent.set(String(spec).split("@")[0], call);
}

const meteredInput = providerCalls.reduce((n, c) => n + (c.inputTokens ?? 0), 0);
const meteredOutput = providerCalls.reduce((n, c) => n + (c.outputTokens ?? 0), 0);
const billedInput = result.inputTokens ?? null;
const billedOutput = result.outputTokens ?? null;

// Exact, not estimated: the stored result is success + wasted, the trace is
// success alone. Only computed when both halves are actually known.
const haveBoth = providerCalls.length > 0 && billedInput !== null && billedOutput !== null;
const wastedInput = haveBoth ? Math.max(0, billedInput - meteredInput) : null;
const wastedOutput = haveBoth ? Math.max(0, billedOutput - meteredOutput) : null;
const retriedCalls = providerCalls.filter((c) => (c.attempts ?? 1) > 1);
const totalAttempts = providerCalls.reduce((n, c) => n + (c.attempts ?? 1), 0);

const authoritativeCost = result.costMillicents ?? null;
const derivedTotalCost = costMillicents(billedInput, billedOutput, rates);
const isMock = MOCK_PROVIDERS.has(String(result.evaluatorProvider));

const report = {
  evaluationId,
  measuredAt: new Date().toISOString(),
  provenance: {
    provider: result.evaluatorProvider ?? null,
    model: result.evaluatorModel ?? null,
    modelVersionReportedByVendor: result.evaluatorModelVersion ?? null,
    orchestrator: result.agentVersion ?? null,
    realProvider: !isMock,
    note: isMock
      ? "MOCK PROVIDER. No vendor call was made and no money was spent. These figures " +
        "describe the deterministic stub, not a real model."
      : "Real provider. The token counts below were reported by the vendor for this call.",
  },
  providerCalls: providerCalls.map((c) => ({
    label: c.label,
    agentsSharingThisCall: c.agents,
    attempts: c.attempts,
    inputTokens: c.inputTokens,
    outputTokens: c.outputTokens,
    durationMs: c.durationMs,
    costMillicents: costMillicents(c.inputTokens, c.outputTokens, rates),
    costSource: rates === null ? "no rate supplied — unknown" : "derived from the supplied rate",
  })),
  calls: {
    count: providerCalls.length || null,
    totalAttempts: providerCalls.length ? totalAttempts : null,
    retries: providerCalls.length ? totalAttempts - providerCalls.length : null,
    callsThatNeededARetry: retriedCalls.map((c) => ({ label: c.label, attempts: c.attempts })),
  },
  tokens: {
    billedInput,
    billedOutput,
    successfulCallsInput: providerCalls.length ? meteredInput : null,
    successfulCallsOutput: providerCalls.length ? meteredOutput : null,
    wastedOnFailedAttemptsInput: wastedInput,
    wastedOnFailedAttemptsOutput: wastedOutput,
    wastedCostMillicents: costMillicents(wastedInput, wastedOutput, rates),
  },
  agents: agentSteps.map((a) => {
    const call = callOfAgent.get(a.id) ?? null;
    const shared = call !== null && call.agents.length > 1;
    const share =
      call === null || rates === null
        ? null
        : Math.round((costMillicents(call.inputTokens, call.outputTokens, rates) ?? 0) / call.agents.length);
    return {
      agent: a.id,
      version: a.version,
      execution: a.execution,
      outcome: a.outcome,
      durationMs: a.durationMs,
      findings: a.findings,
      error: a.error,
      providerCall: call?.label ?? null,
      metering:
        call === null
          ? "no provider call — this agent is deterministic and costs nothing"
          : shared
            ? `shared call "${call.label}" with ${call.agents.length} agents — not separately metered by the vendor`
            : `sole user of call "${call.label}" — its tokens are this agent's`,
      allocatedCostMillicents: share,
      allocationMethod:
        share === null
          ? null
          : shared
            ? "DERIVED ALLOCATION, not a measurement: the shared call's cost divided equally between the agents in it"
            : "measured: this agent was the only one in the call",
    };
  }),
  totals: {
    evaluationCostMillicents: authoritativeCost,
    evaluationCostSource:
      "recorded by the server from model_profiles at the time of the call — authoritative",
    derivedFromSuppliedRateMillicents: derivedTotalCost,
    agreesWithServer:
      authoritativeCost === null || derivedTotalCost === null ? null : authoritativeCost === derivedTotalCost,
  },
  notMeasuredHere: {
    compute:
      totalWallClockMs === null
        ? "no trace: wall-clock duration unavailable"
        : `${totalWallClockMs} ms of orchestration wall-clock. Railway bills resource-time for the ` +
          `whole service and it cannot be attributed to one evaluation from outside it. No figure is invented.`,
    storage:
      "Not exposed by this API and not attributable per evaluation. The rows an evaluation leaves " +
      "behind (result, report versions, agent trace) are bytes in a shared database.",
    humanReview: {
      required: result.requiresHumanReview ?? null,
      reasons: result.humanReviewReasons ?? [],
      cost:
        "No fee is recorded anywhere in the schema: the expert tables carry no price column. " +
        "Human review is a flag and a reason here, not a charge. Reported separately and never " +
        "folded into the provider cost above.",
    },
  },
};

/* ----------------------------------------------------------------- output */

if (opts.json) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exit(0);
}

const L = (s = "") => process.stdout.write(`${s}\n`);
const rule = () => L("─".repeat(74));

L();
L(`Evaluation cost measurement — ${evaluationId}`);
rule();
L(`  provider        ${report.provenance.provider}`);
L(`  model           ${report.provenance.model}`);
L(`  vendor model id ${report.provenance.modelVersionReportedByVendor ?? "(none reported)"}`);
L(`  orchestrator    ${report.provenance.orchestrator}`);
L();
L(isMock ? "  *** MOCK PROVIDER — NOTHING WAS SPENT ***" : "  *** REAL PROVIDER — THIS COST MONEY ***");
L(`  ${report.provenance.note}`);
L();

L("Provider calls");
rule();
if (providerCalls.length === 0) {
  L("  no trace available — per-call figures cannot be shown");
} else {
  for (const c of report.providerCalls) {
    L(`  call "${c.label}"`);
    L(`    attempts        ${num(c.attempts)}`);
    L(`    input tokens    ${num(c.inputTokens)}`);
    L(`    output tokens   ${num(c.outputTokens)}`);
    L(`    duration        ${c.durationMs === null ? "unknown" : `${c.durationMs} ms`}`);
    L(`    cost            ${money(c.costMillicents)}${rates === null ? " — no rate supplied" : ""}`);
    L(`    agents in call  ${c.agentsSharingThisCall.length}: ${c.agentsSharingThisCall.join(", ") || "(none named)"}`);
    L();
  }
  L(`  calls ${num(report.calls.count)}   attempts ${num(report.calls.totalAttempts)}   retries ${num(report.calls.retries)}`);
  if (report.calls.callsThatNeededARetry.length > 0) {
    for (const r of report.calls.callsThatNeededARetry) L(`    retried: "${r.label}" took ${r.attempts} attempts`);
  }
}
L();

L("Tokens");
rule();
L(`  billed (success + wasted)   in ${num(report.tokens.billedInput)}  out ${num(report.tokens.billedOutput)}`);
L(`  successful calls            in ${num(report.tokens.successfulCallsInput)}  out ${num(report.tokens.successfulCallsOutput)}`);
L(`  wasted on failed attempts   in ${num(report.tokens.wastedOnFailedAttemptsInput)}  out ${num(report.tokens.wastedOnFailedAttemptsOutput)}`);
L(`  wasted cost                 ${money(report.tokens.wastedCostMillicents)}`);
L();

L("Per agent");
rule();
if (report.agents.length === 0) {
  L("  no trace available");
} else {
  for (const a of report.agents) {
    L(`  ${a.agent}@${a.version ?? "?"}  [${a.execution ?? "unknown"}]  ${a.outcome ?? "?"}`);
    L(`    ${a.metering}`);
    if (a.allocatedCostMillicents !== null) {
      L(`    allocated share ${money(a.allocatedCostMillicents)} — ${a.allocationMethod}`);
    }
    if (a.error) L(`    error: ${a.error}`);
  }
  L();
  L("  Allocated shares are an allocation of a joint cost, not a per-agent bill.");
  L("  They are shown for comparison and are NOT summed into any total.");
}
L();

L("Total");
rule();
L(`  evaluation cost   ${money(report.totals.evaluationCostMillicents)}`);
L(`                    ${report.totals.evaluationCostSource}`);
if (rates !== null) {
  L(`  recomputed here   ${money(report.totals.derivedFromSuppliedRateMillicents)}`);
  L(
    `  cross-check       ${
      report.totals.agreesWithServer === null
        ? "not comparable"
        : report.totals.agreesWithServer
          ? "agrees with the server"
          : "DISAGREES with the server — the supplied rate is not the one the server used"
    }`,
  );
}
L();

L("Not measured here");
rule();
L(`  compute   ${report.notMeasuredHere.compute}`);
L(`  storage   ${report.notMeasuredHere.storage}`);
L(`  human review`);
L(`    required  ${report.notMeasuredHere.humanReview.required}`);
for (const r of report.notMeasuredHere.humanReview.reasons) L(`    reason    ${typeof r === "string" ? r : JSON.stringify(r)}`);
L(`    cost      ${report.notMeasuredHere.humanReview.cost}`);
L();
