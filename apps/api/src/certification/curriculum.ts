/**
 * The Adam Verification Foundations curriculum.
 *
 * Written as data rather than as SQL so it is diffable, reviewable in a pull
 * request and checkable by a test. `test/curriculum.test.ts` asserts that what
 * the lesson teaches still matches what the detectors actually do — if someone
 * changes Adam's outcomes or its stated limits, the course fails the build
 * rather than quietly teaching something false.
 *
 * ## Why this programme exists
 *
 * Not to look impressive on a profile. The useful thing a verification
 * practitioner can learn is what a result does NOT establish, because that is
 * where every real mistake happens: a clean result read as proof of
 * authenticity, a metadata field read as a confession, a word of confidence
 * read as a probability. Someone who finishes this should be harder to fool,
 * including by us.
 *
 * ## Status
 *
 * `published: false`, deliberately. One module of ten is not a programme, and
 * nobody should sit an assessment or earn a credential from it until the
 * content has been reviewed — by the founder, and ideally by a practitioner
 * who does this work. `grade_assessment` refuses an unpublished programme, so
 * this is enforced by the database rather than by intention.
 */

export interface CurriculumQuestion {
  /**
   * A stable identifier for this question, independent of its position.
   *
   * Seeding matches on it, so a question can be reworded, moved or re-pointed
   * without deleting and re-inserting the row — which would cascade away the
   * answers learners have already recorded against it.
   */
  readonly key: string;
  readonly position: number;
  readonly prompt: string;
  readonly kind: "single" | "multiple";
  readonly options: readonly { readonly key: string; readonly text: string }[];
  /** The keys that score. Never sent to a learner. */
  readonly correct: readonly string[];
  /** Shown after an attempt, so a wrong answer teaches something. */
  readonly explanation: string;
  readonly points: number;
}

export interface CurriculumModule {
  readonly key: string;
  readonly position: number;
  readonly title: string;
  readonly objectives: readonly string[];
  readonly body: string;
  readonly questions: readonly CurriculumQuestion[];
}

export interface Curriculum {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly level: string;
  readonly passingScore: number;
  readonly maxAttempts: number | null;
  readonly validityMonths: number | null;
  readonly published: boolean;
  readonly modules: readonly CurriculumModule[];
  /** Questions with no module: the final examination a credential derives from. */
  readonly finalQuestions: readonly CurriculumQuestion[];
}

const MODULE_1_BODY = `
## The question people actually ask

Someone sends you an image and asks: **is this real?**

It is the wrong question, and answering it as asked is how practitioners lose
their credibility. "Real" bundles together at least three separate questions
that have different answers and different evidence behind them:

1. Was this produced by a machine rather than a camera or a person?
2. Is the thing it depicts true?
3. Is this the unaltered file that the person who made it produced?

Adam answers a narrow version of the first. It does not answer the second at
all. It answers the third only to the extent that a file declares its own
history. Keeping those apart is the whole skill, and the rest of this module
is about doing it precisely enough to say out loud.

## The four outcomes

Every Adam verification ends in exactly one of four outcomes. They are not
points on a scale from "fake" to "genuine". They describe **what was found**,
not how suspicious the file is.

**\`evidence-of-generation\`** — something in the file states or strongly
indicates that a machine produced it. A generative tool wrote a label into its
own output, or left behind the parameters of the run that produced it.

**\`possible-indicators\`** — something was found that is consistent with
generation but is also consistent with ordinary editing. It does not separate
the two.

**\`no-indicators-found\`** — the checks ran and found nothing pointing toward
generation. **This is not a finding of authenticity.** More on this below,
because it is the outcome that gets misread most often and most expensively.

**\`insufficient-evidence\`** — there was nothing readable to work with, so no
conclusion is offered. The bytes were not a container Adam could open, or the
server could not run the tool the check needs.

Note what separates the last two. \`no-indicators-found\` means checks ran and
came back empty. \`insufficient-evidence\` means no check ran at all. A result
that says "we looked and found nothing" and a result that says "we could not
look" are different claims, and a practitioner who reports them as the same
thing is overstating one of them.

## Signals, strength and direction

An outcome is assembled from **signals**. Each signal has a direction — it
points *toward* generation, *away* from it, or neither — and a strength:
conclusive, strong, weak, or informational.

The outcome follows mechanically. One conclusive or strong signal pointing
toward generation produces \`evidence-of-generation\`. Only weak ones produce
\`possible-indicators\`. Signals that were read but point nowhere produce
\`no-indicators-found\`. No signals at all produce \`insufficient-evidence\`.

Two examples worth knowing by name:

- An **IPTC digital source type of \`trainedAlgorithmicMedia\`** is a
  declaration the file makes about itself: this is what a generative tool
  writes to label its own output. It is conclusive, and it is read from the
  file rather than inferred from the pixels.
- **Generation parameters** — the sampler, step count and CFG scale that a
  Stable Diffusion interface writes into a PNG text chunk — are strong. This
  is the recipe for a sampling run. Nothing in photography or ordinary editing
  produces it.

Both are metadata, and metadata is editable. That is why even a conclusive
declaration is reported as evidence rather than as proof. Someone can write
that field onto a photograph; someone can strip it from a generated image. The
finding is "the file says this about itself", which is true regardless.

## The asymmetry, which is the entire point

Finding a marker and finding no marker are **not symmetrical**, and treating
them as though they were is the single most common failure in this work.

A marker that says "generated" is a positive observation. Something is present
in the file and you can point at the byte offset where it sits.

Finding nothing is an absence, and absences have cheap explanations. Take a
genuine photograph, screenshot it, send it through a messaging app, and save
it from there. Every piece of metadata the checks read has now been removed.
The file is a real photograph and returns \`no-indicators-found\`. Now take a
generated image and do the same thing. It is generated and also returns
\`no-indicators-found\`. The two files are indistinguishable to a check that
reads what a file declares about itself, because neither declares anything any
more.

This is why Adam's confidence in \`no-indicators-found\` is never higher than
low, no matter how many checks ran. More checks returning nothing does not
accumulate into reassurance.

**Absence of a marker is not evidence of authenticity.** If you remember one
sentence from this module, make it that one.

## Why the confidence is a word and not a number

Adam reports confidence as high, moderate or low, with a sentence saying what
produced it. It never reports a percentage.

A percentage implies a measured error rate: that the detector was run against a
labelled corpus and got a known proportion right. No such corpus has been run
against it. Quoting "87% confident" would be inventing the one number a reader
would rely on most, and a verification product that invents its headline number
has no business correcting anyone else's.

When a client asks for a percentage, the honest answer is that we do not have
one, and why.

## Three things a result never establishes

Every Adam result carries these three limits, and they are worth reading as
constraints on what you are allowed to say, not as disclaimers to scroll past:

- **It does not establish who created the content.** Adam does not identify
  people. It does not identify a speaker from their voice.
- **It does not establish whether what the content depicts is true.** A
  photograph with impeccable provenance can show a staged event. A verified
  file is not a verified fact.
- **Absence of a marker is not evidence of authenticity.** Re-encoding,
  screenshotting or saving from a messaging app removes all of it.

## Saying it out loud

Here is the difference between a practitioner and a person reading a dashboard.
Asked "is this photo real?" after a \`no-indicators-found\` result:

> **Don't say:** "Yes, it's real." · "It's probably genuine." · "It came back
> clean."
>
> **Do say:** "The checks we ran found nothing indicating it was generated.
> That is not the same as establishing it is a genuine photograph — if it was
> screenshotted or re-saved, there would be nothing left to find either way.
> And nothing here tells us whether what it shows actually happened."

The second answer is longer, less satisfying, and correct. Your job is to be
the person who gives it.
`.trim();

const MODULE_1: CurriculumModule = {
  key: "what-a-result-establishes",
  position: 1,
  title: "What a verification result establishes",
  objectives: [
    "Name the four outcomes a verification can reach and state what each one does and does not establish.",
    "Explain why no indicators found is not a finding of authenticity.",
    "Tell a signal's strength apart from a conclusion, and a declaration apart from an inference.",
    "State the three things a result never establishes, and answer a client's question without overstating any of them.",
  ],
  body: MODULE_1_BODY,
  questions: [
    {
      key: "clean-result-meaning",
      position: 1,
      prompt:
        "A verification returns `no-indicators-found`. What has been established?",
      kind: "single",
      options: [
        { key: "a", text: "The content is authentic." },
        { key: "b", text: "The content was not produced by a machine." },
        {
          key: "c",
          text: "The checks that ran found nothing pointing toward generation. The file may still have been generated.",
        },
        { key: "d", text: "The file could not be read, so no conclusion is available." },
      ],
      correct: ["c"],
      explanation:
        "The outcome describes what was found, not what is true. Checks ran and came back empty — which is " +
        "compatible with a genuine file and with a generated file whose markers were stripped. (d) describes " +
        "`insufficient-evidence`, where no check ran at all.",
      points: 2,
    },
    {
      key: "stripped-metadata-chain",
      position: 2,
      prompt:
        "A genuine photograph is screenshotted, sent through a messaging app, and saved from there before " +
        "being submitted. What outcome would you expect, and why?",
      kind: "single",
      options: [
        { key: "a", text: "`evidence-of-generation`, because re-encoding is itself a generation marker." },
        {
          key: "b",
          text: "`no-indicators-found`, because the metadata the checks read has been stripped by that chain of handling.",
        },
        { key: "c", text: "`insufficient-evidence`, because a screenshot is not a readable container." },
        { key: "d", text: "`possible-indicators`, because the absence of metadata is a weak indicator of generation." },
      ],
      correct: ["b"],
      explanation:
        "Screenshotting and messaging apps strip metadata. The file is still a readable image, so checks run and " +
        "return nothing. Note that a generated image put through the same chain produces the identical outcome — " +
        "which is exactly why this outcome cannot be read as reassurance.",
      points: 2,
    },
    {
      key: "stated-limits",
      position: 3,
      prompt: "Which of these does a verification result never establish? Select all that apply.",
      kind: "multiple",
      options: [
        { key: "a", text: "Who created the content." },
        { key: "b", text: "Whether what the content depicts is true." },
        { key: "c", text: "That a file with no markers is authentic." },
        { key: "d", text: "Whether the file's own metadata names a generative tool." },
      ],
      correct: ["a", "b", "c"],
      explanation:
        "The first three are the stated limits carried on every result. (d) is precisely what the checks do " +
        "establish: whether the file declares a generative tool in its own metadata.",
      points: 2,
    },
    {
      key: "iptc-declaration",
      position: 4,
      prompt:
        "A file carries an IPTC digital source type of `trainedAlgorithmicMedia`. How should this be described to a client?",
      kind: "single",
      options: [
        { key: "a", text: "Proof beyond doubt that the content was generated." },
        {
          key: "b",
          text: "A declaration the file makes about itself, read from the file rather than inferred from the pixels — strong enough to report as evidence of generation, but metadata remains editable.",
        },
        { key: "c", text: "An inference drawn from analysing the image's pixels." },
        { key: "d", text: "A cryptographic signature verified against a trust list." },
      ],
      correct: ["b"],
      explanation:
        "It is the field a generative tool writes to label its own output, so it is conclusive as a signal. But " +
        "it is still metadata: it can be written onto a photograph or stripped from a generated file. Evidence, " +
        "not proof — and nothing about it involves looking at the pixels.",
      points: 2,
    },
    {
      key: "c2pa-manifest-scope",
      position: 5,
      prompt: "A result reports that a C2PA provenance manifest is present. What has been verified?",
      kind: "single",
      options: [
        { key: "a", text: "The manifest's signature chain, against the C2PA trust list." },
        {
          key: "b",
          text: "That a manifest is present and what it claims. The signature is not verified, so its contents are reported as claims.",
        },
        { key: "c", text: "That the content is authentic and unaltered since capture." },
        { key: "d", text: "That the content was generated, since only generative tools write C2PA manifests." },
      ],
      correct: ["b"],
      explanation:
        "Verifying the signature chain needs the C2PA trust list, which is not integrated. The manifest's " +
        "contents are reported as claims rather than as verified facts, and the result says so. A manifest is " +
        "also neutral: cameras and editing tools write them too.",
      points: 2,
    },
    {
      key: "confidence-not-a-number",
      position: 6,
      prompt: "Why is confidence reported as a word rather than a percentage?",
      kind: "single",
      options: [
        { key: "a", text: "A percentage is harder to display in a report." },
        {
          key: "b",
          text: "A percentage would imply a measured error rate against a labelled corpus, and no such corpus has been run against this detector.",
        },
        { key: "c", text: "The detector is not able to compute a numeric score." },
        { key: "d", text: "Percentages are prohibited in forensic reporting." },
      ],
      correct: ["b"],
      explanation:
        "The number would be the one a reader relies on most, and it would be invented. A verification product " +
        "that fabricates its headline figure cannot credibly correct anyone else's.",
      points: 2,
    },
    {
      key: "insufficient-vs-none",
      position: 7,
      prompt:
        "Which of these situations produce `insufficient-evidence` rather than `no-indicators-found`? Select all that apply.",
      kind: "multiple",
      options: [
        { key: "a", text: "The bytes submitted are not a container the detector can open." },
        { key: "b", text: "The server has no media tools installed, so no video check could run." },
        { key: "c", text: "The file was read, every check completed, and none pointed toward generation." },
        { key: "d", text: "One weak indicator was found." },
      ],
      correct: ["a", "b"],
      explanation:
        "`insufficient-evidence` means no check ran. (c) is `no-indicators-found` — checks ran and found nothing. " +
        "(d) is `possible-indicators`. Note that (b) is an operational fault on the provider's side, not a " +
        "finding about the file, and should never be reported as one.",
      points: 2,
    },
    {
      key: "answering-the-client",
      position: 8,
      prompt:
        "A client asks \"so is this photo real?\" after a `no-indicators-found` result. Which answer is correct?",
      kind: "single",
      options: [
        { key: "a", text: "\"Yes — it came back clean.\"" },
        {
          key: "b",
          text: "\"The checks found nothing indicating it was generated. That is not the same as establishing it is a genuine photograph — if it was screenshotted or re-saved there would be nothing left to find either way. And nothing here tells us whether what it shows actually happened.\"",
        },
        { key: "c", text: "\"We can't tell you anything about this file.\"" },
        { key: "d", text: "\"It's about 85% likely to be genuine.\"" },
      ],
      correct: ["b"],
      explanation:
        "(a) converts an absence into a reassurance. (c) understates a result that did establish something. " +
        "(d) invents a number. (b) is longer and less satisfying, and it is the only one you can defend.",
      points: 2,
    },
  ],
};

export const ADAM_FOUNDATIONS: Curriculum = {
  key: "adam-verification-foundations",
  name: "Adam Verification Foundations",
  description:
    "What a content verification result establishes, what it does not, and how to say the difference out loud. " +
    "Written against what the verification engine actually does, not against what detection is imagined to do.",
  level: "foundation",
  passingScore: 70,
  // No cap while the programme is in draft. A cap is a decision about how
  // seriously the assessment is meant to be taken, and it belongs to whoever
  // signs the curriculum off, not to whoever typed it.
  maxAttempts: null,
  validityMonths: 24,
  // Draft. See the file header: one module of ten is not a programme, and the
  // database refuses to grade an unpublished one.
  published: false,
  modules: [MODULE_1],
  // The final examination is written once the modules it examines exist.
  // Issuance derives from a passing final attempt, so until this has
  // questions, no credential can be issued from this programme at all.
  finalQuestions: [],
};

export const CURRICULA: readonly Curriculum[] = [ADAM_FOUNDATIONS];
