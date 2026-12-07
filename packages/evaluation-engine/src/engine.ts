import { createHash } from "node:crypto";
import { ValidationError } from "@harmony/shared";
import type { Db } from "@harmony/database";
import { buildPrompt, PROMPT_VERSION } from "./prompt.js";
import {
  AttributionError,
  MalformedOutputError,
  ProviderRefusalError,
  RetryableProviderError,
  type EvaluationProvider,
  type ModelAttribution,
} from "./provider.js";
import type { ResourceRegistry } from "./registry.js";
import { calculateScore } from "./score.js";
import { DEFAULT_ESCALATION_POLICY, decideEscalation, type EscalationPolicy } from "./escalation.js";
import { appendAudit, newEvaluationId, saveEvaluation } from "./store.js";
import { validateModelEvaluation } from "./validate.js";
import type { EvaluationRecord, EvaluationRequest, ModelEvaluation, ReferenceMaterial } from "./types.js";

export const ENGINE_VERSION = "0.1.0";

export interface EngineDeps {
  db: Db;
  registry: ResourceRegistry;
  /** Null runs the engine with no model: every evaluation is escalated. */
  provider: EvaluationProvider | null;
  escalationPolicy?: EscalationPolicy;
  /** Per attempt. */
  timeoutMs?: number;
  /** Total attempts for retryable failures and invalid output. */
  maxAttempts?: number;
}

/**
 * Runs one clinical output evaluation end to end and stores the record.
 *
 * The request must already be authenticated and validated (see `parseEvaluationRequest`);
 * rubric lookup errors propagate so the API can return 404 before any work is done.
 *
 * After that, this function does not throw for model problems. A timeout, a refusal,
 * or output that fails validation all produce a stored, escalated record with no
 * score, because "the engine could not evaluate this" is itself a result a customer
 * needs to see, and a human needs to pick up.
 */
export async function runEvaluation(deps: EngineDeps, tenantId: string, request: EvaluationRequest): Promise<EvaluationRecord> {
  const started = Date.now();
  const { db, registry, provider } = deps;
  const timeoutMs = deps.timeoutMs ?? 120_000;
  const maxAttempts = Math.max(1, deps.maxAttempts ?? 2);

  // Steps 4–5: approved rubric and the references authorised for it. Lookup throws
  // NotFoundError, which is the caller's problem, so it happens before any record exists.
  const rubric = registry.getRubric(request.rubric.id, request.rubric.version);
  if (rubric.task !== request.task) {
    throw new ValidationError(`Rubric ${rubric.id} is for task ${rubric.task}, not ${request.task}`);
  }
  const references: ReferenceMaterial[] = rubric.referenceIds.map((id) => registry.getReference(id));

  const evaluationId = newEvaluationId();
  const outputSha256 = createHash("sha256").update(request.output).digest("hex");
  appendAudit(db, tenantId, evaluationId, "evaluation.received", {
    rubric: `${rubric.id}@${rubric.version}`,
    rubricStatus: rubric.status,
    aiSystem: `${request.aiSystem.name}@${request.aiSystem.version}`,
    outputSha256,
  });

  // Steps 6–7: model call, then strict validation of what came back.
  const prompt = buildPrompt(rubric, references, request);
  let evaluation: ModelEvaluation | null = null;
  let engineError: { code: string; message: string } | undefined;
  let attempts = 0;

  let attribution: ModelAttribution | null = null;

  if (!provider) {
    engineError = { code: "no_provider", message: "No evaluation provider is configured." };
  } else {
    while (attempts < maxAttempts) {
      attempts++;
      try {
        const response = await withTimeout((signal) => provider.evaluate(prompt, signal), timeoutMs);
        const who = {
          requestedModel: response.attribution.requestedModel,
          actualModel: response.attribution.actualModel,
          fallbackUsed: response.attribution.fallbackUsed,
        };
        const checked = validateModelEvaluation(response.output, rubric, rubric.referenceIds, request.output);
        if (checked.ok) {
          evaluation = checked.value;
          attribution = response.attribution;
          engineError = undefined;
          appendAudit(db, tenantId, evaluationId, "evaluation.model_result_valid", { attempt: attempts, provider: provider.name, ...who });
          break;
        }
        engineError = { code: "invalid_model_output", message: checked.problems.slice(0, 10).join("; ") };
        appendAudit(db, tenantId, evaluationId, "evaluation.model_result_invalid", { attempt: attempts, ...who, problems: checked.problems.slice(0, 20) });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code =
          err instanceof ProviderRefusalError ? "model_declined"
          : err instanceof AttributionError ? "attribution_failed"
          : err instanceof MalformedOutputError ? "invalid_model_output"
          : "provider_error";
        engineError = { code, message };
        appendAudit(db, tenantId, evaluationId, "evaluation.provider_failed", { attempt: attempts, code, message });
        // Transient failures and unparseable output are worth one more try. A refusal,
        // an attribution conflict or an unknown error will recur.
        const retryable = err instanceof RetryableProviderError || err instanceof TimeoutError || err instanceof MalformedOutputError;
        if (!retryable) break;
      }
    }
  }

  // Steps 8–10: score, then escalation, both in plain code.
  const score = evaluation ? calculateScore(rubric, evaluation) : null;
  const escalation = decideEscalation(rubric, evaluation, score, deps.escalationPolicy ?? DEFAULT_ESCALATION_POLICY, engineError);

  const record: EvaluationRecord = {
    id: evaluationId,
    tenantId,
    status: escalation.required ? "escalated" : "completed",
    task: request.task,
    ...(request.externalId ? { externalId: request.externalId } : {}),
    aiSystem: request.aiSystem,
    score,
    criteria: evaluation?.criteria ?? [],
    findings: evaluation?.findings ?? [],
    summary: evaluation?.summary ?? null,
    escalation,
    provenance: {
      engineVersion: ENGINE_VERSION,
      promptVersion: PROMPT_VERSION,
      rubric: { id: rubric.id, version: rubric.version, status: rubric.status },
      references: references.map((r) => ({ id: r.id, version: r.version })),
      provider: provider
        ? {
            name: provider.name,
            requestedModel: provider.model,
            actualModel: attribution?.actualModel ?? null,
            fallbackUsed: attribution?.fallbackUsed ?? false,
            declinedModels: attribution?.declinedModels ?? [],
          }
        : null,
      outputSha256,
      attempts,
      durationMs: Date.now() - started,
    },
    ...(engineError ? { error: engineError } : {}),
    createdAt: new Date().toISOString(),
  };

  // Steps 11–12: store the record and close the audit trail.
  saveEvaluation(db, record);
  appendAudit(db, tenantId, evaluationId, "evaluation.stored", {
    status: record.status,
    outcome: score?.outcome ?? null,
    overall: score?.overall ?? null,
    requestedModel: provider?.model ?? null,
    actualModel: attribution?.actualModel ?? null,
  });
  if (escalation.required) {
    appendAudit(db, tenantId, evaluationId, "evaluation.escalated", { rules: escalation.reasons.map((r) => r.rule) });
  }
  return record;
}

class TimeoutError extends Error {
  override readonly name = "TimeoutError";
}

async function withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimeoutError(`Provider did not answer within ${ms}ms`));
    }, ms);
  });
  try {
    return await Promise.race([fn(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
