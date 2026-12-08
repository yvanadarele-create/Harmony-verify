import type { Framework } from "./types.ts";

/**
 * Framework B — images.
 *
 * The rule that governs this one: MISSING METADATA IS NOT EVIDENCE OF
 * MANIPULATION. Every major social platform strips EXIF, XMP and C2PA on
 * upload. The overwhelming majority of images a customer will submit have
 * no provenance at all, and a framework that reads that absence as suspicion
 * would flag almost everything and be useless.
 *
 * Three of these criteria are built today, against the container parsers and
 * the provenance detector in ../parse and ../detectors. The rest are
 * declared with `status: "not-built"` so the catalogue the API serves is
 * honest about its own coverage.
 */
export const IMAGE_FRAMEWORK: Framework = {
  key: "image",
  version: 1,
  title: "Image verification",
  scope:
    "Examines what an image declares about its own origin, whether its container is internally consistent, " +
    "and — where the methods exist — whether it has been altered or reused out of context.",

  neverClaims: [
    "Adam does not treat missing metadata as evidence of manipulation. Platforms strip it from nearly every image.",
    "Adam does not certify an image as authentic. No outcome available to it means 'genuine'.",
    "Adam does not identify people in images.",
    "Adam does not verify a C2PA signature chain; it reports a manifest's presence and claims, not its validity.",
  ],

  criteria: [
    {
      key: "declared-origin",
      label: "What the file says about its own origin",
      definition:
        "Standard provenance records inside the file: the IPTC digital source type, a C2PA manifest, and " +
        "generator or editor software fields in EXIF and XMP.",
      whyItMatters:
        "This is the strongest image signal that exists today, because it is a declaration rather than an " +
        "inference. A generator writing trainedAlgorithmicMedia is the producer saying so.",
      evidenceRequired: "A readable JPEG, PNG or WebP container with at least one metadata segment.",
      method: "declared-marker",
      contributesTo: "synthetic-origin",
      limitations: [
        "Trivially stripped: a screenshot removes all of it, and so does every social platform.",
        "Trivially forged: these fields are editable text and nothing here checks a signature.",
        "Absence establishes nothing in either direction.",
      ],
      scoring: {
        supported: "Provenance records are present and internally consistent.",
        concern: "An editor is named, which means edited — ordinary, and not the same as generated.",
        failed: "A generator declares the image as machine-produced.",
      },
      weight: 0.3,
      weightRationale:
        "The largest share because it is the only criterion here currently backed by a working method, and " +
        "because a declared marker is stronger evidence than any inference available at this maturity.",
      inconclusiveWhen: ["The file carries no metadata segments at all, which is the common case."],
      canVeto: true,
      status: "implemented",
      implementedBy: "src/adam/detectors/provenance.ts",
    },
    {
      key: "container-integrity",
      label: "Whether the file is structurally intact",
      definition: "Whether the container's segments, lengths and terminators are coherent and complete.",
      whyItMatters:
        "A truncated or re-muxed file is not evidence of tampering on its own, but it tells a reader how much " +
        "weight the other checks can carry.",
      evidenceRequired: "Enough bytes to parse the container header and walk its segments.",
      method: "container-parse",
      contributesTo: "authenticity",
      limitations: [
        "A re-encode by any ordinary tool produces a perfectly intact container, so integrity is not authenticity.",
        "Says nothing about the pixels.",
      ],
      scoring: {
        supported: "The container parses completely and terminates correctly.",
        concern: "The container parses but ends early or carries unexpected structure.",
        failed: "The bytes are not a readable image of a supported format.",
      },
      weight: 0.15,
      weightRationale: "Moderate: it qualifies the reliability of every other check without being evidence itself.",
      inconclusiveWhen: ["The format is one of the three supported but uses an extension this parser does not walk."],
      canVeto: false,
      status: "implemented",
      implementedBy: "src/adam/parse/containers.ts",
    },
    {
      key: "metadata-consistency",
      label: "Whether the metadata agrees with itself",
      definition:
        "Whether declared dimensions, timestamps, camera fields and software fields are mutually consistent and " +
        "consistent with the actual container.",
      whyItMatters: "Inconsistency between declared and actual properties is a cheap, specific signal that something was rewritten.",
      evidenceRequired: "At least two independent metadata records to compare.",
      method: "container-parse",
      contributesTo: "authenticity",
      limitations: [
        "Legitimate editing tools routinely rewrite these fields, so disagreement is weak evidence.",
        "An image with one metadata record has nothing to compare.",
      ],
      scoring: {
        supported: "The available records agree.",
        concern: "Records disagree in a way ordinary editing explains.",
        failed: "Records disagree in a way ordinary editing does not explain.",
      },
      weight: 0.1,
      weightRationale: "Small: the signal is real but weak, and over-weighting it would flag routine editing.",
      inconclusiveWhen: ["Fewer than two comparable records are present."],
      canVeto: false,
      status: "partial",
      implementedBy: "src/adam/parse/containers.ts (dimensions only; timestamps and camera fields are not yet compared)",
    },
    {
      key: "manipulation-indicators",
      label: "Signs of editing in the pixels",
      definition:
        "Pixel-level analysis for recompression boundaries, cloned regions, inconsistent noise and splicing artefacts.",
      whyItMatters: "Catches the alteration of a genuine photograph, which provenance records cannot see.",
      evidenceRequired: "Decoded pixel data, which the current pipeline never produces.",
      method: "signal-analysis",
      contributesTo: "authenticity",
      limitations: [
        "Error-level and noise analyses produce false positives on ordinary re-saves and are widely misread.",
        "A single re-encode destroys most of these signals.",
      ],
      scoring: {
        supported: "No editing artefacts above threshold.",
        concern: "Artefacts consistent with editing, which is not the same as deception.",
        failed: "Artefacts localised to a region in a way re-encoding does not explain.",
      },
      weight: 0.15,
      weightRationale:
        "Weighted for what it will be worth when built, and currently never contributes because it returns " +
        "not-assessable. The weight is published so the gap in coverage is visible rather than hidden.",
      inconclusiveWhen: ["No pixel-level method is configured, which is the current state."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "synthetic-indicators",
      label: "Signs that a model generated the pixels",
      definition: "Model-based assessment of whether the image was produced by a generative system.",
      whyItMatters: "The only method that works on an image whose metadata has been stripped, which is most of them.",
      evidenceRequired: "Decoded pixel data and a configured detection provider.",
      method: "signal-analysis",
      contributesTo: "synthetic-origin",
      limitations: [
        "Published detector accuracy degrades sharply on compressed, cropped and re-shared images.",
        "No detector available today is reliable enough for a conclusive finding on its own.",
      ],
      scoring: {
        supported: "No significant synthetic indicators.",
        concern: "Indicators consistent with generation.",
        failed: "Strong indicators, which still require corroboration before a conclusion.",
      },
      weight: 0.15,
      weightRationale: "Matched to manipulation indicators: both are pixel-level methods of similar strength and both are unbuilt.",
      inconclusiveWhen: ["No detection provider is configured, which is the current state."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "earlier-appearances",
      label: "Whether it has appeared before",
      definition: "Reverse-image search for earlier publications of the same or a near-identical image.",
      whyItMatters:
        "The commonest image deception is not a fake image: it is a real photograph from somewhere else, " +
        "recaptioned. Only an earlier appearance reveals it.",
      evidenceRequired: "A configured reverse-image index.",
      method: "source-retrieval",
      contributesTo: "authenticity",
      limitations: [
        "Indexes cover a fraction of the web and favour recent, popular material.",
        "A crop or a filter defeats exact matching.",
      ],
      scoring: {
        supported: "No earlier appearance that contradicts the stated context.",
        concern: "An earlier appearance exists in a different context.",
        failed: "The image demonstrably predates the event it is presented as showing.",
      },
      weight: 0.1,
      weightRationale: "Held back from a larger share only because no index is connected; its real-world value is high.",
      inconclusiveWhen: ["No reverse-image provider is configured, which is the current state."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "context-match",
      label: "Whether the image supports the claim made about it",
      definition: "Whether what the image shows is consistent with the caption or claim attached to it.",
      whyItMatters: "A genuine, unedited, correctly dated image can still be evidence for nothing at all.",
      evidenceRequired: "A customer-supplied claim or caption, and a model able to describe the image.",
      method: "model-judgment",
      contributesTo: "support",
      limitations: [
        "Requires the customer to state what the image is supposed to show.",
        "A description is not an identification: this does not establish place, date or people.",
      ],
      scoring: {
        supported: "The content is consistent with the claim.",
        concern: "The content neither supports nor contradicts the claim.",
        failed: "The content contradicts the claim.",
      },
      weight: 0.05,
      weightRationale: "Small today because it depends on an optional customer input; it rises when a claim is supplied.",
      inconclusiveWhen: ["No claim or caption was supplied, so there is nothing to match against."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
  ],
};
