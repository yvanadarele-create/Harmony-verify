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

const MODULE_2_BODY = `
## A file is a container, not a picture

An image file is not pixels with a name on it. It is a container: a sequence
of labelled records, only some of which are the picture. The rest describe
where the picture came from, and that is where every useful origin signal
lives.

Adam opens three image containers, identified by their leading bytes rather
than by the extension someone typed:

- **JPEG** — a run of marker segments. Metadata sits in the \`APP1\` segments.
- **PNG** — a run of length-tagged chunks. Text sits in \`tEXt\`, \`zTXt\` and
  \`iTXt\` chunks.
- **WebP** — RIFF chunks, with metadata in \`EXIF\` and \`XMP\` chunks.

If the bytes are none of those three, no image check runs at all and the
result is \`insufficient-evidence\`. A renamed file does not fool this and does
not help either: the format comes from the bytes.

## The five things worth finding in an image

**1. An IPTC digital source type of \`trainedAlgorithmicMedia\`.** The industry
term for "a generative model made this", written by the generator itself.
This is the strongest thing a file can say, and it is a declaration rather
than an inference. Its sibling
\`compositeWithTrainedAlgorithmicMedia\` says real and generated material were
combined. Both are graded conclusive.

**2. A C2PA manifest.** A record of how the file was produced and edited.
Adam reports that it is present and what it claims — and nothing about
whether the signature is genuine, because verifying the chain needs the C2PA
trust list and that is not integrated. A manifest is **neutral**: cameras and
editing tools write them too. It is evidence about provenance, not about
generation.

**3. A generator's name in a software field.** Midjourney, DALL·E, Stable
Diffusion, Adobe Firefly and others leave their name in XMP, EXIF \`Software\`
or a PNG text chunk. Strong, not conclusive.

**4. A generation recipe.** The parameters of the sampling run that produced
the image. Strong — and the most interesting signal in the set, for the
reason in the next section.

**5. EXIF, present or absent.** EXIF of the kind a camera writes points
weakly *away* from generation, and no further: EXIF can be copied onto any
file. Its **absence** is graded informational and points nowhere at all,
because a screenshot, an export or a messaging app all strip it.

Only the first four can ever push a result toward generation. Nothing in this
list can establish that a file is genuine.

## A name is a label; a recipe is a record

A vendor name in a metadata field is a string someone could type. A recipe is
different in kind.

When a Stable Diffusion interface writes \`Steps: 28, Sampler: DPM++ 2M, CFG
scale: 7\` into a PNG text chunk called \`parameters\`, that is the operational
record of a diffusion schedule. A camera does not write it. An editor does not
write it. There is no ordinary route by which a photograph acquires it.
ComfyUI writes its whole node graph — full of \`"class_type"\` and
\`"widgets_values"\` entries — into a chunk called \`prompt\`, which never
mentions ComfyUI anywhere inside it.

Both are still metadata, so both are graded strong rather than conclusive. But
notice which direction the forgery runs. Planting a recipe on a real
photograph would be work done to make your own genuine picture look
machine-made — a rare thing to want. **The common attack runs the other way:
stripping metadata, which no metadata check can survive.** That asymmetry is
why finding a recipe means a great deal and finding nothing means very little.

## The records that are compressed

PNG text comes in three flavours and two of them are compressed. \`tEXt\` is
plain; \`zTXt\` is deflate-compressed; \`iTXt\` may be either.

This matters practically: a tool that searches the raw bytes of a file for the
word "Steps" will find a ComfyUI graph or a compressed A1111 block **not at
all**, and will report a clean file. The records have to be decompressed
before anything is searched. If you are comparing tools, this is a concrete
thing to test them on rather than a matter of opinion.

## Video and audio: structure and measurement

Video and audio carry the same declared markers — a generator's name, a C2PA
manifest, processing declarations — read from the container. They also offer
two things an image does not.

**Structural facts about the container.** No audio track at all. A clip that
is short and exactly one of the handful of sizes generators emit. A declared
frame count that disagrees with duration × frame rate. More than one video
stream. Each points at assembly or generation — and each has an ordinary
explanation sitting next to it: screen recordings are silent too, short clips
are short, trimming changes frame counts, edited files carry extra streams.

**Measurements of the audio itself**, which are not metadata and do not vanish
when metadata is stripped:

- *A spectral ceiling* — almost no energy above 10 kHz. Neural voice synthesis
  produces this. So does any lossy codec at a modest bitrate, which means a
  genuine recording sent through a messaging app looks identical.
- *Digital silence* — passages of exact zero with no noise underneath. A
  microphone in a room cannot record that. An editor's noise gate can.
- *A synthesis-shaped container* — mono at a sample rate speech synthesis
  commonly emits, where capture devices default to 44.1 or 48 kHz. Voice notes
  are mono at those rates too.
- *A DC offset* — a waveform not centred on zero, pointing at a processing
  chain. Faulty hardware does it as well.

Every one of these is graded **weak**, and the innocent explanation is printed
in the result beside the finding. That is not hedging. It is the finding.

## Weak signals do not add up

This is the rule practitioners get wrong most often after the one in module 1.

A weak signal is not a small quantity of proof that accumulates. It is an
observation with at least one ordinary explanation. Five of them are five
observations that each have an ordinary explanation, and five ordinary
explanations are not suspicious.

So the logic does not add them. One conclusive or strong indicator produces
\`evidence-of-generation\`. Weak indicators — one of them or ten — produce
\`possible-indicators\` and stop there. A result with many weak signals is not
closer to proof than a result with one; it is a longer list of things that did
not settle the question.

If you find yourself narrating a stack of weak findings toward a conclusion,
you have left what the evidence supports.

## What each handling step destroys

| What was done to the file | What survives |
|---|---|
| Nothing — the original as written by the tool or camera | Everything: declarations, manifest, recipe, EXIF |
| Re-encoded or exported from an editor | Usually the editor's own name; the rest is unreliable |
| Uploaded to most social platforms | Little to nothing; many strip metadata on upload |
| Sent through a messaging app | Typically nothing |
| Screenshotted | Nothing. The pixels are new bytes with no history |

Read that table in the direction that matters: **the result you get describes
the file you were given, not the file that was made.** A clean result on a
screenshot is a fact about the screenshot.

## What to ask before you run anything

When someone hands you a file, four questions decide whether the answer will
be worth anything:

1. **Is this the original, or a copy of a copy?** Ask for the file as it left
   its creator — the actual attachment, not a re-share.
2. **How did it reach you?** Each hop in that chain is a row in the table
   above.
3. **Was it screenshotted at any point?** If yes, say up front that a metadata
   check cannot tell them much, and do not let a clean result be read as
   reassurance.
4. **What question are you actually being asked?** "Was this machine-made" and
   "is this true" are different questions, and only one of them is in scope.

A submission you know to be a screenshot of a forward is not useless, but you
should say what it can yield before you run it rather than afterwards. The
practitioner who sets that expectation first is the one whose clean results
still mean something.
`.trim();

const MODULE_2: CurriculumModule = {
  key: "where-the-evidence-lives",
  position: 2,
  title: "Where the evidence lives, and what destroys it",
  objectives: [
    "Name the containers a provenance check can open and the records inside them that carry origin evidence.",
    "Tell a generator's name apart from a generation recipe, and say why one is far harder to acquire innocently.",
    "Describe what each step of ordinary handling removes, and read a result as a statement about the file you were given.",
    "Explain why weak indicators do not accumulate, and ask a submitter the questions that decide whether a run is worth doing.",
  ],
  body: MODULE_2_BODY,
  questions: [
    {
      key: "which-containers",
      position: 1,
      prompt:
        "Which image containers can be opened for a provenance check, and how is the format decided?",
      kind: "single",
      options: [
        { key: "a", text: "Any image format, decided by the file extension." },
        { key: "b", text: "JPEG, PNG and WebP, decided by the file's leading bytes rather than its extension." },
        { key: "c", text: "JPEG and PNG only, decided by the extension." },
        { key: "d", text: "Whatever the browser can display, decided by the media type the uploader sends." },
      ],
      correct: ["b"],
      explanation:
        "Three containers, identified by their magic bytes. Renaming a file changes nothing: a PDF renamed .png is still read as a PDF and produces `insufficient-evidence` rather than a false clean result.",
      points: 2,
    },
    {
      key: "comfyui-graph",
      position: 2,
      prompt:
        "A PNG carries a text chunk whose keyword is `prompt`, containing many `\"class_type\"` and `\"widgets_values\"` entries. What have you found, and how strong is it?",
      kind: "single",
      options: [
        { key: "a", text: "A user's typed prompt. Weak — people paste prompts into captions all the time." },
        { key: "b", text: "A ComfyUI node graph: the record of a generation run. Strong, because nothing in photography or ordinary editing writes one — but still metadata, so not conclusive." },
        { key: "c", text: "A C2PA manifest, which must be signature-verified before it means anything." },
        { key: "d", text: "Corrupted EXIF, which should be reported as insufficient evidence." },
      ],
      correct: ["b"],
      explanation:
        "The chunk is called `prompt` and never mentions ComfyUI, which is exactly why the keyword and the shape of the contents both matter. It is the operational record of a run, not a name someone typed.",
      points: 2,
    },
    {
      key: "recipe-vs-name",
      position: 3,
      prompt:
        "Why is a generation recipe harder to produce by accident than a generator's name in a software field?",
      kind: "single",
      options: [
        { key: "a", text: "Recipes are cryptographically signed; names are not." },
        { key: "b", text: "Recipes cannot be edited or removed; names can." },
        { key: "c", text: "A name is a string anyone could type, while a recipe is the operational record of a sampling run that no camera or editor produces — and forging one would mean making your own genuine photo look machine-made." },
        { key: "d", text: "Recipes survive screenshots and messaging apps, while names do not." },
      ],
      correct: ["c"],
      explanation:
        "(a) is false — nothing about a recipe is signed. (b) and (d) are false: both are metadata and both are stripped by the same handling. The difference is how implausible a recipe is to acquire innocently, and how little anyone would gain by planting one.",
      points: 2,
    },
    {
      key: "c2pa-neutral",
      position: 4,
      prompt:
        "A file carries a C2PA manifest. What does its presence contribute to the verdict?",
      kind: "single",
      options: [
        { key: "a", text: "It pushes the result toward generation, since generative tools write manifests." },
        { key: "b", text: "It pushes the result away from generation, since it proves an unbroken chain from capture." },
        { key: "c", text: "Nothing in either direction. It is reported as present, with what it claims, and its signature is not verified because the trust list is not integrated." },
        { key: "d", text: "It makes the result conclusive, because manifests are tamper-evident." },
      ],
      correct: ["c"],
      explanation:
        "Cameras and editing tools write manifests too, so presence is neutral. And an unverified manifest is a set of claims — reporting it as proof of anything would be asserting something that was never checked.",
      points: 2,
    },
    {
      key: "weak-do-not-accumulate",
      position: 5,
      prompt:
        "A video returns five weak indicators pointing toward generation and no strong or conclusive one. What outcome does this produce, and why?",
      kind: "single",
      options: [
        { key: "a", text: "`evidence-of-generation` — five indicators together outweigh a single strong one." },
        { key: "b", text: "`possible-indicators` — weak indicators do not accumulate into a stronger conclusion, however many there are, because each one has an ordinary explanation of its own." },
        { key: "c", text: "`no-indicators-found` — weak indicators are discarded." },
        { key: "d", text: "`insufficient-evidence` — a verdict needs at least one strong indicator." },
      ],
      correct: ["b"],
      explanation:
        "Only a strong or conclusive indicator reaches `evidence-of-generation`. Five weak findings are five observations that each have an innocent explanation, and five innocent explanations are not suspicious. Narrating a stack of weak findings toward a conclusion is leaving what the evidence supports.",
      points: 2,
    },
    {
      key: "screenshot-destroys",
      position: 6,
      prompt:
        "A file is screenshotted and the screenshot is submitted. Which of these are gone? Select all that apply.",
      kind: "multiple",
      options: [
        { key: "a", text: "The IPTC digital source type, if the original carried one." },
        { key: "b", text: "Any C2PA manifest." },
        { key: "c", text: "A generation recipe in a PNG text chunk." },
        { key: "d", text: "What the image visibly shows." },
      ],
      correct: ["a", "b", "c"],
      explanation:
        "A screenshot is new bytes with no history: every record is gone. Only the visible content survives, which is why the result describes the screenshot rather than the file that was made.",
      points: 2,
    },
    {
      key: "spectral-ceiling-report",
      position: 7,
      prompt:
        "An audio submission shows almost no energy above 10 kHz. How should this be reported?",
      kind: "single",
      options: [
        { key: "a", text: "As evidence of synthesis, since neural voice models produce exactly this." },
        { key: "b", text: "As a weak indicator, stated together with the fact that any lossy codec at a modest bitrate produces the same thing — so a genuine recording sent through a messaging app looks identical." },
        { key: "c", text: "As proof the recording is genuine, since real microphones roll off at high frequencies." },
        { key: "d", text: "As insufficient evidence, since spectral measurements are not admissible." },
      ],
      correct: ["b"],
      explanation:
        "The innocent explanation is not a caveat attached to the finding — it is part of the finding, and the result prints it next to the observation for that reason.",
      points: 2,
    },
    {
      key: "asking-for-the-original",
      position: 8,
      prompt:
        "A client sends you a screenshot of something forwarded to them in a messaging app and asks whether it is AI-generated. Which of these belong in your reply? Select all that apply.",
      kind: "multiple",
      options: [
        { key: "a", text: "A request for the original file as it left its creator, rather than the forward." },
        { key: "b", text: "A statement, made before you run anything, that a metadata check on a screenshot can tell them very little." },
        { key: "c", text: "A question about how the file reached them, since each hop may have stripped something." },
        { key: "d", text: "An assurance that you will be able to say whether the event it depicts actually happened." },
      ],
      correct: ["a", "b", "c"],
      explanation:
        "(d) is outside what any of this establishes — whether the content depicts something true is a different question, and promising it is how a practitioner's credibility goes. Setting the expectation before the run, not after, is what keeps a clean result meaningful.",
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
  modules: [MODULE_1, MODULE_2],
  // The final examination is written once the modules it examines exist.
  // Issuance derives from a passing final attempt, so until this has
  // questions, no credential can be issued from this programme at all.
  finalQuestions: [],
};

export const CURRICULA: readonly Curriculum[] = [ADAM_FOUNDATIONS];
