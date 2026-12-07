import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { anthropicApiKey, apiPort, databasePath, describeConfig, evaluationModel } from "@harmony/config";
import { openDatabase } from "@harmony/database";
import {
  AnthropicEvaluationProvider,
  InMemoryRegistry,
  SEED_REFERENCES,
  SEED_RUBRICS,
  type EvaluationProvider,
} from "@harmony/evaluation-engine";
import { createApi } from "./app.js";

/**
 * Entry point for the evaluation API service.
 *
 * Runs anywhere Node 22 runs, with an Anthropic API key. It does not depend on
 * Claude Code or any Claude subscription, and it is not deployed with the Vercel
 * static site: evaluations can take a minute, which needs a long-running process.
 */
const location = databasePath();
if (location !== ":memory:") mkdirSync(dirname(location), { recursive: true });
const db = openDatabase(location);
const registry = new InMemoryRegistry(SEED_RUBRICS, SEED_REFERENCES);

let provider: EvaluationProvider | null = null;
try {
  provider = new AnthropicEvaluationProvider({ apiKey: anthropicApiKey(), model: evaluationModel() });
} catch {
  console.warn("ANTHROPIC_API_KEY is not set: the API will start, and every evaluation will be escalated for human review.");
}

for (const c of describeConfig()) if (!c.present) console.warn(`config: ${c.key} not set (needed for ${c.requiredFor})`);

const port = apiPort();
createApi({ db, registry, provider }).listen(port, () => {
  console.log(`Harmony Verify evaluation API listening on :${port} (model: ${provider?.model ?? "none"})`);
});
