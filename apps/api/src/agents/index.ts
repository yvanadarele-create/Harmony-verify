/**
 * The agent catalogue.
 *
 * Nine agents, one registry, one orchestration call. The registry is built
 * once here rather than assembled at each call site, so there is a single
 * answer to "which agents does Harmony Verify run" and the catalogue endpoint
 * and the evaluation path cannot disagree about it.
 */

import { AgentRegistry } from "./registry.ts";
import { MODEL_AGENTS } from "./catalog/model-agents.ts";
import { DETERMINISTIC_AGENTS } from "./catalog/deterministic.ts";
import { outputVerdictAgent } from "./catalog/verdicts.ts";

export { AgentRegistry } from "./registry.ts";
export { KnowledgeBase, databaseDatasets } from "./knowledge.ts";
export {
  orchestrate,
  composeSystemPrompt,
  composeUserPrompt,
  NothingMeasurable,
  ORCHESTRATOR_VERSION,
  type OrchestrationInput,
  type OrchestrationOptions,
  type OrchestrationOutcome,
  type SkippedAgent,
  type TraceSink,
  type TraceStep,
} from "./orchestrator.ts";
export {
  AgentPlanInvalid,
  KnowledgeAccessDenied,
  type Agent,
  type AgentContext,
  type AgentDimensionResult,
  type AgentFinding,
  type AgentGovernance,
  type AgentResult,
  type EscalationSignal,
  type EvaluationItem,
  type EvaluationReference,
  type KnowledgeSource,
} from "./types.ts";
export { MODEL_AGENTS } from "./catalog/model-agents.ts";
export { outputVerdictAgent } from "./catalog/verdicts.ts";
export { DETERMINISTIC_AGENTS } from "./catalog/deterministic.ts";

/** Every agent Harmony Verify ships, newest version of each. */
export function defaultRegistry(): AgentRegistry {
  const registry = new AgentRegistry();
  for (const agent of [...MODEL_AGENTS, outputVerdictAgent, ...DETERMINISTIC_AGENTS]) registry.register(agent);
  return registry;
}

/** Built once; the agents are stateless, so one instance serves every request. */
export const AGENTS = defaultRegistry();
