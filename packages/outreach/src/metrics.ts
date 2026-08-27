import type { Pipeline } from "./types.js";

/**
 * The numbers that decide whether this is working.
 *
 * Emails sent is not one of them. It is recorded, and it is labelled here as what
 * it is — a measure of effort, not of progress. The funnel below is the scoreboard:
 * contacts that became conversations, and conversations that became working
 * relationships.
 */

export interface FunnelTarget {
  /** Contacts in the list. */
  imported: number;
  /** Contacts actually written to. */
  contacted: number;
  /** Replies that became a real exchange. */
  conversations: number;
  /** The end state: an active reviewer, or a paying pilot. */
  converted: number;
  convertedLabel: string;
}

/**
 * The north-star targets. Pipeline A is a funnel with a wide mouth: 2,000 names
 * yield 100 worth writing to. Pipeline B has no mouth at all — 20 companies, each
 * chosen deliberately, and a hit rate that has to be twenty times better because
 * there is no volume to hide behind.
 */
export const NORTH_STAR: Record<Pipeline, FunnelTarget> = {
  expert: {
    imported: 2_000,
    contacted: 100,
    conversations: 20,
    converted: 10,
    convertedLabel: "active reviewers",
  },
  customer: {
    imported: 20,
    contacted: 20,
    conversations: 5,
    converted: 1,
    convertedLabel: "signed pilot",
  },
};

export interface FunnelCounts {
  imported: number;
  qualified: number;
  contacted: number;
  responded: number;
  conversations: number;
  converted: number;
  /** Effort, not progress. Reported last and never used as a target. */
  messagesSent: number;
  bounced: number;
  unsubscribed: number;
}

export interface FunnelStage {
  name: string;
  actual: number;
  target: number;
  /** Conversion from the previous stage, as a percentage. */
  rate?: number;
  targetRate?: number;
  remaining: number;
}

export interface FunnelReport {
  pipeline: Pipeline;
  stages: FunnelStage[];
  /** Bounces plus unsubscribes over messages sent — the list-quality signal. */
  negativeRate: number;
  /** One sentence naming the stage that is actually blocking progress. */
  bottleneck: string;
  onTrack: boolean;
}

const pct = (numerator: number, denominator: number): number =>
  denominator === 0 ? 0 : (numerator / denominator) * 100;

export function funnel(pipeline: Pipeline, counts: FunnelCounts): FunnelReport {
  const target = NORTH_STAR[pipeline];
  const stages: FunnelStage[] = [
    {
      name: "imported",
      actual: counts.imported,
      target: target.imported,
      remaining: Math.max(0, target.imported - counts.imported),
    },
    {
      name: "contacted",
      actual: counts.contacted,
      target: target.contacted,
      rate: pct(counts.contacted, counts.imported),
      targetRate: pct(target.contacted, target.imported),
      remaining: Math.max(0, target.contacted - counts.contacted),
    },
    {
      name: "conversations",
      actual: counts.conversations,
      target: target.conversations,
      rate: pct(counts.conversations, counts.contacted),
      targetRate: pct(target.conversations, target.contacted),
      remaining: Math.max(0, target.conversations - counts.conversations),
    },
    {
      name: target.convertedLabel,
      actual: counts.converted,
      target: target.converted,
      rate: pct(counts.converted, counts.conversations),
      targetRate: pct(target.converted, target.conversations),
      remaining: Math.max(0, target.converted - counts.converted),
    },
  ];

  const negativeRate =
    counts.messagesSent === 0 ? 0 : (counts.bounced + counts.unsubscribed) / counts.messagesSent;

  return {
    pipeline,
    stages,
    negativeRate,
    bottleneck: findBottleneck(stages, counts, negativeRate),
    onTrack: stages.every((s) => s.remaining === 0),
  };
}

/**
 * Names the one stage worth working on.
 *
 * The earliest stage that is behind is the answer, because fixing a later one while
 * an earlier one starves is how a pipeline ends up with a perfect close rate on
 * three conversations.
 */
function findBottleneck(stages: FunnelStage[], counts: FunnelCounts, negativeRate: number): string {
  if (negativeRate > 0.03 && counts.messagesSent >= 20) {
    return `List quality: ${(negativeRate * 100).toFixed(1)}% of sends bounced or opted out. Fix the list before sending more.`;
  }
  for (const stage of stages) {
    if (stage.remaining > 0) {
      const rate = stage.rate !== undefined && stage.targetRate !== undefined
        ? ` Conversion into this stage is ${stage.rate.toFixed(1)}% against a target of ${stage.targetRate.toFixed(1)}%.`
        : "";
      return `${stage.remaining} short of ${stage.target} ${stage.name}.${rate}`;
    }
  }
  return "Every stage is at or above target.";
}

/** Plain-text rendering for the CLI and for a status email. */
export function renderFunnel(report: FunnelReport, counts: FunnelCounts): string {
  const lines = [`${report.pipeline === "expert" ? "Pipeline A — experts" : "Pipeline B — customers"}`, ""];
  for (const stage of report.stages) {
    const rate = stage.rate !== undefined ? `  (${stage.rate.toFixed(1)}% of previous stage)` : "";
    lines.push(`  ${stage.name.padEnd(16)} ${String(stage.actual).padStart(5)} / ${stage.target}${rate}`);
  }
  lines.push("");
  lines.push(`  messages sent    ${String(counts.messagesSent).padStart(5)}   (effort, not progress)`);
  lines.push(`  bounced          ${String(counts.bounced).padStart(5)}`);
  lines.push(`  unsubscribed     ${String(counts.unsubscribed).padStart(5)}`);
  lines.push("");
  lines.push(`  ${report.bottleneck}`);
  return lines.join("\n");
}
