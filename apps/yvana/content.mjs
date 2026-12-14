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

/**
 * The site's own address, used for canonical tags, the sitemap and Open Graph.
 *
 * Order matters, and the reason is not cosmetic. A canonical tag naming a
 * domain someone else owns tells a search engine that the real version of
 * this page lives over there — which would bury her own site rather than
 * rank it. So the placeholder is the LAST resort, not the first:
 *
 *   1. SITE_URL, once a real domain is bought and set.
 *   2. The Vercel production domain, which Vercel supplies at build time.
 *   3. The per-deployment Vercel URL, for previews.
 *   4. The placeholder, which only applies to a local build.
 *
 * One command overrides all of it:
 *   SITE_URL=https://example.com node build.mjs
 */
const deployedUrl = () => {
  const production = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (production) return `https://${production}`;
  const deployment = process.env.VERCEL_URL;
  return deployment ? `https://${deployment}` : null;
};

export const site = {
  url: process.env.SITE_URL || deployedUrl() || "https://yvana.com",
  name: "Affriee Darele Yvana",
  shortName: "Affriee Darele Yvana",
  role: "Founder. Entrepreneur. Technology Builder.",
  shortBio:
    "Ivorian entrepreneur and technology builder. Founder of Harmony Verify, and building Space " +
    "Social, Brandora Union, TeachMe AI and TikTrend while studying civil engineering.",
  // Confirmed by Yvana as the public address for this site.
  email: "dareleyvana@harmonyverify.org",
  locale: "en",
  creatorName: "YVQUEEN",
  // Nationality is a public professional fact and part of how she is found.
  // Nothing else personal appears anywhere on this site: no date of birth,
  // no telephone number, no address, no family, no documents.
  nationality: "Ivorian",
  country: "Côte d'Ivoire",
};

export const nav = [
  { href: "/about", label: "About" },
  { href: "/ventures", label: "Ventures" },
  { href: "/gallery", label: "Gallery" },
  { href: "/journal", label: "Journal" },
  { href: "/contact", label: "Contact" },
];

/* ============================================================== photography == */

/**
 * Photographs supplied by Affriee Darele Yvana.
 *
 * Every one is of her, supplied by her. No stock photography appears on this
 * site and none should be added: a personal site illustrated with a stranger
 * is worse than one with no pictures.
 *
 * Filenames are descriptive because a filename is read by image search, and
 * `alt` describes what is in the frame for someone who cannot see it —
 * written as description rather than as a place to repeat her name, which
 * helps nobody and is read as stuffing.
 */
export const photos = [
  {
    file: "affriee-darele-yvana-long-coat-city.jpg",
    alt: "Affriee Darele Yvana standing outside a modern building, wearing a full-length black coat and tailored trousers.",
    caption: "Abidjan",
    width: 327, height: 408,
  },
  {
    file: "affriee-darele-yvana-headshot.jpg",
    alt: "Headshot of Affriee Darele Yvana in a black blazer against a plain light background.",
    caption: "Portrait",
    width: 311, height: 417,
  },
  {
    file: "affriee-darele-yvana-brown-suit-seated.jpg",
    alt: "Affriee Darele Yvana seated in a tailored suit and clear-framed glasses, resting her chin on her hand.",
    caption: "Studio",
    width: 269, height: 410,
  },
  {
    file: "affriee-darele-yvana-white-shirt.jpg",
    alt: "Affriee Darele Yvana in a crisp white shirt, photographed against a plain backdrop.",
    caption: "Portrait",
    width: 268, height: 411,
  },
  {
    file: "affriee-darele-yvana-studio-portrait.jpg",
    alt: "Black-and-white studio portrait of Affriee Darele Yvana with her arms folded.",
    caption: "Studio",
    width: 394, height: 646,
  },
  {
    file: "affriee-darele-yvana-close-portrait.jpg",
    alt: "Close black-and-white portrait of Affriee Darele Yvana looking directly at the camera.",
    caption: "Portrait",
    width: 384, height: 650,
  },
  {
    file: "affriee-darele-yvana-working-laptop.jpg",
    alt: "Affriee Darele Yvana working at a laptop in a blazer, hair tied back.",
    caption: "Working",
    width: 318, height: 410,
  },
  {
    file: "affriee-darele-yvana-seated-blazer.jpg",
    alt: "Affriee Darele Yvana seated in a black blazer, photographed in black and white.",
    caption: "Portrait",
    width: 380, height: 417,
  },
  {
    file: "affriee-darele-yvana-glasses-portrait.jpg",
    alt: "Affriee Darele Yvana in clear-framed glasses, a white shirt and a black blazer.",
    caption: "Portrait",
    width: 280, height: 401,
  },
  {
    file: "affriee-darele-yvana-evening-portrait.jpg",
    alt: "Black-and-white full-length portrait of Affriee Darele Yvana in a long black dress.",
    caption: "Studio",
    width: 412, height: 654,
  },
  {
    file: "affriee-darele-yvana-studio-standing.jpg",
    alt: "Black-and-white studio portrait of Affriee Darele Yvana standing against a plain backdrop.",
    caption: "Studio",
    width: 408, height: 654,
  },
  {
    file: "affriee-darele-yvana-turtleneck-seated.jpg",
    alt: "Affriee Darele Yvana seated in a fitted turtleneck and belted trousers.",
    caption: "Portrait",
    width: 276, height: 410,
  },
  {
    file: "affriee-darele-yvana-profile-portrait.jpg",
    alt: "Black-and-white portrait of Affriee Darele Yvana looking downward.",
    caption: "Studio",
    width: 402, height: 660,
  },
];

/** The photograph used beside the hero and for social sharing. */
export const leadPhoto = photos[0];

/* ============================================================= ventures == */

export const ventures = [
  {
    slug: "harmony-verify",
    n: "01",
    name: "Harmony Verify",
    kind: "Technology venture",
    stage: "building",
    stageLabel: "In development",
    read: "An agentic AI evaluation company for healthcare — built to test whether clinical AI output can be trusted.",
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
      "A ten-agent evaluation pipeline, each agent owning a named dimension and required to produce evidence for every finding.",
      "An escalation system that routes a result to a human when the evaluation itself is not confident enough to stand alone.",
      "A synthetic validation dataset with deliberately planted defects, used to check whether the evaluation catches what it is supposed to catch.",
      "Per-agent cost attribution and an execution-mode record, so a result always says whether a real model, a deterministic rule, or a stand-in produced it.",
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
    stage: "building",
    stageLabel: "In development",
    read: "Verification for suspicious content — images, video, audio and statements — built to report evidence rather than a verdict.",
    site: null,
    summary:
      "Adam looks at content someone has a reason to doubt — a photograph, a clip, a recording, a claim — and reports what can and cannot be established about it.",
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
      "Four verification categories that all run: images, video, audio and statements.",
      "Images and video: provenance and generator metadata, container and stream analysis, missing audio tracks, frame counts that disagree with duration.",
      "Audio: spectral measurement for the band limit a voice synthesiser leaves behind, and for digital silence that a microphone in a room cannot record.",
      "Statements: the cited source is fetched and assessed for whether it resolves, when it was published, whether anyone is accountable for it, and whether it discusses the claim at all.",
    ],
    honesty:
      "Adam does not run a pixel or frame classifier, and it does not identify speakers — both by choice, not by omission. It reports what files declare about themselves and what their structure shows, every signal located so a reader can check it. It has no measured accuracy rate, so it does not quote one. Whether a source actually supports a claim is a judgement it does not yet make.",
  },
  {
    slug: "space-social",
    n: "03",
    name: "Space Social",
    kind: "Platform concept",
    stage: "concept",
    stageLabel: "Concept",
    read: "A platform connecting people who want to learn with people who have the expertise to teach them.",
    site: null,
    summary:
      "Space Social is a concept for connecting people seeking knowledge with mentors who have it, so that what someone knows becomes something they can offer.",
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
      "Space Social is a concept, not an operating marketplace. There is no platform, no users and no transactions. It is here because it is a real part of what I am working towards, not because it is something you can use.",
  },
  {
    slug: "brandora-union",
    n: "04",
    name: "Brandora Union",
    kind: "Business platform",
    stage: "concept",
    stageLabel: "Early concept",
    read: "A platform for developing, sourcing and managing branded products.",
    site: null,
    summary:
      "Brandora Union is a concept for the unglamorous middle of building a physical product brand: developing the product, finding who can make it, and managing what happens after.",
    problem: [
      "Starting a product brand looks like a design problem and is actually a coordination problem. Sourcing, sampling, minimum order quantities, quality, shipping and reordering are where most small brands stall.",
      "The knowledge needed to navigate that is held by people who do it daily and is almost never written down anywhere a newcomer can find it.",
      "Tools exist for selling. Far fewer exist for the part before selling, which is where the money and the mistakes are.",
    ],
    vision: [
      "One place to take a product from an idea to something manufactured, branded and reorderable, without having to learn supply chain management first.",
      "Particular attention to entrepreneurs building from markets where the sourcing infrastructure is not already on their doorstep.",
    ],
    building: [
      "At the concept stage. The problem is defined; no platform has been built and no suppliers are onboarded.",
    ],
    honesty:
      "Brandora Union is an early concept. There is no product, no supplier network and no customers. Nothing about it is operating.",
  },
  {
    slug: "teachme-ai",
    n: "05",
    name: "TeachMe AI",
    kind: "Learning project",
    stage: "concept",
    stageLabel: "Early concept",
    read: "An AI-powered learning project, built around explaining things properly rather than quizzing you.",
    site: null,
    summary:
      "TeachMe AI is an early project exploring what AI-assisted learning looks like when the goal is understanding rather than completion.",
    problem: [
      "Most AI study tools generate questions, summaries and flashcards. They are good at producing the appearance of studying and less good at the moment where something clicks.",
      "The useful thing a tutor does is notice precisely where your understanding broke and go back to that point. Almost nothing does that.",
    ],
    vision: [
      "A learning tool that works out what you have actually misunderstood and explains from there, rather than one that generates more material.",
      "Built for people learning outside a formal programme, which is how I learned most of what I know about business.",
    ],
    building: [
      "At the concept stage. The idea is defined; no product has been built.",
    ],
    honesty:
      "TeachMe AI is an early concept. There is no product and no users.",
  },
  {
    slug: "tiktrend",
    n: "06",
    name: "TikTrend",
    kind: "Tool",
    stage: "concept",
    stageLabel: "Early concept",
    read: "A tool for finding which products are gaining attention on TikTok before they peak.",
    site: null,
    summary:
      "TikTrend is an early project for spotting products gaining traction on TikTok early enough to act on it.",
    problem: [
      "By the time a product is obviously trending, the margin has gone. The people who do well are the ones who saw it two weeks earlier.",
      "Doing that by hand means watching a great deal of video and keeping notes nobody else can use.",
    ],
    vision: [
      "A way to see what is accelerating rather than what is already large, with enough context to judge whether it is worth sourcing.",
    ],
    building: [
      "At the concept stage. No tool has been built. Any version of this has to work within TikTok's own terms and published interfaces.",
    ],
    honesty:
      "TikTrend is an early concept. Nothing has been built, no data is being collected, and it is not available to anyone.",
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
      "Adam — four verification categories across images, video, audio and statements",
    ],
  },
  learning: {
    title: "What I taught myself",
    note: "Studied independently, outside any programme.",
    items: [
      "Entrepreneurship and how companies are actually built",
      "Business and financial literacy",
      "Software development and systems design",
      "The journeys of founders who built something lasting",
    ],
  },
  curious: {
    title: "What I am curious about",
    note: "Interests, not qualifications.",
    items: [
      "How technology changes an industry from the inside",
      "Architecture and construction technology",
      "Artificial intelligence and where it genuinely helps",
      "Distribution — why some good ideas travel and others never leave the room",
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
