/**
 * The platform organization every learner belongs to.
 *
 * A Principal is always pinned to exactly one organization, and a learner is
 * a person, not a tenant, so learners share this one. Its id is fixed by
 * migration 027 so code can name it without a lookup. Learners hold the
 * 'learner' role there, which carries no permissions in the evaluation
 * product.
 */
export const LEARN_ORGANIZATION_ID = "d1ec0000-0000-4000-8000-00000000d7c0";
export const LEARN_ORGANIZATION_SLUG = "direction-creation";

/** The paid product the six-video series belongs to. */
export const SERIES_PRODUCT = "dtc-series";
