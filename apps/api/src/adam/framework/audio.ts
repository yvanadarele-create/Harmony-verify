import type { Framework } from "./types.ts";

/**
 * Framework C — audio.
 *
 * Nothing here is built. The framework is written anyway, and written
 * properly, because the order matters: deciding what counts as evidence
 * before choosing a vendor is what stops the vendor's marketing from
 * becoming the product's definition of truth.
 *
 * THE LINE THIS FRAMEWORK WILL NOT CROSS: Adam does not identify a speaker
 * from a recording. Voice biometrics is a different discipline with
 * different consent requirements, different error characteristics and
 * different legal exposure, and the question "is this person's voice" is the
 * one customers most want answered and the one an audio detector is least
 * able to answer. The criterion exists so the refusal is explicit rather
 * than an omission.
 */
export const AUDIO_FRAMEWORK: Framework = {
  key: "audio",
  version: 1,
  title: "Audio verification",
  scope:
    "Examines whether a recording is intact, whether it shows signs of editing or synthesis, and whether it " +
    "supports the claim made about it. It does not establish who is speaking.",

  neverClaims: [
    "Adam does not identify a speaker from a recording, and does not confirm that a voice belongs to a named person.",
    "Adam does not treat a synthetic-speech detector as conclusive. No available detector separates every generated recording from genuine speech.",
    "Adam does not establish where or when a recording was made.",
    "Adam does not treat compression artefacts as evidence of editing.",
  ],

  criteria: [
    {
      key: "file-provenance",
      label: "Where the recording came from",
      definition: "The earliest identifiable publication of the recording and whether an original is available.",
      whyItMatters: "A re-uploaded, re-encoded copy has lost most of what the later checks need. Knowing that changes how every other result should be read.",
      evidenceRequired: "A source URL or publication history for the recording.",
      method: "source-retrieval",
      contributesTo: "authenticity",
      limitations: ["Audio is poorly indexed compared with text and images; most recordings have no findable history."],
      scoring: {
        supported: "An original or earliest publication was located.",
        concern: "Only re-uploads were found.",
        failed: "The recording's history contradicts the claimed origin.",
      },
      weight: 0.12,
      weightRationale: "Material context for every other criterion, but not direct evidence about the audio itself.",
      inconclusiveWhen: ["No retrieval provider is configured, which is the current state."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "technical-properties",
      label: "Container and encoding properties",
      definition: "Codec, sample rate, bit depth, channel layout, duration and embedded metadata.",
      whyItMatters: "Cheap, factual, and the baseline every other audio check is interpreted against.",
      evidenceRequired: "A readable audio container.",
      method: "container-parse",
      contributesTo: "authenticity",
      limitations: [
        "Routine transcoding rewrites all of it, so these properties describe the copy, not the original.",
        "Says nothing about the content.",
      ],
      scoring: {
        supported: "Properties are readable and internally consistent.",
        concern: "Properties indicate heavy re-encoding.",
        failed: "The container is malformed or unreadable.",
      },
      weight: 0.1,
      weightRationale: "Low but non-zero: necessary groundwork that is not itself evidence of anything.",
      inconclusiveWhen: ["The format is not one the parser supports."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "edit-discontinuities",
      label: "Signs of splicing",
      definition: "Abrupt discontinuities in waveform, phase, noise floor or encoder frame boundaries.",
      whyItMatters: "The commonest audio deception is not synthesis; it is a genuine recording cut so that a sentence means its opposite.",
      evidenceRequired: "Decoded audio samples.",
      method: "signal-analysis",
      contributesTo: "authenticity",
      limitations: [
        "Ordinary production editing produces the same artefacts as deceptive editing. This detects editing, not intent.",
        "Lossy re-encoding masks splice boundaries.",
      ],
      scoring: {
        supported: "No discontinuities above threshold.",
        concern: "Discontinuities consistent with ordinary editing.",
        failed: "Discontinuities at points that change the meaning.",
      },
      weight: 0.18,
      weightRationale: "The heaviest criterion, because deceptive editing is both the most common audio manipulation and the most detectable.",
      inconclusiveWhen: ["No decoder is configured, which is the current state."],
      canVeto: true,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "acoustic-consistency",
      label: "Whether the room stays the same",
      definition: "Whether reverberation, background noise and frequency response remain consistent across the recording.",
      whyItMatters: "A segment recorded elsewhere and inserted carries its own acoustics, which are hard to disguise.",
      evidenceRequired: "Decoded audio of sufficient duration to establish a baseline.",
      method: "signal-analysis",
      contributesTo: "authenticity",
      limitations: [
        "A genuine recording with a moving speaker or a changing environment varies legitimately.",
        "Short clips provide no baseline.",
      ],
      scoring: {
        supported: "Acoustic properties are stable.",
        concern: "Variation that movement or equipment could explain.",
        failed: "A segment's acoustics are inconsistent with the rest.",
      },
      weight: 0.15,
      weightRationale: "High, because it is one of the few checks that survives re-encoding reasonably well.",
      inconclusiveWhen: ["The recording is too short for a baseline."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "synthetic-speech-indicators",
      label: "Signs the speech was generated",
      definition: "Model-based assessment of whether the speech was produced by a synthesis system.",
      whyItMatters: "Voice cloning is now cheap and convincing, and this is the only check aimed at it directly.",
      evidenceRequired: "Decoded audio and a configured detection provider.",
      method: "signal-analysis",
      contributesTo: "synthetic-origin",
      limitations: [
        "Detector performance degrades sharply on telephone-quality and compressed audio, which is most real-world material.",
        "Published accuracy figures come from matched conditions and do not transfer.",
        "A negative result is weak evidence: detectors miss systems they were not trained on.",
      ],
      scoring: {
        supported: "No significant synthetic indicators.",
        concern: "Indicators consistent with synthesis.",
        failed: "Strong indicators, still requiring corroboration.",
      },
      weight: 0.15,
      weightRationale:
        "Deliberately NOT the largest, despite being the headline capability. A single detector is not strong " +
        "enough to dominate a verification, and weighting it so would make the product a detector again.",
      inconclusiveWhen: ["No detection provider is configured, which is the current state."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "content-consistency",
      label: "Whether what is said holds together",
      definition: "Whether the transcript is internally coherent and consistent with any supplied context.",
      whyItMatters: "A spliced recording often fails on sense before it fails on signal.",
      evidenceRequired: "A transcript, from a configured speech-to-text provider.",
      method: "model-judgment",
      contributesTo: "support",
      limitations: ["Transcription errors look like incoherence.", "Genuine speech is frequently disfluent and self-contradictory."],
      scoring: {
        supported: "The content is coherent.",
        concern: "Transitions that could be artefacts of editing.",
        failed: "The content contradicts itself across a transition.",
      },
      weight: 0.1,
      weightRationale: "Supports the discontinuity criterion rather than standing alone.",
      inconclusiveWhen: ["No transcription provider is configured, which is the current state."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "processing-changes",
      label: "Evidence of post-processing",
      definition: "Signs of noise reduction, normalisation, pitch shifting or time stretching.",
      whyItMatters: "Heavy processing degrades every other check, and the result must say so rather than reporting a clean pass.",
      evidenceRequired: "Decoded audio samples.",
      method: "signal-analysis",
      contributesTo: "authenticity",
      limitations: ["Processing is ubiquitous and almost always innocent.", "Cannot distinguish broadcast mastering from deliberate disguise."],
      scoring: {
        supported: "Minimal processing.",
        concern: "Processing heavy enough to limit the other checks.",
        failed: "Processing consistent with deliberate concealment.",
      },
      weight: 0.08,
      weightRationale: "Low, because it qualifies confidence rather than providing evidence.",
      inconclusiveWhen: ["No decoder is configured, which is the current state."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "independent-recordings",
      label: "Whether another recording of the same event exists",
      definition: "Whether an independent recording corroborates or contradicts this one.",
      whyItMatters: "A second recording from a different device is the strongest audio evidence there is, and beats every signal-level check.",
      evidenceRequired: "A configured retrieval source covering audio.",
      method: "source-retrieval",
      contributesTo: "support",
      limitations: ["Rarely available.", "Two uploads of the same file are not two recordings."],
      scoring: {
        supported: "An independent recording agrees.",
        concern: "Another recording exists but differs in ways editing could explain.",
        failed: "An independent recording contradicts this one.",
      },
      weight: 0.07,
      weightRationale: "Low share despite high value, because it is available so rarely that a larger weight would mostly go unassessed.",
      inconclusiveWhen: ["No independent recording was located."],
      canVeto: true,
      status: "not-built",
      implementedBy: null,
    },
    {
      key: "supports-the-claim",
      label: "Whether the recording supports what it is said to show",
      definition: "Whether the audio actually evidences the claim attached to it.",
      whyItMatters: "An intact, unedited, genuine recording can still be presented as proof of something it does not show.",
      evidenceRequired: "A customer-supplied claim and a transcript.",
      method: "model-judgment",
      contributesTo: "support",
      limitations: [
        "Requires the customer to state the claim.",
        "Cannot establish who is speaking, so a claim that turns on identity cannot be assessed here.",
      ],
      scoring: {
        supported: "The audio supports the claim.",
        concern: "The audio is consistent with the claim but does not establish it.",
        failed: "The audio contradicts the claim.",
      },
      weight: 0.05,
      weightRationale: "Small, and dependent on an optional input; it rises in significance when a claim is supplied.",
      inconclusiveWhen: ["No claim was supplied.", "The claim turns on speaker identity, which Adam does not establish."],
      canVeto: false,
      status: "not-built",
      implementedBy: null,
    },
  ],
};
