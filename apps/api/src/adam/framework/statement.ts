import type { Framework } from "./types.ts";

/**
 * Framework A — statements and claims.
 *
 * The distinction this framework is built around, and the one most
 * fact-checking tools blur: THE CREDIBILITY OF A SOURCE IS NOT THE TRUTH OF
 * A STATEMENT. A reputable publisher prints corrections because reputable
 * publishers make errors. An official register is authoritative about what
 * it records and silent about what it does not. So source authority and
 * evidence support are separate criteria with separate verdicts, and a
 * strong result on one never stands in for the other.
 *
 * The second rule: A MISSING SOURCE IS NOT A FALSE CLAIM. Most true
 * statements have never been written down anywhere Adam can reach. Every
 * criterion here returns `not-assessable` when its evidence is absent, and
 * the classifier treats that as an absence of evidence rather than as
 * evidence of absence.
 */
export const STATEMENT_FRAMEWORK: Framework = {
  key: "statement",
  version: 1,
  title: "Statement and claim verification",
  scope:
    "Establishes what a statement asserts, what evidence can be found for and against it, how good that " +
    "evidence is, and what remains open. It does not establish truth: it establishes what the available " +
    "evidence supports.",

  neverClaims: [
    "Adam does not declare a statement true or false. It reports what the evidence it could reach supports.",
    "Adam does not treat the absence of a source as evidence that a claim is false.",
    "Adam does not treat a publisher's reputation as proof of a particular statement.",
    "Adam does not present a third-party fact-check as its own conclusion; a rating is attributed to whoever issued it.",
  ],

  criteria: [
    {
      key: "claim-identification",
      label: "What is actually being asserted",
      definition:
        "The specific, checkable propositions in the submission, separated from opinion, prediction and rhetoric.",
      whyItMatters:
        "Everything downstream checks a claim. A vague or compound claim produces a verification that " +
        "appears to settle something it never examined.",
      evidenceRequired: "The statement text, and any context the customer supplied about who said it and when.",
      method: "model-judgment",
      contributesTo: "support",
      limitations: [
        "A claim that depends on an unstated assumption may be split in a way its author would dispute.",
        "Predictions, value judgements and questions are not checkable and are set aside rather than assessed.",
      ],
      scoring: {
        supported: "At least one specific, checkable claim was identified and stated back.",
        concern: "The submission is partly checkable; the rest is opinion or prediction and is excluded.",
        failed: "Nothing checkable could be isolated, so there is nothing to verify.",
      },
      weight: 0.1,
      weightRationale:
        "Low weight because it gates the rest rather than contributing evidence: getting it wrong invalidates " +
        "everything, which the veto handles, so it does not also need a large share.",
      inconclusiveWhen: [
        "The statement is ambiguous enough that two reasonable readings would be checked differently.",
      ],
      canVeto: true,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "source-provenance",
      label: "Where the information came from",
      definition: "The earliest identifiable appearance of the claim, and the route by which it reached the customer.",
      whyItMatters:
        "A claim repeated by forty outlets that all cite one unnamed post has one source, not forty. " +
        "Provenance is what makes that visible.",
      evidenceRequired: "Retrieved documents carrying publication dates, or a customer-supplied source URL.",
      method: "source-retrieval",
      contributesTo: "support",
      limitations: [
        "Only reaches what is indexed and publicly accessible; paywalled, offline and private material is invisible.",
        "Publication dates are frequently wrong or absent, so 'earliest found' is not 'earliest'.",
      ],
      scoring: {
        supported: "An identifiable origin was found and dated.",
        concern: "An origin was found but its date or authorship is unclear.",
        failed: "The trail terminates at an anonymous or unreachable source.",
      },
      weight: 0.12,
      weightRationale:
        "Material but not decisive: provenance tells you where to look rather than whether the claim holds.",
      inconclusiveWhen: ["Retrieval succeeded but returned nothing relevant to the claim."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "source-authority",
      label: "Whether the source would know",
      definition:
        "Whether the originating source has relevant expertise, primary access, or an official role in the matter.",
      whyItMatters:
        "Proximity to the facts matters more than prominence. A regulator's register beats a national newspaper " +
        "on what the register records, and loses to it on what happened in the street outside.",
      evidenceRequired: "An identified source with a describable relationship to the subject.",
      method: "model-judgment",
      contributesTo: "support",
      limitations: [
        "Authority is domain-specific; a source authoritative on one question is ordinary on the next.",
        "This assesses standing to know, NOT whether this particular statement is correct. The two are separate criteria on purpose.",
      ],
      scoring: {
        supported: "The source has primary access or recognised relevant expertise.",
        concern: "The source is credible in general but has no particular standing here.",
        failed: "The source has no apparent relationship to the subject matter.",
      },
      weight: 0.1,
      weightRationale: "Equal to independence, with which it pairs: both describe the quality of a source rather than the claim.",
      inconclusiveWhen: ["The source is identified but nothing establishes its relationship to the subject."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "source-independence",
      label: "Whether corroboration is real",
      definition:
        "Whether several sources reached the claim independently, or are repeating one original.",
      whyItMatters:
        "Circular citation is the most common way a weak claim acquires the appearance of consensus. " +
        "Counting outlets without checking independence manufactures confidence.",
      evidenceRequired: "Two or more retrieved sources, with enough text to compare their attributions.",
      method: "source-retrieval",
      contributesTo: "support",
      limitations: [
        "Independence is inferred from citation and wording; two outlets with the same unnamed briefing look independent.",
        "Cannot see off-the-record sourcing, which is exactly where shared origins hide.",
      ],
      scoring: {
        supported: "At least two sources with genuinely separate routes to the claim.",
        concern: "Multiple sources, but they appear to share an origin.",
        failed: "Apparent corroboration is entirely circular.",
      },
      weight: 0.1,
      weightRationale: "Matches source authority: together they carry a fifth of the assessment, which is what source quality is worth against direct evidence.",
      inconclusiveWhen: ["Only one source was retrieved, so independence cannot be assessed either way."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "primary-evidence",
      label: "Whether the original exists",
      definition:
        "Whether an original document, dataset, publication, official record or first-hand statement supports the claim.",
      whyItMatters: "A primary record settles questions that any amount of secondary reporting only narrows.",
      evidenceRequired: "A retrieved item classified as primary, with an excerpt bearing on the claim.",
      method: "source-retrieval",
      contributesTo: "support",
      limitations: [
        "A primary record is authoritative about what it records and silent about everything else.",
        "Primary records can themselves be wrong, superseded or withdrawn.",
      ],
      scoring: {
        supported: "A primary record directly addresses the claim.",
        concern: "A primary record exists but addresses the claim only in part.",
        failed: "The claim is contradicted by the primary record.",
      },
      weight: 0.18,
      weightRationale:
        "The heaviest criterion. Direct evidence from the original record is the strongest thing a verification can " +
        "produce, and weighting it below secondary reporting would invert what verification is for.",
      inconclusiveWhen: ["No primary record was located, which is common and is not itself a negative finding."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "context-integrity",
      label: "Whether it has been taken out of context",
      definition: "Whether the statement as presented preserves the meaning it had where it originated.",
      whyItMatters:
        "The most effective misinformation is accurate quotation with the surrounding sentence removed. " +
        "Nothing in the words themselves reveals it.",
      evidenceRequired: "The original passage, long enough to show what surrounded the quoted part.",
      method: "model-judgment",
      contributesTo: "authenticity",
      limitations: [
        "Requires the original; without it, a truncated quote and a complete one are indistinguishable.",
        "Whether an omission changes the meaning is a judgement, and reasonable readers differ.",
      ],
      scoring: {
        supported: "The surrounding material does not change the meaning.",
        concern: "Material context is missing, though the meaning may survive it.",
        failed: "The original says something materially different.",
      },
      weight: 0.12,
      weightRationale: "Weighted with provenance: both concern how the claim travelled rather than whether it is true.",
      inconclusiveWhen: ["The original passage could not be retrieved."],
      canVeto: true,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "recency",
      label: "Whether the evidence is current enough",
      definition: "Whether the supporting evidence still applies, given how fast the subject changes.",
      whyItMatters: "A correct 2019 figure presented as current is false now, and every word of it checks out.",
      evidenceRequired: "Publication dates on the supporting evidence, and a claim that implies a time frame.",
      method: "model-judgment",
      contributesTo: "support",
      limitations: [
        "How quickly a fact goes stale is domain-specific and is a judgement.",
        "A missing publication date makes this unassessable rather than concerning.",
      ],
      scoring: {
        supported: "The evidence is current for a claim of this kind.",
        concern: "The evidence is old enough that it may have been superseded.",
        failed: "The evidence is known to have been superseded.",
      },
      weight: 0.08,
      weightRationale: "Lower than the evidence criteria because it qualifies them rather than standing alone.",
      inconclusiveWhen: ["No publication date is available on the supporting evidence."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "contradicting-evidence",
      label: "Whether credible evidence points the other way",
      definition: "Whether sources of comparable quality contradict the claim.",
      whyItMatters:
        "A verification that only looks for confirmation finds it. Searching for the opposite is what separates " +
        "verification from justification.",
      evidenceRequired: "Retrieval performed with queries aimed at the negative case, not only the positive.",
      method: "source-retrieval",
      contributesTo: "support",
      limitations: [
        "Absence of contradiction is weak evidence; most false claims are simply never addressed.",
        "Contradiction between sources may reflect genuine expert disagreement rather than error.",
      ],
      scoring: {
        supported: "A search aimed at the negative case found no credible contradiction.",
        concern: "Credible sources disagree.",
        failed: "Credible evidence directly contradicts the claim.",
      },
      weight: 0.1,
      weightRationale: "Equal to the source-quality criteria: a direct contradiction is as informative as the support is.",
      inconclusiveWhen: ["Retrieval for the negative case failed or was not performed."],
      canVeto: true,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "evidence-completeness",
      label: "Whether the evidence covers the whole claim",
      definition: "Whether the located evidence addresses every element of the claim or only part of it.",
      whyItMatters:
        "A compound claim can be evidenced in its uninteresting half. Reporting that as supported is how a " +
        "verification misleads while being accurate.",
      evidenceRequired: "A decomposed claim and the evidence mapped to each element.",
      method: "model-judgment",
      contributesTo: "support",
      limitations: ["Depends entirely on the decomposition being right; a missed element cannot be found missing."],
      scoring: {
        supported: "Every element of the claim is addressed by evidence.",
        concern: "Some elements are evidenced and others are not.",
        failed: "Only an incidental part of the claim is evidenced.",
      },
      weight: 0.06,
      weightRationale: "Small share: it modifies how the other evidence criteria are read rather than adding evidence.",
      inconclusiveWhen: ["The claim could not be decomposed into separable elements."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "attribution",
      label: "Whether it was really said by who it says",
      definition: "Whether the statement can be reliably traced to the person or body it is attributed to.",
      whyItMatters: "A fabricated quotation from a real person is a distinct failure from a false claim, and needs a different response.",
      evidenceRequired: "A primary record of the attributed source saying it: a transcript, recording, filing or official release.",
      method: "source-retrieval",
      contributesTo: "authenticity",
      limitations: [
        "Only covers what is on the record; most of what people say is not.",
        "Does not assess whether the attributed source was correct — only whether they said it.",
      ],
      scoring: {
        supported: "A primary record confirms the attribution.",
        concern: "The attribution is reported but not primarily sourced.",
        failed: "The attributed source is on record saying something different, or denying it.",
      },
      weight: 0.04,
      weightRationale:
        "Smallest share because it applies only to attributed statements; it is weighted to matter when relevant " +
        "without distorting the assessment of an unattributed claim.",
      inconclusiveWhen: ["The statement carries no attribution to check."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
  ],
};
