/**
 * Everything the site says, in one place.
 *
 * The pages are generated from this file by build.mjs. Adding a journal entry
 * means adding one object to `journal.entries` and re-running the build; it
 * never means editing markup. Same for ventures, creator links and interests.
 *
 * TWO RULES THIS FILE KEEPS, because the site is about a real person:
 *
 * 1. Nothing here is invented. No age, no awards, no revenue, no customers,
 *    no funding, no partnerships, no follower counts, no qualifications
 *    beyond "studies civil engineering". Where a fact is not known, the value
 *    is `null` and the page renders a visible placeholder rather than a
 *    plausible-sounding guess.
 *
 * 2. Ambition and achievement are kept apart. `stage` on each venture says
 *    how far along it actually is, and the copy is written so that a reader
 *    cannot mistake a thing being built for a thing that is finished.
 */

export const site = {
  // Placeholder domain, confirmed with Yvana. One command rewrites every
  // absolute URL when the real one is chosen:
  //   SITE_URL=https://example.com node apps/yvana/build.mjs
  url: process.env.SITE_URL || "https://yvana.com",
  name: "Yvana",
  shortBio:
    "Entrepreneur and independent builder. Civil engineering student. Building Harmony Verify, Adam and Space Social.",
  // Confirmed by Yvana as the public address for this site.
  email: "dareleyvana@harmonyverify.org",
  locale: "en",
  creatorName: "YVQUEEN",
};

export const nav = [
  { href: "/about", label: "About" },
  { href: "/ventures", label: "Ventures" },
  { href: "/creator", label: "Creator" },
  { href: "/journal", label: "Journal" },
  { href: "/contact", label: "Contact" },
];

/* ============================================================= ventures == */

export const ventures = [
  {
    slug: "harmony-verify",
    n: "01",
    name: "Harmony Verify",
    kind: "Technology venture",
    stage: "building",
    stageLabel: "In development",
    // One line, for the index rows.
    read: "An evaluation platform for AI used in healthcare — built to test whether clinical AI output can be trusted.",
    site: "https://harmonyverify.org",
    summary:
      "Harmony Verify evaluates AI-generated clinical output. Not whether a model sounds confident — whether what it produced holds up when you check it against the material it was given.",
    problem: [
      "Healthcare organisations are being offered AI that writes discharge summaries, drafts referrals, suggests next steps and answers clinical questions. The part nobody has solved is how you check it.",
      "A model that is wrong in a plausible way is more dangerous than one that is obviously broken, because the plausible answer gets used. And a system that is right on a Tuesday and wrong on a Thursday is not usable in a hospital, however good its average score looks.",
      "Most evaluation today is a clinician reading a sample and forming an impression. That does not scale, it is not reproducible, and it cannot tell you whether the thing got worse after an update.",
    ],
    vision: [
      "A platform that can say, with evidence attached, what an AI system actually did: where it was accurate, where it filled a gap with something that was never in the record, where its stated confidence did not match whether it was right.",
      "Evaluation is split across specialised agents rather than one model grading everything. Each dimension — accuracy, clinical relevance, safety, evidence quality, consistency, calibration, robustness — has an agent that owns it and has to cite what it found.",
      "Alongside that, an expert workspace where qualified clinicians can contribute assessments in their own specialty, so the system is shaped by people who actually do the work rather than by whoever wrote the rubric.",
    ],
    building: [
      "A ten-agent evaluation pipeline, with each agent owning a named dimension and required to produce evidence for every finding.",
      "An escalation system that routes a result to a human when the evaluation itself is not confident enough to stand alone.",
      "A synthetic validation dataset with deliberately planted defects, used to check whether the evaluation catches what it is supposed to catch.",
      "Per-agent cost attribution and an execution-mode record, so a result always says whether it came from a real model, a deterministic rule, or a stand-in.",
      "An expert workspace for specialty-specific clinical review.",
    ],
    honesty:
      "Harmony Verify has not been clinically validated. It has not been deployed in a hospital. Its evaluation agents have not been shown to match expert clinical judgement, because that study has not been run. What exists is working software and a method for checking it — not a proven clinical result.",
  },
  {
    slug: "adam",
    n: "02",
    name: "Adam",
    kind: "Product",
    stage: "early",
    stageLabel: "Early development",
    read: "Verification for suspicious content — statements, images and video — built to report evidence rather than a verdict.",
    site: null,
    summary:
      "Adam looks at content someone has a reason to doubt — a claim, a photograph, a video — and reports what can and cannot be established about it.",
    problem: [
      "It is now cheap to produce a convincing image, a convincing voice and a convincing quote. It is still slow and expensive to check one.",
      "The tools that exist mostly return a score: 87% likely AI-generated. A number like that is not usable by someone who has to defend a decision, because it cannot be examined, questioned or explained to anyone else.",
      "And the failure that matters most is the quiet one: treating missing information as reassurance. An image with its metadata stripped is not an authentic image. It is an image you know less about.",
    ],
    vision: [
      "A verification tool that reports evidence, not confidence theatre. Every signal it finds should be something a person can look at, locate in the file and disagree with.",
      "Separate answers to separate questions. Whether a claim is true, whether a file has been altered, and whether something was machine-generated are three different questions, and collapsing them into one score destroys the only information worth having.",
      "An honest inconclusive. When the material does not support a finding, saying so is the correct output, not a failure of the product.",
    ],
    building: [
      "Versioned verification frameworks — one each for statements, images, audio and video — that define what counts as evidence before any detector is wired in.",
      "Container and metadata parsing, with provenance signals reported individually and located in the file.",
      "A result format that separates findings from verdicts and refuses to score what it cannot support.",
    ],
    honesty:
      "Adam cannot reliably detect deepfakes, manipulated video or false statements today, and this site will not say otherwise. Image provenance analysis is the part that works. Audio, video and statement verification are in development. Any claim about detection accuracy would be invented, so none is made.",
  },
  {
    slug: "space-social",
    n: "03",
    name: "Space Social",
    kind: "Platform concept",
    stage: "concept",
    stageLabel: "Concept",
    read: "A platform connecting people who have knowledge and skills with people who need them.",
    site: null,
    summary:
      "Space Social is a concept for connecting people who know how to do something with people who want to learn it or need it done.",
    problem: [
      "Enormous amounts of useful knowledge sit with people who have no practical route to turning it into income — a tradesperson who can teach, an engineer who can mentor, a student who is genuinely good at one specific thing.",
      "And the people who need that knowledge usually cannot find them. They find courses, content and advertising instead of a person who has actually done the work.",
      "The platforms that do exist tend to serve one side well and the other badly, or take so much of the value that it stops being worth anyone's time.",
    ],
    vision: [
      "A place where expertise becomes something you can offer — as teaching, as a service, as a product — without needing to build an audience or a business first.",
      "Equal attention to both sides: the person with knowledge needs a reason to stay, and the person seeking it needs to trust what they are getting.",
    ],
    building: [
      "At the concept stage. The problem and the shape of a solution are written down; no product has been built.",
    ],
    honesty:
      "Space Social is a concept, not an operating marketplace. There is no platform, no users and no transactions. It is included here because it is a real part of what I am thinking about, not because it is a product you can use.",
  },
];

/* ============================================================== creator == */

export const creator = {
  name: "YVQUEEN",
  intro:
    "I make things in public under the name YVQUEEN. Partly because explaining an idea is how I find out whether I actually understand it, and partly because distribution is not a thing you bolt on at the end — if you cannot reach people, the product does not matter.",
  why: [
    "Building something and telling people about it are not separate skills. I want to be good at both.",
    "Most technical explanation is either too shallow to be useful or written for people who already understand it. There is a lot of room in between.",
    "An audience built on being useful is worth more than one built on being loud.",
  ],
  topics: [
    { name: "Building in public", note: "What I am working on, what broke, what I changed." },
    { name: "AI, explained properly", note: "How these systems actually behave, including where they fail." },
    { name: "Entrepreneurship", note: "Finding problems, testing ideas, the unglamorous middle part." },
    { name: "Engineering and construction", note: "What I am studying, and what it teaches about building anything." },
    { name: "Learning in public", note: "Languages, tools, subjects I am working through." },
    { name: "Digital culture", note: "How people use products, and what that says about what to build." },
  ],
  // Every URL here is null until Yvana supplies it. The page renders a
  // clearly marked placeholder instead of a dead link — a link that goes
  // nowhere is worse than one that is visibly not ready yet.
  channels: [
    { name: "YouTube", handle: null, url: null },
    { name: "Instagram", handle: null, url: null },
    { name: "TikTok", handle: null, url: null },
    { name: "X", handle: null, url: null },
    { name: "LinkedIn", handle: null, url: null },
  ],
  // Add a video by putting its YouTube id here. Until then the slot renders
  // an empty state that says what goes in it.
  featured: [
    { title: null, youtubeId: null, note: "Featured video" },
    { title: null, youtubeId: null, note: "Featured video" },
  ],
};

/* =========================================================== background == */

export const background = {
  studying: {
    title: "What I study",
    note: "Civil engineering, with a focus on building construction.",
    items: [
      "Structural principles and how loads actually travel through a building",
      "Construction methods and materials",
      "Reading a project as a system of constraints rather than a drawing",
    ],
  },
  built: {
    title: "What I have built",
    note: "Software that exists and runs, at the stage described on each venture page.",
    items: [
      "Harmony Verify — evaluation pipeline, API and web application",
      "Adam — verification frameworks and image provenance analysis",
    ],
  },
  learning: {
    title: "What I am learning",
    note: "Actively working through, not claiming to have mastered.",
    items: [
      "Software development and systems design",
      "Product design and how people actually use what you build",
      "Business strategy, distribution and how companies are built",
      "Languages, for work that is not limited to one market",
    ],
  },
  curious: {
    title: "What I am curious about",
    note: "Interests, not qualifications.",
    items: [
      "How technology changes an industry from the inside",
      "Architecture and construction technology",
      "Artificial intelligence and where it genuinely helps",
      "Communication, storytelling and why some ideas travel",
    ],
  },
};

/* ============================================================== journal == */

/**
 * Add an entry by adding an object here, newest first, then re-running the
 * build. `body` is an array of paragraphs; `summary` is what shows in the
 * list. An entry with `draft: true` is skipped entirely.
 */
export const journal = {
  intro:
    "Notes on what I am building, what I am reading and what I got wrong. Written when I have something worth saying rather than on a schedule.",
  entries: [],
};
