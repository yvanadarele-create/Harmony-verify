/**
 * The gate on database-backed suites.
 *
 * Six test files need a migrated PostgreSQL and skip themselves without one.
 * That is right for a contributor who has not set one up — but it meant that
 * `pnpm test` at the repository root ran 310 of 504 tests and reported
 * success, because turbo stripped DATABASE_URL from the environment. A suite
 * that quietly drops a third of itself is reporting safety it never checked,
 * which is the one failure mode a verification product cannot afford in its
 * own tooling.
 *
 * So the skip stays available and stops being silent:
 *
 *   * without DATABASE_URL, each suite prints why it skipped, and
 *   * with REQUIRE_DB_TESTS=1 the absence is a hard failure instead.
 *
 * CI sets REQUIRE_DB_TESTS=1. A developer running locally sets neither and
 * gets the unit tests with a visible note about what was not run.
 */

export const DATABASE_URL = process.env["DATABASE_URL"];
export const ADMIN_DATABASE_URL = process.env["ADMIN_DATABASE_URL"];

const REQUIRED = process.env["REQUIRE_DB_TESTS"] === "1";

if (REQUIRED && !DATABASE_URL) {
  throw new Error(
    "REQUIRE_DB_TESTS=1 but DATABASE_URL is not set, so every database-backed suite would " +
      "have skipped and the run would still have reported success. Point DATABASE_URL at a " +
      "migrated database as the harmony_app role, or unset REQUIRE_DB_TESTS to run the unit " +
      "tests only.",
  );
}

/**
 * Announces a skip, once per suite, so it appears in the run's output.
 *
 * `describe.skip` on its own produces a line that reads like a pass to anyone
 * scanning the summary.
 */
export function announceSkip(suite: string): void {
  if (!DATABASE_URL) {
    // No leading "#": the TAP reporter escapes one to "\#", which makes the
    // line harder to spot than the thing it is warning about.
    // eslint-disable-next-line no-console
    console.log(`SKIPPED, no DATABASE_URL: ${suite}`);
  }
}
