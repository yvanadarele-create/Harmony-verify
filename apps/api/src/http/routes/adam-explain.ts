/**
 * Talking to Adam about a verification it has already done.
 *
 * The constraint that shapes this route is that it must never produce
 * plausible prose when there is no model behind it. A chat panel that answers
 * is the most convincing thing on the site, so a chat panel answering from a
 * stub would be the most convincing lie on the site. Three states, and each
 * one is distinguishable by the caller:
 *
 *   - a real provider, reached with the organization's own key: a real answer;
 *   - a stored key that will not open: refused, saying exactly that;
 *   - no provider, or only a simulated one: refused, saying exactly that.
 *
 * The third is the one worth dwelling on. This deployment runs the mock
 * provider, which returns deterministic text that reads like an answer. Every
 * provider declares `billing`, and anything that does not reach a vendor must
 * say "simulated" — so this route can refuse it rather than dress it up. The
 * check is on that declaration and not on the provider's name, because a name
 * is configuration and several test doubles deliberately carry a vendor's.
 */

import { findVerification, loadSignals } from "../../db/adam.ts";
import {
  ADAM_SYSTEM_PROMPT,
  EXPLAIN_SCHEMA,
  EXPLAIN_SCHEMA_NAME,
  composeExplainPrompt,
  type ExplainTurn,
} from "../../adam/explain.ts";
import { imageAnswer } from "../../adam/answer.ts";
import { createProviderResolver } from "../../providers/for-organization.ts";
import { createProvider, ProviderNotConfigured, withResilience } from "../../providers/index.ts";
import type { CompletionProvider } from "../../providers/types.ts";
import { BadRequest, NotFound, ServiceUnavailable } from "../../lib/errors.ts";
import { tryParse, uuid } from "../../lib/validate.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import { readJsonBody, type Router } from "../router.ts";
import type { Deps } from "../deps.ts";

const MAX_QUESTION = 2000;
const MAX_TURNS = 20;

/** Why no answer is possible, in words a reader can act on. */
const NO_PROVIDER =
  "Adam cannot talk about this result yet, because no model provider is connected. " +
  "Adam reads files without one — that is what produced the findings you can see — " +
  "but putting them into conversation needs a language model. Connect your own " +
  "provider key under provider credentials and ask again.";

const UNUSABLE_CREDENTIAL =
  "The model-provider key stored for your organization could not be used, so Adam " +
  "cannot answer. Nothing was sent to any other account. Store the key again and retry.";

function parseTurns(raw: unknown): ExplainTurn[] {
  if (!Array.isArray(raw)) return [];
  const turns: ExplainTurn[] = [];
  for (const item of raw.slice(-MAX_TURNS)) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const role = rec["role"];
    const text = rec["text"];
    if ((role !== "user" && role !== "adam") || typeof text !== "string") continue;
    const trimmed = text.trim();
    if (trimmed.length === 0) continue;
    turns.push({ role, text: trimmed.slice(0, MAX_QUESTION) });
  }
  return turns;
}

export function registerAdamExplainRoutes(router: Router, deps: Deps): void {
  // The deployment's own provider, if it has one. Built once, and a missing
  // one is a state rather than a crash: the rest of Adam works without it.
  let platform: CompletionProvider | null = null;
  try {
    platform = withResilience(createProvider(deps.config), {
      timeoutMs: deps.config.ai.timeoutMs,
      maxAttempts: deps.config.ai.maxAttempts,
      log: deps.log,
      overallTimeoutMs: deps.config.ai.timeoutMs * 3,
    });
  } catch (err) {
    if (!(err instanceof ProviderNotConfigured)) throw err;
  }

  const providerFor = createProviderResolver({
    db: deps.db,
    config: deps.config,
    log: deps.log,
    platform,
    overallTimeoutMs: deps.config.ai.timeoutMs * 3,
  });

  /**
   * Ask Adam about one verification.
   *
   * Scoped to a verification on purpose. A free-floating chat would have
   * nothing to ground an answer in, and an ungrounded Adam is precisely the
   * thing this product cannot ship.
   */
  router.post("/v1/adam/verifications/:id/explain", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "adam:read");
    deps.limiter.check(`adam-explain:${p.organizationId}`);

    // Not a uuid cannot name a row, so a 404 rather than a 422: it also
    // declines to confirm which ids exist.
    const parsed = tryParse(uuid(), ctx.params["id"]);
    if (!parsed.ok) throw new NotFound("No verification with that id.");

    const body = (await readJsonBody(ctx.req)) as Record<string, unknown>;
    const question = typeof body["question"] === "string" ? body["question"].trim() : "";
    if (question.length === 0) {
      throw new BadRequest('Send a question, as {"question": "…"}.');
    }
    if (question.length > MAX_QUESTION) {
      throw new BadRequest(`Keep the question under ${MAX_QUESTION} characters.`);
    }
    const history = parseTurns(body["history"]);

    // Org-scoped, so another organization's verification is simply not there.
    const found = await deps.db.withOrg(p.organizationId, async (tx) => {
      const row = await findVerification(tx, parsed.value);
      if (!row) return null;
      return { row, signals: await loadSignals(tx, row.id) };
    });
    if (!found) throw new NotFound("No verification with that id.");

    const resolved = await providerFor(p.organizationId);
    if (resolved.kind === "unusable") {
      deps.log.error("explain refused: stored credential could not be opened", {
        organizationId: p.organizationId,
        provider: resolved.providerName,
      });
      throw new ServiceUnavailable(UNUSABLE_CREDENTIAL);
    }

    const provider = resolved.provider;
    // No provider at all, or one that never reaches a vendor. Both produce
    // nothing honest to say, and a simulated answer here would be worse than
    // silence: it would read exactly like a real one.
    if (provider === null || provider.billing !== "billable") {
      throw new ServiceUnavailable(NO_PROVIDER);
    }

    const { system, user } = composeExplainPrompt({
      kind: found.row.kind,
      outcome: found.row.outcome,
      statementVerdict: found.row.statementVerdict ?? null,
      answer: found.row.kind === "image" && found.signals.length > 0 ? imageAnswer(found.signals) : null,
      signals: found.signals,
      question,
      history,
    });

    // 2,000 because a reasoning model spends part of the allowance thinking, and
    // running out is an error rather than a short answer.
    const controller = new AbortController();
    const reply = await provider.complete(
      { system, user, schema: EXPLAIN_SCHEMA as never, schemaName: EXPLAIN_SCHEMA_NAME, maxOutputTokens: 2000 },
      controller.signal,
    );

    const data = reply.data as { reply?: unknown; answered?: unknown };
    const text = typeof data.reply === "string" ? data.reply : "";
    if (text.trim().length === 0) {
      throw new ServiceUnavailable("Adam did not produce an answer. Please ask again.");
    }

    sendData(ctx.res, 200, {
      reply: text,
      answered: data.answered === true,
      // So an interface can say whose account answered, which matters when it
      // is the customer's own key being spent.
      spentOn: resolved.kind === "byok" ? "your-own-key" : "platform",
      model: provider.model,
    });
  });

  /**
   * Whether Adam can hold a conversation at all, so an interface can show the
   * right thing before a reader types into a box that will refuse them.
   */
  router.get("/v1/adam/explain/availability", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "adam:read");
    const resolved = await providerFor(p.organizationId);

    const provider = resolved.kind === "unusable" ? null : resolved.provider;
    const available = provider !== null && provider.billing === "billable";

    sendData(ctx.res, 200, {
      available,
      reason: available
        ? null
        : resolved.kind === "unusable"
          ? UNUSABLE_CREDENTIAL
          : NO_PROVIDER,
      usingOwnKey: resolved.kind === "byok",
      promptVersion: ADAM_SYSTEM_PROMPT.length,
    });
  });
}
