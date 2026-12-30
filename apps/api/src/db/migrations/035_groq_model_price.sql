/*
 * A price for the model the deployment actually runs on.
 *
 * Without a row here the evaluation refuses to run at all, and that refusal is
 * deliberate: `costMillicents` returns null for an unpriced model, and the
 * pre-flight ceiling check in agents/evaluation.ts fails closed rather than
 * treating "cannot compute the cost" as "no ceiling to enforce". A limit that
 * disappears when it cannot be computed is not a limit.
 *
 * GroqCloud serves an OpenAI-compatible API, so the provider is `openai` and
 * the base URL points at Groq. The model id carries its own `openai/` prefix —
 * that is the id Groq publishes, not a second provider name — so there is no
 * collision with a model served by OpenAI itself.
 *
 * THE FIGURES, AND WHERE THEY COME FROM. Read by the founder from the model's
 * own page in the Groq console on 25 December 2026:
 *
 *     input  $0.33 per million tokens  →  33 cents  →  33000 millicents
 *     output $0.71 per million tokens  →  71 cents  →  71000 millicents
 *
 * Not from a third-party article: the widely republished figures for this
 * model were $0.15 and $0.60, which are less than half the real input price.
 * An evaluation report states what the evaluation cost, so a rate copied from
 * a blog would put a wrong number in front of a customer.
 *
 * Cached input is cheaper again ($0.17/M) and is deliberately NOT modelled
 * here: we cannot tell from the response which tokens were cached, so using
 * the cached rate would understate some bills and overstate others. The
 * uncached rate is the honest upper bound.
 */

INSERT INTO model_profiles
  (provider, model, display_name, input_millicents_per_mtok, output_millicents_per_mtok, active) VALUES
  ('openai', 'openai/gpt-oss-120b', 'GPT-OSS 120B (GroqCloud)', 33000, 71000, true)
ON CONFLICT (provider, model) DO NOTHING;
