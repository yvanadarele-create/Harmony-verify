/**
 * Rebuilding a report once a clinician has signed it off.
 *
 * The report served to a customer is already merged with reviews at read
 * time, so this is not about what they see. It is about the stored record: a
 * document that is versioned and reproducible should have a version that
 * CONTAINS the sign-off, not only a rendering that happens to include it. An
 * auditor asking "what did the report say on the 3rd" should get an answer
 * from storage.
 *
 * It runs in the worker rather than in the expert's request because an expert
 * is not a member of the customer's organization. Here the work happens
 * inside that organization's own scope, exactly as the evaluation did.
 *
 * The agent's conclusions are not recomputed. The stored document is taken as
 * it stands and the review applied to it, so a refresh cannot change a score;
 * it can only add what a reviewer said.
 */

import { applyReviewsToReport, renderReportText } from "../reports/build.ts";
import {
  completeJob,
  findReport,
  reviewsForEvaluation,
  saveReport,
  type ClaimedJob,
} from "../db/repositories.ts";
import type { Db } from "../db/pool.ts";
import type { Logger } from "../lib/log.ts";

export type RefreshOutcome =
  | "refreshed"
  | "no-report"
  | "no-reviews"
  | "already-current";

export async function refreshReport(
  job: ClaimedJob,
  db: Db,
  log: Logger,
): Promise<RefreshOutcome> {
  return db.withOrg(job.organizationId, async (tx) => {
    const current = await findReport(tx, job.evaluationRequestId);
    if (!current) {
      // The evaluation was erased, or the report never got written. Neither
      // is an error worth retrying.
      await completeJob(tx, job.id);
      return "no-report";
    }

    const reviews = await reviewsForEvaluation(tx, job.evaluationRequestId);
    if (reviews.length === 0) {
      await completeJob(tx, job.id);
      return "no-reviews";
    }

    // A second refresh for the same evaluation must not write an identical
    // version. Versions are an audit trail; padding it with duplicates makes
    // it harder to read, not more complete.
    if (
      current.document.clinicalReview.status === "reviewed" &&
      current.document.clinicalReview.reviewerCount === reviews.length
    ) {
      await completeJob(tx, job.id);
      return "already-current";
    }

    const merged = applyReviewsToReport(current.document, reviews);
    const version = await saveReport(tx, job.evaluationRequestId, merged, renderReportText(merged));
    await completeJob(tx, job.id);

    log.info("report refreshed with clinical review", {
      evaluationId: job.evaluationRequestId,
      version,
      reviewers: reviews.length,
    });
    return "refreshed";
  });
}
