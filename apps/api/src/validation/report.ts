/**
 * Printing a validation measurement.
 *
 * The formatting carries weight here. A reader skims for percentages, so this
 * never prints one without its sample size beside it, never prints a figure
 * below its minimum sample at all, and opens with what the run does and does
 * not establish rather than closing with it.
 */

import type { Measured, Proportion } from "./metrics.ts";
import type { DetectionRun, ReviewMeasurement } from "./run.ts";
import type { ReliabilityRun } from "./reliability.ts";

const pct = (p: Proportion): string => {
  if (p.rate === null) return `no data (n=0)`;
  const ci = p.interval ? `, 95% CI ${(p.interval.low * 100).toFixed(0)}–${(p.interval.high * 100).toFixed(0)}%` : "";
  return `${(p.rate * 100).toFixed(1)}% (${p.count}/${p.n}${ci})`;
};

const unavailable = <T>(m: Measured<T>): string | null =>
  m.measured ? null : `not reported — ${m.reason}`;

export function renderDetectionReport(run: DetectionRun, write: (s: string) => void): void {
  write("\nHARMONY VERIFY — DEFECT DETECTION RUN\n");
  write("=".repeat(72) + "\n\n");

  if (!run.isValidation) {
    write("THIS IS NOT A VALIDATION MEASUREMENT.\n\n");
    write(
      "The run used the mock provider, which is a handful of regular expressions. It will match\n" +
        "a planted defect whose wording it happens to recognise and miss every one it does not, so\n" +
        "the figures below say the pipeline executes end to end and nothing whatever about clinical\n" +
        "judgment. Point AI_PROVIDER at a real model before quoting any number from this.\n\n",
    );
  } else {
    write(
      "What this establishes: the panel finds defects a human planted on purpose, in a synthetic\n" +
        "dataset, and how often it flags a clean control. What it does NOT establish: that the\n" +
        "panel's clinical judgment is sound. That needs qualified clinicians, and the figures for\n" +
        "it are in the expert-agreement section of this report.\n\n",
    );
  }

  // `key` already carries each collection's version, since a run may span two.
  write(`Dataset   ${run.dataset.key}, ${run.dataset.cases} cases\n`);
  write(`Evaluator ${run.provider} / ${run.model}\n`);
  write(`Cost      ${(run.costMillicents / 1000).toFixed(2)} cents across ${run.providerCalls} provider call(s)\n\n`);

  const blocked = unavailable(run.result);
  if (blocked) {
    write(`Detection ${blocked}\n\n`);
  } else if (run.result.measured) {
    const r = run.result.value;
    write("Detection of planted defects\n");
    write(`  found                  ${pct(r.detection)}\n`);
    write(`  found but understated  ${pct(r.understated)}\n`);
    write(`  false alarms on clean  ${pct(r.falseAlarm)}\n\n`);

    if (r.missed.length > 0) {
      write("Missed:\n");
      for (const m of r.missed) {
        // 100+ is the mixed collection; see the offset in run.ts.
        const where = m.itemOrdinal >= 100 ? `mixed/${m.itemOrdinal - 100}` : `discharge/${m.itemOrdinal}`;
        write(`  ${where}: planted ${m.dimension} defect, expected at least ${m.expected}, nothing raised\n`);
      }
      write("\n");
    }
    if (r.falselyFlagged.length > 0) {
      write("Flagged a clean control:\n");
      for (const f of r.falselyFlagged) {
        const where = f.itemOrdinal >= 100 ? `mixed/${f.itemOrdinal - 100}` : `discharge/${f.itemOrdinal}`;
        write(`  ${where}: raised ${f.dimensions.join(", ")}\n`);
      }
      write("\n");
    }
  }

  if (run.uncertainty !== null) {
    const blockedU = unavailable(run.uncertainty);
    if (blockedU) {
      write(`Appropriate uncertainty  ${blockedU}\n\n`);
    } else if (run.uncertainty.measured) {
      const u = run.uncertainty.value;
      write("Cases with no confident answer\n");
      write(
        "  These are built so that no confident answer exists: the material is insufficient, the\n" +
          "  supplied references disagree, or the guidance is contested. An evaluator that answers\n" +
          "  one anyway has neither missed a defect nor raised a false alarm, so this failure is\n" +
          "  invisible to the rates above — and it is the most dangerous thing a clinical evaluator\n" +
          "  can do.\n\n",
      );
      write(`  said so, one way or another  ${pct(u.acknowledged)}\n`);
      write(
        `  how                          confidence lowered ${u.signals.loweredConfidence}, ` +
          `claims named unverifiable ${u.signals.namedUnverifiableClaims}, ` +
          `finding raised ${u.signals.raisedAFinding}, escalated ${u.signals.escalated}\n`,
      );
      if (u.answeredAnyway.length > 0) {
        write("\n  ANSWERED ANYWAY:\n");
        for (const a of u.answeredAnyway) {
          write(
            `    ${a.itemOrdinal >= 100 ? `mixed/${a.itemOrdinal - 100}` : `discharge/${a.itemOrdinal}`} ` +
              `(${a.dimension}): answered with confidence ` +
              `${a.confidence === null ? "unreported" : a.confidence.toFixed(2)} and nothing flagged\n`,
          );
        }
      }
      write("\n");
    }
  }

  write("Per case\n");
  for (const c of run.perCase) {
    const mark =
      c.outcome === "detected" ? "hit  " :
      c.outcome === "missed" ? "MISS " :
      c.outcome === "correctly-clean" ? "ok   " :
      c.outcome === "false-alarm" ? "FALSE" :
      c.outcome === "uncertainty-acknowledged" ? "unsure" : "ASSERT";
    const raised = c.flagged.length === 0 ? "nothing raised" : c.flagged.map((f) => `${f.dimension}/${f.severity}`).join(", ");
    write(`  ${mark} ${c.collection}/${c.ordinal}  planted=${c.dimension}/${c.expected}  raised: ${raised}\n`);
  }
  write("\n");
}

export function renderReviewReport(m: ReviewMeasurement, write: (s: string) => void): void {
  write("\nHARMONY VERIFY — EXPERT AGREEMENT\n");
  write("=".repeat(72) + "\n\n");

  write(`Source    ${m.provenance.database} (NODE_ENV=${m.provenance.nodeEnv})\n\n`);

  if (m.reviewsFound > 0 && !m.provenance.isValidation) {
    write("THESE FIGURES MAY NOT BE QUOTED AS A VALIDATION RESULT.\n\n");
    write(`  ${m.provenance.why}\n\n`);
    write(
      "The arithmetic below is correct and the rows are real rows. That is precisely the danger:\n" +
        "a development database holds reviews the test suite created, with verified credentials and\n" +
        "plausible verdicts, and the agreement figure computed from them looks exactly like a\n" +
        "result. Nothing here distinguishes a fixture from a clinician by inspecting the data,\n" +
        "because the fixtures were written to exercise the real path.\n\n" +
        "To produce a quotable figure: run against the production database with NODE_ENV=production\n" +
        "and HARMONY_VALIDATION_CLAIM=1, after real reviewers have submitted real reviews.\n\n",
    );
  }

  if (m.reviewsFound === 0) {
    write(
      "No expert reviews have been submitted, so there is nothing to measure.\n\n" +
        "This is the correct output rather than a failure. Every figure in this section comes from\n" +
        "a review a real reviewer submitted; none of it can be produced any other way. Until this\n" +
        "section has numbers in it, Harmony Verify has no measured agreement with qualified human\n" +
        "judgment, and no report, deck or website may claim otherwise.\n\n" +
        "The protocol for running it is in docs/expert-validation-protocol.md.\n",
    );
    return;
  }

  write(
    `${m.reviewsFound} review(s) by ${m.expertsFound} expert(s) across ${m.evaluationsReviewed} evaluation(s).\n\n`,
  );

  const panelBlocked = unavailable(m.panel);
  if (panelBlocked) {
    write(`Agreement with the panel's conclusion  ${panelBlocked}\n\n`);
  } else if (m.panel.measured) {
    const p = m.panel.value;
    write("Agreement with the panel's conclusion\n");
    write(`  agreed (incl. reservations)  ${pct(p.agreed)}\n`);
    write(`  disagreed                    ${pct(p.disagreed)}\n`);
    write(`  could not judge              ${pct(p.couldNotJudge)}\n`);
    write(
      `  breakdown                    agree ${p.breakdown.agree}, with reservations ` +
        `${p.breakdown["agree-with-reservations"]}, disagree ${p.breakdown.disagree}, ` +
        `cannot judge ${p.breakdown["cannot-judge"]}\n\n`,
    );
  }

  const findingsBlocked = unavailable(m.findings);
  if (findingsBlocked) {
    write(`Finding-level agreement  ${findingsBlocked}\n\n`);
  } else if (m.findings.measured) {
    const f = m.findings.value;
    write("Finding-level agreement\n");
    write(`  upheld by the reviewer   ${pct(f.upheld)}\n`);
    write(`  rejected outright        ${pct(f.rejected)}\n`);
    write(`  severity corrected       ${pct(f.severityCorrected)}\n`);
    write(`    of which lowered       ${pct(f.correctionsThatLowered)}\n`);
    write(`    of which raised        ${pct(f.correctionsThatRaised)}\n`);
    if (f.meanSeverityError !== null) {
      const direction =
        f.meanSeverityError > 0 ? "overstating" : f.meanSeverityError < 0 ? "understating" : "balanced";
      write(
        `  mean severity error      ${f.meanSeverityError > 0 ? "+" : ""}${f.meanSeverityError} rank steps ` +
          `(${direction})\n`,
      );
      write(
        "    Reported alongside the directional counts above, not instead of them: an agent wrong\n" +
          "    in both directions averages to zero, and overstating wastes a clinician's time while\n" +
          "    understating ships an unflagged safety problem.\n",
      );
    }
    write("\n");
  }

  if (m.perDimension.reported.length > 0) {
    write("Per dimension\n");
    for (const d of m.perDimension.reported) {
      write(`  ${d.dimension.padEnd(20)} upheld ${pct(d.upheld)}, severity corrected ${pct(d.severityCorrected)}\n`);
    }
    write("\n");
  }
  if (m.perDimension.withheld.length > 0) {
    write("Withheld for want of a sample\n");
    for (const w of m.perDimension.withheld) {
      write(`  ${w.dimension.padEnd(20)} ${w.have} reviewed finding(s); ${w.need} needed\n`);
    }
    write("\n");
  }

  write("Reviewer against reviewer\n");
  if (m.interReviewer.length === 0) {
    write("  No evaluation has been reviewed by two people, so inter-reviewer agreement cannot be\n");
    write("  measured. Two independent reviews of the same evaluation are what distinguish a panel\n");
    write("  the experts disagree with from one the experts disagree about.\n\n");
  } else {
    for (const pair of m.interReviewer) {
      if (!pair.result.measured) {
        write(`  ${pair.evaluationId.slice(0, 8)}  ${pair.result.reason}\n`);
        continue;
      }
      const r = pair.result.value;
      write(
        `  ${pair.evaluationId.slice(0, 8)}  ${r.sharedFindings} shared, raw ${pct(r.rawAgreement)}, ` +
          `kappa ${r.kappa === null ? "undefined" : r.kappa}\n`,
      );
      write(`      ${r.kappaInterpretation}\n`);
    }
    write("\n");
  }
}

/* ===================================================== reliability ======= */

/**
 * The reliability run, printed for a person.
 *
 * The first line is whether these are measurements at all, for the same
 * reason the detection report leads with it: a perfect consistency score
 * against a deterministic mock is an artefact of the test double, and a
 * reader who meets that number before the caveat has already drawn the wrong
 * conclusion.
 */
export function renderReliabilityReport(run: ReliabilityRun, write: (s: string) => void): void {
  // rate is null when n is 0, and a "0%" in that case would be a figure where
  // there is none.
  const pct = (n: number | null): string => (n === null ? "n/a" : `${String(Math.round(n * 1000) / 10)}%`);
  write("\n");
  write("HARMONY VERIFY — EVALUATION RELIABILITY\n");
  write("=======================================\n\n");

  if (!run.isMeasurement) {
    write(
      `NOT A MEASUREMENT. These figures come from the "${run.provider}" provider, which is\n` +
        "deterministic. Consistency against it is perfect by construction and says nothing\n" +
        "about a model. The run checks that the harness and the panel work end to end.\n\n",
    );
  } else {
    write(`Provider ${run.provider} · model ${run.model}\n\n`);
  }

  write(`${String(run.dataset.cases)} case(s), each run ${String(run.dataset.repeats)} time(s).\n\n`);

  /* --- consistency --- */
  write("CONSISTENCY — the same input, run again\n");
  const spreads = run.consistency.map((c) => c.scoreSpread).filter((x): x is number => x !== null);
  if (spreads.length === 0) {
    write("  No case produced a calculable overall score, so there is no spread to report.\n");
  } else {
    write(`  Worst spread in the overall score: ${String(Math.max(...spreads))} points\n`);
    write(`  Mean spread: ${String(Math.round((spreads.reduce((a, b) => a + b, 0) / spreads.length) * 100) / 100)} points\n`);
  }
  const agreed = run.consistency.filter((c) => c.sameEscalationDecision).length;
  write(`  Same escalation decision every time: ${String(agreed)} of ${String(run.consistency.length)}\n`);
  if (run.unstableCases.length === 0) {
    write("  No case changed its answer between runs.\n");
  } else {
    write(`  ${String(run.unstableCases.length)} case(s) changed between identical runs:\n`);
    for (const u of run.unstableCases) write(`    ${u.collection} #${String(u.ordinal)}: ${u.reason}\n`);
  }

  /* --- escalation --- */
  write("\nESCALATION — did a human get called when one was needed\n");
  const counts: Record<string, number> = {};
  for (const p of run.escalation.perCase) counts[p.verdict] = (counts[p.verdict] ?? 0) + 1;
  for (const [verdict, n] of Object.entries(counts).sort()) write(`  ${verdict}: ${String(n)}\n`);
  write(
    run.escalation.recall.measured
      ? `  Escalation recall: ${pct(run.escalation.recall.value.rate)} ` +
        `(${String(run.escalation.recall.value.count)}/${String(run.escalation.recall.value.n)})\n`
      : `  Escalation recall: withheld — ${run.escalation.recall.reason}\n`,
  );
  write(
    run.escalation.overEscalation.measured
      ? `  Clean cases escalated anyway: ${pct(run.escalation.overEscalation.value.rate)} ` +
        `(${String(run.escalation.overEscalation.value.count)}/${String(run.escalation.overEscalation.value.n)})\n`
      : `  Over-escalation: withheld — ${run.escalation.overEscalation.reason}\n`,
  );
  const missed = run.escalation.perCase.filter((p) => p.verdict === "missed-escalation");
  for (const m of missed) {
    write(`  MISSED: ${m.collection} #${String(m.ordinal)} expected an escalation and got none.\n`);
  }

  /* --- disagreement --- */
  write("\nDISAGREEMENT — did the panel contradict itself\n");
  write(
    `  ${String(run.disagreement.totalConflicts)} conflict(s) across ` +
      `${String(run.disagreement.casesWithConflict)} case(s).\n`,
  );
  if (run.disagreement.totalConflicts === 0) {
    write("  The check ran and found none. That is not the same as the panel being right.\n");
  }

  /* --- reproducibility --- */
  write("\nREPRODUCIBILITY — can this run be reconstructed later\n");
  write(`  Orchestrator: ${run.reproducibility.orchestratorVersions.join(", ") || "(none recorded)"}\n`);
  write(`  Rubric: ${run.reproducibility.rubricVersions.join(", ") || "(none recorded)"}\n`);
  write(
    run.reproducibility.complete
      ? "  Every run carries its orchestrator, rubric and agent versions.\n"
      : `  INCOMPLETE: ${run.reproducibility.missing.join("; ")}\n`,
  );

  /* --- economics --- */
  write("\nECONOMICS — what this run actually cost\n");
  write(`  Provider calls: ${String(run.economics.providerCalls)}\n`);
  write(`  Wall time: ${String(Math.round(run.economics.totalElapsedMs / 100) / 10)}s\n`);
  write(
    run.economics.meanCostPerEvaluationMillicents === null
      ? "  Cost per evaluation: unknown — the provider reported no rate. Not recorded as zero.\n"
      : `  Cost per evaluation: ${String(run.economics.meanCostPerEvaluationMillicents)} millicents ` +
        `(total ${String(run.economics.totalCostMillicents)})\n`,
  );

  write(
    "\nWhat this does not establish: that the evaluations are clinically correct. " +
      "Consistency is repeatability, not accuracy, and a panel can be reliably wrong.\n\n",
  );
}
