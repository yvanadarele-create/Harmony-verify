/**
 * Controlled retrieval.
 *
 * Eight agents need overlapping knowledge: the rubric's wording, the customer's
 * references, published datasets. The tempting shortcut is to let each agent
 * import what it needs. Two things go wrong when you do.
 *
 * First, the knowledge drifts. Two agents that each keep their own copy of a
 * rubric criterion eventually disagree about what an 80 means, and the
 * disagreement surfaces as an inconsistent report rather than as a failing
 * test.
 *
 * Second, nothing is enforceable. "Agents may only read approved knowledge
 * sources" is a sentence in a policy document unless something refuses the
 * unapproved read. This module is that something: every agent gets a view
 * narrowed to the sources its governance block declares, and a read outside
 * them throws rather than returning empty.
 */

import type { PoolClient } from "pg";
import { criterionFor, RUBRIC, type DimensionKey, type RubricDefinition } from "../agent/rubric.ts";
import { KnowledgeAccessDenied, type KnowledgeAccess, type KnowledgeSource } from "./types.ts";

/** What a dataset lookup is allowed to return. Never the ground-truth label. */
export interface DatasetItemView {
  ordinal: number;
  candidateOutput: string;
  notes: string | null;
}

export interface KnowledgeBaseOptions {
  rubric?: RubricDefinition;
  /**
   * Supplied only where an agent is permitted to read a published dataset.
   * Omitted in the ordinary evaluation path, where no agent needs one — so a
   * dataset read in that path fails loudly instead of silently succeeding
   * against a stale copy.
   */
  datasets?: DatasetReader;
}

export interface DatasetReader {
  read(key: string, version: number): Promise<readonly DatasetItemView[]>;
}

/**
 * Reads a published dataset through the tenant-scoped connection.
 *
 * Only `status = 'published'` rows are visible, and the ground-truth column is
 * not selected. An agent that could read ground truth could also be graded
 * against material it had already seen, which would make every accuracy figure
 * meaningless.
 */
export function databaseDatasets(client: PoolClient): DatasetReader {
  return {
    async read(key, version) {
      const { rows } = await client.query<{ ordinal: number; candidate_output: string; notes: string | null }>(
        `SELECT di.ordinal, di.candidate_output, di.notes
           FROM dataset_items di
           JOIN datasets d ON d.id = di.dataset_id
          WHERE d.key = $1 AND d.version = $2 AND d.status = 'published'
          ORDER BY di.ordinal`,
        [key, version],
      );
      return rows.map((r) => ({ ordinal: r.ordinal, candidateOutput: r.candidate_output, notes: r.notes }));
    },
  };
}

/**
 * The shared store. One per evaluation, handed a narrowed view per agent.
 */
export class KnowledgeBase {
  private readonly rubric: RubricDefinition;
  private readonly datasets: DatasetReader | null;
  /** Every read, in order, for the run trace. */
  readonly reads: { agentId: string; source: KnowledgeSource; detail: string }[] = [];

  constructor(opts: KnowledgeBaseOptions = {}) {
    this.rubric = opts.rubric ?? RUBRIC;
    this.datasets = opts.datasets ?? null;
  }

  /**
   * A view for one agent, refusing anything outside `allowed`.
   *
   * The agent id is carried so a denial names the agent that overreached, and
   * so the trace says which agent read what.
   */
  viewFor(agentId: string, allowed: readonly KnowledgeSource[]): KnowledgeAccess {
    const permitted = new Set(allowed);
    const base = this;
    return {
      criterion(dimension: DimensionKey) {
        if (!permitted.has("rubric")) throw new KnowledgeAccessDenied(agentId, "the rubric");
        const c = criterionFor(dimension);
        base.reads.push({ agentId, source: "rubric", detail: dimension });
        return {
          label: c.label,
          definition: c.definition,
          howEvaluated: c.howEvaluated,
          evidenceRequirement: c.evidenceRequirement,
          anchors: c.scale.anchors,
        };
      },
      async dataset(key: string, version: number) {
        if (!permitted.has("approved-dataset")) throw new KnowledgeAccessDenied(agentId, `dataset ${key}`);
        if (!base.datasets) {
          throw new KnowledgeAccessDenied(
            agentId,
            `dataset ${key}, which this evaluation was not given a reader for`,
          );
        }
        const items = await base.datasets.read(key, version);
        base.reads.push({ agentId, source: "approved-dataset", detail: `${key}@${version} (${items.length} items)` });
        return items;
      },
    };
  }

  get rubricDefinition(): RubricDefinition {
    return this.rubric;
  }
}
