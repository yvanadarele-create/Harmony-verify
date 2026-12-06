import type { Db } from "../db/pool.ts";
import type { Config } from "../config.ts";
import type { Logger } from "../lib/log.ts";
import {
  backfillRetention,
  eraseEvaluationContent,
  expiredEvaluations,
  recordAudit,
} from "../db/repositories.ts";

/**
 * The retention sweep.
 *
 * A retention policy that is written down and never runs is not a retention
 * policy; it is a sentence in a contract that is false. This is the part that
 * makes it true.
 *
 * It erases content whose retention date has passed, using exactly the same
 * privileged function the customer-facing deletion route uses — so there is
 * one definition of what erasure means, and a policy sweep cannot quietly
 * leave behind something a customer request would have removed.
 *
 * Each erasure is its own transaction. A batch of a hundred that failed
 * halfway through a single transaction would roll back the ninety-nine that
 * worked, and the next sweep would start again from the same poisoned row.
 */

export interface RetentionSweepResult {
  backfilled: number;
  erased: number;
  failed: number;
}

export async function runRetentionSweep(deps: {
  db: Db;
  config: Config;
  log: Logger;
}): Promise<RetentionSweepResult> {
  const { db, config, log } = deps;

  // Rows written before retention existed carry no date. A policy that
  // silently exempts everything older than itself is not a policy, so they
  // are given one from their own creation date and their organization's
  // current setting.
  const backfilled = await db.withSystem((tx) => backfillRetention(tx, config.retention.defaultDays));
  if (backfilled > 0) {
    log.info("retention: backfilled rows that predate the policy", { rows: backfilled });
  }

  const due = await db.withSystem((tx) => expiredEvaluations(tx, config.retention.purgeBatch));
  if (due.length === 0) return { backfilled, erased: 0, failed: 0 };

  let erased = 0;
  let failed = 0;

  for (const row of due) {
    try {
      // Scoped to the row's own organization, which is also what the erasure
      // function checks internally. It runs as the owner, so row-level
      // security does not constrain it and the scope has to be explicit.
      const outcome = await db.withOrg(row.organizationId, async (tx) => {
        const result = await eraseEvaluationContent(tx, row.id, "retention-policy");
        if (result.erased) {
          await recordAudit(tx, {
            actorType: "system",
            actorId: "retention",
            action: "evaluation.content_erased",
            targetType: "evaluation",
            targetId: row.id,
            outcome: "allowed",
            metadata: {
              reason: "retention-policy",
              retentionUntil: row.retentionUntil,
              itemsErased: result.items,
              referencesErased: result.references,
              reportsErased: result.reports,
            },
          });
        }
        return result;
      });
      if (outcome.erased) erased += 1;
    } catch (err) {
      // One row that cannot be erased must not stop the rest of the sweep,
      // and must not be silent either: content past its date that is still
      // here is the thing this job exists to prevent.
      failed += 1;
      log.error("retention: could not erase an expired evaluation", {
        evaluationId: row.id,
        retentionUntil: row.retentionUntil,
        err,
      });
    }
  }

  log.info("retention sweep finished", { due: due.length, erased, failed, backfilled });
  return { backfilled, erased, failed };
}
