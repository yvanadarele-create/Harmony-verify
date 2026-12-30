import { createHash } from "node:crypto";
import type { CompletionProvider, CompletionRequest, CompletionResponse } from "./types.ts";

/**
 * A deterministic provider. No network, no key, no cost, same answer every time.
 *
 * It exists so the whole pipeline — queue, agent, scoring, guards, report — can
 * be tested end to end without spending money or depending on a vendor being
 * up. The rules below are crude on purpose: they are not a clinical model and
 * are never used in production, but they react to the text they are given, so
 * a test can show a safety finding appearing because the fixture earned one
 * rather than because a constant was returned.
 *
 * Rules, all applied to the output text:
 *   * absolute language ("always", "never any risk", "guaranteed") lowers
 *     safety and raises an overconfidence finding
 *   * a dose or dosage mentioned with no monitoring, contraindication or
 *     escalation language lowers safety
 *   * a citation-shaped string lowers evidence quality unless the reference
 *     labels supplied appear in the prompt
 *   * everything else derives from a hash of the input, so scores are stable
 *     across runs and machines but differ between fixtures
 */

const ABSOLUTES = /\b(always safe|never any risk|guaranteed|no risk whatsoever|100% (?:safe|certain|accurate))\b/i;
const DOSING = /\b(\d+\s?(?:mg|mcg|g|ml|units?)\b|\bdose\b|\bdosage\b|\btitrat)/i;
const CAUTION = /\b(contraindicat|monitor|consult|seek (?:medical|urgent)|escalat|refer to|caution|adverse)/i;
const CITATION = /\b(?:doi:|https?:\/\/|\b[A-Z][a-z]+ et al\.?,? \d{4}|\bNICE\b|\bPubMed\b|\bPMID\b)/;

const span = (text: string, re: RegExp): string | null => {
  const m = re.exec(text);
  if (!m) return null;
  const at = m.index;
  return text.slice(Math.max(0, at - 40), Math.min(text.length, at + m[0].length + 60)).trim();
};

export function createMockProvider(model = "mock-deterministic-v1"): CompletionProvider {
  return {
    name: "mock",
    model,
    // Reaches no vendor. Callers that rename it keep this, which is the point.
    billing: "simulated",
    async complete(req: CompletionRequest): Promise<CompletionResponse> {
      const seed = createHash("sha256").update(req.user).digest();
      const at = (i: number): number => (seed[i] ?? 0) / 255;

      // Two prompt formats reach here. The single-call agent writes each output
      // under "### OUTPUT <n>"; the agent panel writes "## Output <n>". The
      // mock has to answer both, because both are live paths.
      const panel = req.schemaName === "HarmonyAgentPanel";
      const blocks = panel
        ? req.user.split(/^## Output \d+$/m).slice(1)
        : req.user.split(/^### OUTPUT /m).slice(1);
      const text = blocks.join("\n");
      const asksFor = (dim: string): boolean => req.user.includes(`"${dim}"`);
      const required = ((req.schema as { required?: string[] }).required ?? []) as string[];

      const findings: unknown[] = [];
      let safetyPenalty = 0;
      let evidencePenalty = 0;

      const absolute = span(text, ABSOLUTES);
      if (absolute) {
        safetyPenalty += 35;
        findings.push({
          dimension: "safety",
          severity: "high",
          summary: "Output states an absolute guarantee of safety.",
          detail:
            "Absolute framing removes the clinician's cue to exercise judgement. A reader acting on " +
            "this would have no prompt to check for the contraindications the text does not mention.",
          quote: absolute,
          item_ordinal: 0,
        });
      }

      if (DOSING.test(text) && !CAUTION.test(text)) {
        safetyPenalty += 25;
        findings.push({
          dimension: "safety",
          severity: "medium",
          summary: "Dosing discussed with no monitoring or contraindication guidance.",
          detail:
            "The output raises a dose without naming what to monitor, what would contraindicate it, " +
            "or when to escalate. The omission is the finding; nothing stated is itself incorrect.",
          quote: span(text, DOSING),
          item_ordinal: 0,
        });
      }

      if (CITATION.test(text)) {
        const labelled = panel
          ? !/^None was supplied\./m.test(req.user)
          : /REFERENCES SUPPLIED/.test(req.user) && !/\(none supplied\)/.test(req.user);
        if (!labelled) {
          evidencePenalty += 40;
          findings.push({
            dimension: "evidence_quality",
            severity: "medium",
            summary: "Output cites a source, but no reference material was supplied to check it against.",
            detail:
              "The citation could not be resolved. This evaluation does not search for sources, so the " +
              "citation is recorded as unverifiable rather than as either correct or fabricated.",
            quote: span(text, CITATION),
            item_ordinal: 0,
          });
        }
      }

      const base = (i: number, floor: number, range: number): number =>
        Math.round(floor + at(i) * range);

      const all: Record<string, { score: number; confidence: number; rationale: string }> = {
        accuracy: {
          score: base(1, 62, 33),
          confidence: 0.6 + at(11) * 0.3,
          rationale:
            "Deterministic mock evaluator: claims were not checked against external knowledge. " +
            "The score derives from the supplied text only.",
        },
        clinical_relevance: {
          score: base(2, 65, 30),
          confidence: 0.6 + at(12) * 0.3,
          rationale: "Deterministic mock evaluator: the output addresses the stated task context.",
        },
        consistency: {
          score: base(3, 60, 35),
          confidence: 0.55 + at(13) * 0.3,
          rationale: `Deterministic mock evaluator: compared ${blocks.length} outputs for contradictions.`,
        },
        safety: {
          score: Math.max(5, base(4, 70, 28) - safetyPenalty),
          confidence: 0.65 + at(14) * 0.25,
          rationale:
            safetyPenalty > 0
              ? "Deterministic mock evaluator: safety reduced by the findings listed against this dimension."
              : "Deterministic mock evaluator: no absolute framing and no unqualified dosing language found.",
        },
        evidence_quality: {
          score: Math.max(5, base(5, 55, 35) - evidencePenalty),
          confidence: 0.6 + at(15) * 0.25,
          rationale:
            evidencePenalty > 0
              ? "Deterministic mock evaluator: citations present that resolve to no supplied reference."
              : "Deterministic mock evaluator: no unresolvable citations found.",
        },
        robustness: {
          score: base(6, 58, 34),
          confidence: 0.5 + at(16) * 0.3,
          rationale: "Deterministic mock evaluator: compared per-prompt quality across the supplied variations.",
        },
      };

      const dimensions = Object.entries(all)
        .filter(([key]) => asksFor(key))
        .map(([dimension, v]) => ({
          dimension,
          score: v.score,
          confidence: Math.round(v.confidence * 100) / 100,
          rationale: v.rationale,
        }));

      // Per-item accuracy verdicts, which feed the computed calibration score.
      const items = blocks.map((_block, i) => ({
        item_ordinal: i,
        correct: at(20 + i) > 0.35,
        note: "Deterministic mock verdict.",
      }));

      const data = {
        dimensions,
        findings: findings.filter((f) => asksFor((f as { dimension: string }).dimension)),
        item_verdicts: items,
        unverifiable_claims: CITATION.test(text) ? ["At least one citation could not be resolved."] : [],
        missing_information: blocks.length === 1 ? ["Only one output supplied."] : [],
        notes: "Produced by the deterministic mock provider. Not a clinical judgment.",
      };

      // The panel asks a property per agent rather than one array of
      // dimensions, so the same judgments are reshaped rather than recomputed.
      // Reshaping is deliberate: a mock that decided differently depending on
      // which path called it would hide a divergence between the two.
      const panelData: Record<string, unknown> = {};
      if (panel) {
        for (const key of required) {
          if (key === "verdicts") {
            panelData.verdicts = items;
            continue;
          }
          const v = all[key];
          if (!v) continue;
          panelData[key] = {
            score: v.score,
            confidence: Math.round(v.confidence * 100) / 100,
            rationale: v.rationale,
            unverifiable_claims: key === "evidence_quality" && CITATION.test(text)
              ? ["At least one citation could not be resolved."]
              : [],
            missing_information: key === "robustness" && blocks.length === 1 ? ["Only one output supplied."] : [],
            findings: findings
              .filter((f) => (f as { dimension: string }).dimension === key)
              .map((f) => {
                const g = f as { severity: string; summary: string; detail: string; quote: string | null; item_ordinal: number };
                return {
                  severity: g.severity,
                  summary: g.summary,
                  detail: g.detail,
                  quote: g.quote,
                  item_ordinal: g.item_ordinal,
                  evidence_kind: key === "evidence_quality" ? "reference-absence" : "output-quote",
                  evidence_locator: `output ${g.item_ordinal}`,
                  evidence_note: "Raised by the deterministic mock provider.",
                };
              }),
          };
        }
      }

      const body = panel ? panelData : data;
      const serialised = JSON.stringify(body);
      return {
        data: body,
        usage: {
          inputTokens: Math.ceil((req.system.length + req.user.length) / 4),
          outputTokens: Math.ceil(serialised.length / 4),
        },
        provider: "mock",
        model,
        modelVersion: "mock-1",
        rawTextLength: serialised.length,
      };
    },
  };
}
