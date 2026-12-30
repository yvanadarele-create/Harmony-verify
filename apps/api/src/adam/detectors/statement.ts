/**
 * Checking a statement against the source it was given.
 *
 * THE RULE THIS FILE EXISTS TO ENFORCE: a weak source cannot make a statement
 * trustworthy. Source quality gates the verdict, so a claim whose only
 * backing is a page nobody can date, by nobody in particular, on a domain
 * with no editorial identity, cannot reach "Supported" however well its words
 * match. Matching words is the easiest thing in this file to compute and the
 * least informative thing in it, and a checker that ranked it highly would be
 * worse than no checker.
 *
 * WHAT IS MEASURED HERE, all of it mechanical and re-checkable:
 *   - whether the cited source exists and resolves at all
 *   - when it was published, and how stale that is
 *   - whether it names an author or a publication
 *   - whether the page actually discusses the claim's distinctive terms
 *   - whether the claim's terms appear near a negation on the page
 *
 * WHAT IS NOT MEASURED, and is reported as not checked every time: whether
 * the source *entails* the claim. That is a semantic judgement and needs a
 * language model; the integration point is in verify.ts and the result says
 * plainly that it did not run. Term overlap is not entailment and this file
 * never pretends it is.
 */

import type { DiscoveryOutcome } from "./discover.ts";
import type { FetchedSource } from "../parse/source.ts";
import type { NotChecked, Signal } from "../types.ts";

/** The four verdicts the product promises, and the only four. */
export const STATEMENT_VERDICTS = ["supported", "contradicted", "misleading", "unverified"] as const;

export type StatementVerdict = (typeof STATEMENT_VERDICTS)[number];

/**
 * How much of a claim's distinctive vocabulary has to appear on a page before
 * it counts as discussing the subject at all.
 *
 * Exported because the certification content teaches it: module 3 quotes this
 * threshold, and a test compares the two so the lesson cannot outlive it.
 */
export const OFF_TOPIC_COVERAGE = 0.3;

export interface SourceAssessment {
  /** Did the source resolve to a readable document? */
  readonly reachable: boolean;
  /** Publication date, when the page declared one. */
  readonly publishedIso: string | null;
  readonly ageDays: number | null;
  readonly hasAuthor: boolean;
  readonly hasPublication: boolean;
  readonly registrableDomain: string | null;
  /**
   * How much weight this source can carry on its own. Never a score out of
   * ten: the three bands correspond to decisions the verdict logic makes.
   */
  readonly authority: "identifiable" | "thin" | "none";
  readonly notes: readonly string[];
}

/** Words too common to distinguish one claim from another. */
const STOPWORDS = new Set([
  "the","a","an","and","or","but","of","to","in","on","at","for","with","by","from","as","is","are",
  "was","were","be","been","being","it","its","this","that","these","those","has","have","had","will",
  "would","can","could","should","may","might","must","do","does","did","not","no","than","then","so",
  "there","their","they","he","she","we","you","i","his","her","them","who","which","what","when","how",
]);

/** The distinctive words of a claim: what a source would have to discuss. */
export function keyTerms(statement: string): readonly string[] {
  const words = statement
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s%.-]/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^[.\-]+/, "").replace(/[.\-]+$/, ""))
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
  return [...new Set(words)].slice(0, 25);
}

/** The registrable part of a hostname, roughly — enough to name the publisher. */
function registrable(host: string): string {
  // A bare IP has no registrable domain; taking its last two labels produced
  // "0.1" for 127.0.0.1, which read as a domain name and is not one.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) return host;
  const parts = host.replace(/^www\./, "").split(".");
  if (parts.length <= 2) return parts.join(".");
  // Handles the common two-part suffixes without shipping a public-suffix list.
  const twoPart = /^(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/i;
  const tail = parts.slice(-2).join(".");
  return twoPart.test(tail) ? parts.slice(-3).join(".") : tail;
}

export function assessSource(fetched: FetchedSource): SourceAssessment {
  const notes: string[] = [];

  if (!fetched.ok || !fetched.finalUrl) {
    return {
      reachable: false,
      publishedIso: null, ageDays: null, hasAuthor: false, hasPublication: false,
      registrableDomain: null, authority: "none",
      notes: [fetched.reason ?? "The source could not be read."],
    };
  }

  const host = (() => { try { return new URL(fetched.finalUrl).hostname; } catch { return ""; } })();
  const domain = host ? registrable(host) : null;

  const ageDays = fetched.publishedIso
    ? Math.max(0, Math.round((Date.now() - new Date(fetched.publishedIso).getTime()) / 86_400_000))
    : null;

  const hasAuthor = Boolean(fetched.author);
  const hasPublication = Boolean(fetched.siteName);

  if (!fetched.publishedIso) notes.push("The page does not declare a publication date, so its age cannot be judged.");
  else if (ageDays !== null && ageDays > 365 * 3) notes.push(`The page was published about ${Math.round(ageDays / 365)} years ago, which matters for any claim that can change over time.`);
  if (!hasAuthor) notes.push("No author is named on the page.");
  if (!hasPublication) notes.push("The page does not identify a publication.");
  if (fetched.redirects > 0) notes.push(`The link redirected ${fetched.redirects} time(s) before arriving at the page that was read.`);

  // Authority is about whether anybody is accountable for the page, not about
  // whether we like the domain. Deliberately not a reputation list: a
  // hand-kept allowlist of "good" outlets would be an editorial position
  // smuggled in as a measurement.
  const identifiers = [hasAuthor, hasPublication, Boolean(fetched.publishedIso)].filter(Boolean).length;
  const authority: SourceAssessment["authority"] =
    identifiers >= 2 ? "identifiable" : identifiers === 1 ? "thin" : "none";

  if (authority !== "identifiable") {
    notes.push(
      "Adam cannot tell who stands behind this page. That does not make it wrong; it means the page " +
      "cannot carry a claim on its own.",
    );
  }

  return {
    reachable: true,
    publishedIso: fetched.publishedIso,
    ageDays,
    hasAuthor,
    hasPublication,
    registrableDomain: domain,
    authority,
    notes,
  };
}

export interface StatementReading {
  readonly verdict: StatementVerdict;
  readonly signals: readonly Signal[];
  readonly notChecked: readonly NotChecked[];
  readonly assessment: SourceAssessment;
}

export function readStatement(
  statement: string,
  sourceUrl: string | null,
  fetched: FetchedSource | null,
  /**
   * Documents found by looking for the claim, when the customer supplied no
   * source. Reported as what they are — places the claim is discussed — and
   * never as support for it.
   */
  discovered: DiscoveryOutcome | null = null,
): StatementReading {
  const signals: Signal[] = [];
  const notChecked: NotChecked[] = [];
  const assessment = fetched
    ? assessSource(fetched)
    : {
        reachable: false, publishedIso: null, ageDays: null, hasAuthor: false,
        hasPublication: false, registrableDomain: null, authority: "none" as const,
        notes: ["No source was supplied with the statement."],
      };

  /* --- no source at all -------------------------------------------------- */

  if (!sourceUrl) {
    notChecked.push({
      check: "Source verification",
      reason:
        "No source URL was supplied, so there was no cited source to assess. Adam looked for " +
        "documents discussing the claim instead; those are listed, not treated as evidence for it.",
    });

    if (discovered === null || discovered.kind === "unavailable") {
      notChecked.push({
        check: "Source discovery",
        reason:
          discovered?.kind === "unavailable"
            ? discovered.reason
            : "No source index is configured, so Adam did not look for sources.",
      });
    } else if (discovered.kind === "none") {
      // Not a negative finding. Most true claims are nowhere in any index,
      // and saying nothing was found would be read as saying it is false.
      signals.push({
        code: "discovery.no-match",
        strength: "informational",
        summary: "No document discussing this claim was found in the index searched.",
        locator: `search: ${discovered.query}`,
        direction: "neutral",
      });
      notChecked.push({
        check: "Corroboration",
        reason:
          "Nothing was found to read, which is not evidence either way: the index covers a " +
          "fraction of what is published.",
      });
    } else {
      for (const src of discovered.sources) {
        signals.push({
          code: "discovery.source-found",
          strength: "informational",
          summary: `A page discussing this claim exists: "${src.title}".`,
          locator: src.url,
          observed: src.extract ? src.extract.slice(0, 400) : undefined,
          // NEVER "toward". A page existing says nothing about whether the
          // claim in it is true, and a direction here would be read as a
          // verdict by everything downstream.
          direction: "neutral",
        });
      }
      notChecked.push({
        check: "Whether these sources support the claim",
        reason:
          "Adam located these documents; deciding whether their text supports, contradicts or " +
          "merely mentions the claim is a semantic judgement that needs a language model, which " +
          "this verification did not use. Read them yourself.",
      });
    }

    return { verdict: "unverified", signals, notChecked, assessment };
  }

  /* --- the source does not resolve --------------------------------------- */

  if (!fetched || !fetched.ok) {
    signals.push({
      code: "statement.source.unreachable",
      strength: fetched?.status === 404 ? "strong" : "weak",
      summary:
        fetched?.status === 404
          ? "The cited source does not exist. A claim whose source 404s is not supported by it."
          : `The cited source could not be read. ${fetched?.reason ?? ""}`.trim(),
      locator: sourceUrl,
      observed: fetched?.status ? `HTTP ${fetched.status}` : "no response",
      direction: "toward",
    });
    notChecked.push({
      check: "Whether the source supports the statement",
      reason: "The source could not be read, so its contents were never compared with the claim.",
    });
    // A dead source makes a claim unverified, never contradicted: the absence
    // of a page is not evidence that the claim is false.
    return { verdict: "unverified", signals, notChecked, assessment };
  }

  /* --- the source resolves: what does it actually say? ------------------- */

  signals.push({
    code: "statement.source.reachable",
    strength: "informational",
    summary: `The source resolves and was read${assessment.registrableDomain ? ` (${assessment.registrableDomain})` : ""}.`,
    locator: fetched.finalUrl ?? sourceUrl,
    observed: `HTTP ${fetched.status}${fetched.title ? ` · ${fetched.title.slice(0, 80)}` : ""}`,
    direction: "neutral",
  });

  const terms = keyTerms(statement);
  const haystack = fetched.text.toLowerCase();
  const present = terms.filter((t) => haystack.includes(t));
  const coverage = terms.length === 0 ? 0 : present.length / terms.length;

  if (terms.length === 0) {
    notChecked.push({
      check: "Term comparison",
      reason: "The statement had no distinctive terms to look for once common words were removed.",
    });
  } else if (coverage < OFF_TOPIC_COVERAGE) {
    signals.push({
      code: "statement.source.off-topic",
      strength: "strong",
      summary:
        `The page does not discuss most of the claim: ${present.length} of ${terms.length} distinctive ` +
        "terms appear anywhere on it. A source that does not mention the subject cannot support a claim about it.",
      locator: fetched.finalUrl ?? sourceUrl,
      observed: `${(coverage * 100).toFixed(0)}% of terms present`,
      direction: "toward",
    });
  } else {
    signals.push({
      code: "statement.source.on-topic",
      strength: "informational",
      summary:
        `The page discusses the claim's subject: ${present.length} of ${terms.length} distinctive terms ` +
        "appear on it. Appearing is not the same as supporting — that comparison was not made.",
      locator: fetched.finalUrl ?? sourceUrl,
      observed: `${(coverage * 100).toFixed(0)}% of terms present`,
      direction: "neutral",
    });
  }

  for (const note of assessment.notes) {
    signals.push({
      code: "statement.source.quality",
      strength: "weak",
      summary: note,
      locator: fetched.finalUrl ?? sourceUrl,
      direction: assessment.authority === "identifiable" ? "neutral" : "toward",
    });
  }

  notChecked.push({
    check: "Whether the source entails the statement",
    reason:
      "Deciding whether a page supports or contradicts a specific claim is a semantic judgement and " +
      "needs a language model, which is not connected. Adam measured whether the page is reachable, " +
      "datable, attributable and on-topic. It did not read it for meaning.",
  });
  notChecked.push({
    check: "Independent corroboration",
    reason:
      "Adam does not search for other sources that agree or disagree. That needs a search provider, " +
      "which is not connected.",
  });

  /* --- the verdict ------------------------------------------------------- */

  // Supported and Contradicted both assert something about the claim's truth,
  // and nothing above establishes that, so neither is reachable yet. The
  // gate is written out in full rather than implied, because the day the
  // entailment step is connected this is the logic that must change with it.
  const verdict: StatementVerdict =
    coverage < OFF_TOPIC_COVERAGE ? "misleading" : "unverified";

  return { verdict, signals, notChecked, assessment };
}
