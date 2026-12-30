/**
 * Generates the site from content.mjs.
 *
 * Static HTML out, no framework, no client-side routing. The chrome lives in
 * exactly one place here, so the header and footer cannot drift between nine
 * pages the way they do when each page owns a copy.
 *
 * Run:  node apps/yvana/build.mjs
 *       SITE_URL=https://example.com node apps/yvana/build.mjs
 */

import { writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { site, nav, ventures, creator, background, journal, photos, leadPhoto } from "./content.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const out = (p) => join(here, p);

/* ----------------------------------------------------------- utilities -- */

/** Escapes text destined for HTML. Every piece of content goes through this
 *  or through `raw()`, so an apostrophe in a venture name cannot break a page. */
const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Marks a string as already-safe HTML (used for copy with inline <em>). */
const raw = (s) => ({ __html: String(s) });
const h = (v) => (v && typeof v === "object" && "__html" in v ? v.__html : esc(v));

const p = (text) => `<p>${h(text)}</p>`;
const paras = (arr) => arr.map(p).join("\n        ");
const list = (arr) => `<ul>\n${arr.map((i) => `          <li>${h(i)}</li>`).join("\n")}\n        </ul>`;

/* ------------------------------------------------------------- chrome --- */

function head({ title, description, path, type = "website", extraJsonLd = null }) {
  // Must match the sitemap exactly, trailing slash included, or the checker
  // reports a canonical that points outside the sitemap it belongs to.
  const url = `${site.url}${path === "/" ? "/" : path}`;
  // A 1200x630 card built from a real photograph of her — see
  // assets/img/og.png. Pointing og:image straight at a portrait file looked
  // right in the markup and wrong everywhere it was shared: tall images get
  // centre-cropped to this ratio by every platform that renders them.
  const ogImage = `${site.url}/assets/img/og.png`;
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(url)}">
<meta name="robots" content="index, follow, max-image-preview:large">

<meta property="og:type" content="${esc(type)}">
<meta property="og:site_name" content="${esc(site.name)}">
<meta property="og:locale" content="en_US">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(ogImage)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Affriee Darele Yvana — Founder. Entrepreneur. Technology Builder.">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${esc(ogImage)}">

<link rel="icon" href="/assets/img/icon-192.png" type="image/png" sizes="192x192">
<link rel="icon" href="/assets/img/icon-96.png" type="image/png" sizes="96x96">
<link rel="icon" href="/assets/img/icon-48.png" type="image/png" sizes="48x48">
<link rel="icon" href="/assets/img/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/assets/img/icon-192.png">
<meta name="theme-color" content="#FFFFFF">

<link rel="preload" href="/assets/fonts/bodoni-moda-var-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/assets/fonts/inter-var-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/css/site.css">
${extraJsonLd ? `<script type="application/ld+json">\n${JSON.stringify(extraJsonLd, null, 2)}\n</script>` : ""}`;
}

function masthead(current) {
  const links = nav
    .map((n) => {
      const isCurrent = n.href === current || (current !== "/" && current.startsWith(n.href) && n.href !== "/");
      return `      <a href="${esc(n.href)}"${isCurrent ? ' aria-current="page"' : ""}>${esc(n.label)}</a>`;
    })
    .join("\n");
  return `<header class="masthead" id="masthead">
  <div class="wrap masthead__in">
    <a class="wordmark" href="/">Affriee Darele <span>Yvana</span></a>
    <button class="nav__toggle" type="button" aria-expanded="false" aria-controls="nav" aria-label="Menu">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
    </button>
    <nav class="nav" id="nav" aria-label="Primary">
${links}
    </nav>
  </div>
</header>`;
}

function footer() {
  const ventureLinks = ventures
    .map((v) => `        <li><a href="/ventures/${esc(v.slug)}">${esc(v.name)}</a></li>`)
    .join("\n");
  // The creator page is deliberately not in the top navigation — it is a side
  // of the work, not a main section — but it must be reachable from somewhere,
  // or it sits in the sitemap with nothing linking to it.
  const footerNav = [...nav, { href: "/creator", label: `Creator — ${creator.name}` }];
  const navLinks = footerNav.map((n) => `        <li><a href="${esc(n.href)}">${esc(n.label)}</a></li>`).join("\n");
  return `<footer class="foot">
  <div class="wrap">
    <div class="foot__grid">
      <div>
        <h2>Let's talk.</h2>
        <p>If you are building something, working on one of these problems, or want to ask about an idea — write to me.</p>
        <p><a class="arrow" href="/contact">Get in touch</a></p>
      </div>
      <div>
        <p class="foot__label">Ventures</p>
        <ul>
${ventureLinks}
        </ul>
      </div>
      <div>
        <p class="foot__label">Site</p>
        <ul>
${navLinks}
        </ul>
      </div>
    </div>
    <div class="foot__base">
      <span>&copy; ${new Date().getFullYear()} ${esc(site.name)}</span>
      <span>Built and maintained by me.</span>
    </div>
  </div>
</footer>`;
}

function page({ title, description, path, body, type, extraJsonLd }) {
  return `<!DOCTYPE html>
<html lang="en" class="no-js">
<head>
${head({ title, description, path, type, extraJsonLd })}
<script>document.documentElement.classList.remove('no-js');document.documentElement.classList.add('js');</script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
${masthead(path)}
<main id="main">
${body}
</main>
${footer()}
<script src="/assets/js/site.js" defer></script>
</body>
</html>
`;
}

/* --------------------------------------------------------- components --- */

const stagePill = (v) =>
  `<span class="stage stage--${esc(v.stage)}">${esc(v.stageLabel)}</span>`;

/** The venture index: an editorial list, not a grid of equivalent cards. */
function ventureIndex({ dark = false } = {}) {
  const rows = ventures
    .map(
      (v) => `    <a class="index__row" href="/ventures/${esc(v.slug)}">
      <span class="index__n">${esc(v.n)}</span>
      <span class="index__name">${esc(v.name)}</span>
      <p class="index__read">${esc(v.read)}</p>
      <span class="index__go">${stagePill(v)}</span>
    </a>`
    )
    .join("\n");
  return `  <div class="index"${dark ? "" : ""}>
${rows}
  </div>`;
}

function factsGrid(keys = ["studying", "built", "learning", "curious"]) {
  const cells = keys
    .map((k) => {
      const f = background[k];
      return `    <div class="fact">
      <h3>${esc(f.title)}</h3>
      <p>${esc(f.note)}</p>
      ${list(f.items)}
    </div>`;
    })
    .join("\n");
  return `  <div class="facts facts--4">\n${cells}\n  </div>`;
}

/* ------------------------------------------------------- photography ----
   Images carry width and height from the file itself (see content.mjs), so
   the browser reserves the right box before the bytes arrive and nothing on
   the page jumps. `loading` is eager only for the one photograph above the
   fold; everything else is deferred. */

const photoByFile = new Map(photos.map((ph) => [ph.file, ph]));

/** Looks a photograph up by filename and fails loudly if it is missing, so a
 *  renamed file breaks the build rather than shipping a silent broken image. */
function photo(file) {
  const found = photoByFile.get(file);
  if (!found) throw new Error(`build: no photograph named ${file} in content.mjs`);
  return found;
}

function figure(ph, { caption = true, eager = false, sizes = null } = {}) {
  return `  <figure class="figure">
    <img src="/assets/img/photos/${esc(ph.file)}" alt="${esc(ph.alt)}"
         width="${ph.width}" height="${ph.height}"
         loading="${eager ? "eager" : "lazy"}" decoding="async"${eager ? ' fetchpriority="high"' : ""}${sizes ? ` sizes="${esc(sizes)}"` : ""}>
${caption ? `    <figcaption>${esc(ph.caption)}</figcaption>\n` : ""}  </figure>`;
}

function gallery(items) {
  return `  <div class="gallery">\n${items.map((ph) => figure(ph)).join("\n")}\n  </div>`;
}

/** A photograph paired with copy. Text first in the markup so a screen reader
 *  and a narrow screen both get the words before the picture. */
function bandPhoto(file, html) {
  const ph = photo(file);
  return `  <div class="band-photo">
    <div>
${html}
    </div>
    <img src="/assets/img/photos/${esc(ph.file)}" alt="${esc(ph.alt)}"
         width="${ph.width}" height="${ph.height}" loading="lazy" decoding="async">
  </div>`;
}

export { esc, raw };

/* -------------------------------------------------------------- pages --- */

const personSchema = {
  "@context": "https://schema.org",
  "@type": "Person",
  name: "Affriee Darele Yvana",
  alternateName: "Yvana",
  url: site.url,
  email: `mailto:${site.email}`,
  image: `${site.url}/assets/img/photos/${leadPhoto.file}`,
  description: site.shortBio,
  jobTitle: "Founder and technology builder",
  nationality: { "@type": "Country", name: "Côte d'Ivoire" },
  knowsAbout: [
    "Artificial intelligence evaluation",
    "Healthcare AI",
    "Content verification",
    "Civil engineering",
    "Building construction",
    "Entrepreneurship",
    "Product design",
  ],
  // Only ventures with a public site are given a URL; the rest are named
  // without one, because a schema entry pointing nowhere is a broken claim.
  worksFor: ventures
    .filter((v) => v.site)
    .map((v) => ({ "@type": "Organization", name: v.name, url: v.site })),
};

const pages = [];

/* --- home ---------------------------------------------------------------- */

pages.push({
  file: "index.html",
  path: "/",
  title: "Affriee Darele Yvana — Founder and technology builder",
  description:
    "Ivorian founder and technology builder. Building Harmony Verify, Adam, Space Social, " +
    "Brandora Union, TeachMe AI and TikTrend, while studying civil engineering.",
  extraJsonLd: {
    ...personSchema,
    mainEntityOfPage: site.url,
  },
  body: `<section class="hero">
  <div class="wrap">
    <div class="hero__split">
      <div>
        <h1 class="display display--name">Affriee Darele Yvana</h1>
        <p class="hero__role">Founder. Entrepreneur. Technology Builder.</p>
        <p class="lede">I am an entrepreneur from Côte d'Ivoire. I build technology products, and I am studying civil engineering while I do it.</p>
        <p class="lede">I started young, selling sweets. I am still doing the same thing with harder problems: find something people actually need, build it properly, and be honest about what it does.</p>
        <div class="hero__actions">
          <a class="btn" href="/ventures">What I am building</a>
          <a class="btn btn--ghost" href="/about">About me</a>
        </div>
      </div>
${figure(photo("affriee-darele-yvana-studio-portrait.jpg"), { caption: false, eager: true, sizes: "(min-width: 60rem) 32vw, 100vw" }).replace(/^/gm, "  ").replace('class="figure"', 'class="figure hero__portrait"')}
    </div>
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside">
        <p class="label label--accent">01 — Ventures</p>
      </div>
      <div>
        <p class="lede">Six projects at different stages. Each page says plainly what exists today and what does not — launched, in development, or still a concept.</p>
${ventureIndex()}
        <p style="margin-top:2rem"><a class="arrow" href="/ventures">All six in detail</a></p>
      </div>
    </div>
  </div>
</section>

<section class="section--dark">
  <div class="wrap">
${bandPhoto("affriee-darele-yvana-working-laptop.jpg", `      <p class="label">02 — How I got here</p>
      <h2>It started with <em>sweets</em>.</h2>
      <p class="lede">I sold them at school. Then I tried other small businesses. Along the way I taught myself entrepreneurship, business, financial literacy and technology, and read everything I could find about how founders actually built their companies.</p>
      <p><a class="arrow" href="/about">Read the longer version</a></p>`)}
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside">
        <p class="label label--accent">03 — Background</p>
      </div>
      <div>
        <h2>Four different things, kept apart.</h2>
        <p class="lede">What I study, what I have built, what I taught myself and what I am merely curious about are not the same claim. This site keeps them separate.</p>
${factsGrid()}
        <p style="margin-top:2rem"><a class="arrow" href="/about">The longer version</a></p>
      </div>
    </div>
  </div>
</section>

<section class="section--dark">
  <div class="wrap">
    <div class="split">
      <div class="split__aside">
        <p class="label">04 — Portraits</p>
      </div>
      <div>
        <h2>Photographs.</h2>
        <p class="lede">A small set, all of them of me. There is no stock photography anywhere on this site.</p>
${gallery([photo("affriee-darele-yvana-long-coat-city.jpg"), photo("affriee-darele-yvana-headshot.jpg"), photo("affriee-darele-yvana-evening-portrait.jpg")])}
        <p style="margin-top:2rem"><a class="arrow" href="/gallery">The full gallery</a></p>
      </div>
    </div>
  </div>
</section>`,
});

/* --- about --------------------------------------------------------------- */

pages.push({
  file: "about.html",
  path: "/about",
  title: "About Affriee Darele Yvana — Founder and technology builder",
  description:
    "She started by selling sweets, taught herself business and technology, and now builds " +
    "software ventures while studying civil engineering in Côte d'Ivoire.",
  extraJsonLd: personSchema,
  body: `<section>
  <div class="wrap">
    <p class="label label--accent">About</p>
    <h1>It started with <em>sweets</em>.</h1>
    <p class="lede">Not as a metaphor. I sold sweets, and I kept the money, and I worked out that this was something a person could do on purpose.</p>
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label">The story</p></div>
      <div class="prose">
        <p>My name is Affriee Darele Yvana. I am Ivorian, I study civil engineering, and I build technology products.</p>
        <p>I began experimenting with entrepreneurship when I was young, and the first experiment was selling sweets. It was small and it worked, and what it taught me was not about sweets. It was that you can decide to make something happen, and then find out whether you were right.</p>
        <p>After that I tried other small business activities. Some went better than others. None of them made me rich, and I am not going to pretend otherwise — what they did was give me a feel for the difference between an idea that sounds good when you describe it and one that survives contact with a person who has to decide whether to pay for it.</p>

        <h2>What I taught myself</h2>
        <p>Nobody taught me business. I studied it on my own: entrepreneurship, how companies are actually built, business fundamentals, financial literacy, technology. I read and watched everything I could find about the journeys of founders who built something that lasted — not the highlight reel, but what they did in the years before anyone was paying attention.</p>
        <p>That is still how I work. When I need to understand something, I go and learn it, and then I build with it rather than talk about it.</p>

        <h2>Engineering, and why I am still studying</h2>
        <p>I am currently studying civil engineering, with a focus on building construction, while developing my technology ventures.</p>
        <p>Engineering gave me something useful, and it is not what people assume. It is not the mathematics. It is the habit of asking what happens when this fails — of designing for the load case you hope never arrives. A building is not designed for a good day. Software, very often, is.</p>
        <p>I do not want to be described only as an engineering student, because engineering is the training rather than the ambition. What I actually want to do is build companies: find a problem that is real, work out whether anyone will pay to have it solved, and build the thing properly.</p>
      </div>
    </div>
  </div>
</section>

<section class="section--dark">
  <div class="wrap">
${bandPhoto("affriee-darele-yvana-brown-suit-seated.jpg", `      <p class="label">How I work</p>
      <h2>Build it, then try to <em>break it</em>.</h2>
      <p>A test that cannot fail is not evidence. If I write a check, I will usually undo the fix afterwards to confirm the check actually catches it — more than once that has shown me the test was passing for the wrong reason.</p>
      <p>I try to be precise about what I do not know. There is a difference between <em>this has not been measured</em> and <em>this measured zero</em>, and collapsing the two is how products end up making claims they cannot support. It is why every venture page on this site has a section saying what is not true yet.</p>`)}
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label label--accent">Background</p></div>
      <div>
        <h2>Studying, building, taught myself, curious.</h2>
        <p class="lede">These are four different claims and I try not to blur them.</p>
${factsGrid()}
      </div>
    </div>
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label">What I am working towards</p></div>
      <div class="prose">
        <p>Building products that reach people beyond where I happen to live. I am interested in how companies get built, how distribution actually works, and why some good ideas never travel while some mediocre ones do.</p>
        <p>I am early. I would rather say that plainly than dress it up.</p>
        <p><a class="arrow" href="/ventures">See what I am building</a></p>
      </div>
    </div>
  </div>
</section>`,
});

/* --- ventures index ------------------------------------------------------ */

pages.push({
  file: "ventures.html",
  path: "/ventures",
  title: "Ventures — Affriee Darele Yvana",
  description:
    "Six ventures: Harmony Verify, Adam, Space Social, Brandora Union, TeachMe AI and " +
    "TikTrend — each described at its real stage, built or not yet built.",
  body: `<section>
  <div class="wrap">
    <p class="label label--accent">Ventures</p>
    <h1>Six projects, <em>different stages</em>.</h1>
    <p class="lede">Two have working software. Four are concepts with the problem written down and nothing built. Each page says which, and what that actually means.</p>
  </div>
</section>

<section>
  <div class="wrap">
${ventureIndex()}
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label">A note on stages</p></div>
      <div class="prose">
        <p>It is easy to describe an idea in a way that makes it sound like a company. I would rather you could tell the difference from reading the page.</p>
        <p><strong>In development</strong> means working software exists, runs, and is being built on. <strong>Early concept</strong> and <strong>concept</strong> mean I have written down the problem and, in some cases, how I would approach it — and that no software exists yet.</p>
        <p>You will not find the word <em>launched</em> on this page, because none of these is launched. When one is generally available and people outside my own circle are using it, that page will say so, and it will say when.</p>
        <p>Every venture page ends with a section on what is not true yet, because that is usually the part a reader most needs and least often gets.</p>
      </div>
    </div>
  </div>
</section>`,
});

/* --- venture pages ------------------------------------------------------- */

for (const v of ventures) {
  const siteLink = v.site
    ? `<p><a class="arrow" href="${esc(v.site)}" rel="noopener">Visit ${esc(v.name)}</a></p>`
    : `<p><span class="todo">Editable placeholder</span> <span style="font-size:.875rem;color:var(--ink-3)">No public site yet.</span></p>`;

  pages.push({
    file: `ventures/${v.slug}.html`,
    path: `/ventures/${v.slug}`,
    title: `${v.name} — ${v.kind} by Affriee Darele Yvana`,
    // Trimmed on a word boundary and kept under the ~160 chars Google shows.
    description: v.summary.length <= 158
      ? v.summary
      : v.summary.slice(0, 158).replace(/\s+\S*$/, "") + "\u2026",
    type: "article",
    body: `<section>
  <div class="wrap">
    <p class="label label--accent">${esc(v.n)} — ${esc(v.kind)}</p>
    <h1>${esc(v.name)}</h1>
    <p class="lede">${esc(v.summary)}</p>
    <p style="margin-top:1.5rem">${stagePill(v)}</p>
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label">The problem</p></div>
      <div class="prose">
        ${paras(v.problem)}
      </div>
    </div>
  </div>
</section>

<section class="section--dark">
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label">The vision</p></div>
      <div class="prose">
        ${paras(v.vision)}
      </div>
    </div>
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label label--accent">Being built</p></div>
      <div class="prose">
        ${list(v.building)}
        ${siteLink}
      </div>
    </div>
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label">What is not true yet</p></div>
      <div class="prose">
        <blockquote>${esc(v.honesty)}</blockquote>
      </div>
    </div>
  </div>
</section>

<section>
  <div class="wrap">
    <hr class="rule">
    <p style="margin-top:2rem"><a class="arrow" href="/ventures">All ventures</a></p>
  </div>
</section>`,
  });
}

/* --- creator ------------------------------------------------------------- */

const channelItems = creator.channels
  .map((c) =>
    c.url
      ? `      <li><a class="social" href="${esc(c.url)}" rel="noopener">${esc(c.name)}${c.handle ? ` <span class="social__tag">${esc(c.handle)}</span>` : ""}</a></li>`
      : `      <li><span class="social" aria-disabled="true">${esc(c.name)} <span class="todo">Add link</span></span></li>`
  )
  .join("\n");

const featuredItems = creator.featured
  .map((f, i) =>
    f.youtubeId
      ? `    <figure class="video">
      <div class="video__frame">
        <iframe src="https://www.youtube-nocookie.com/embed/${esc(f.youtubeId)}" title="${esc(f.title || "Featured video")}" loading="lazy" allow="accelerometer; clipboard-write; encrypted-media; picture-in-picture" allowfullscreen></iframe>
      </div>
      <figcaption>${esc(f.title || "Featured video")}</figcaption>
    </figure>`
      : `    <figure class="video">
      <div class="video__frame">
        <div class="video__empty">
          <strong>Slot ${i + 1}</strong>
          <span>Add a YouTube id in content.mjs</span>
        </div>
      </div>
      <figcaption>${esc(f.note)} — <span class="todo">not set</span></figcaption>
    </figure>`
  )
  .join("\n");

const topicItems = creator.topics
  .map(
    (t, i) => `    <div class="index__row">
      <span class="index__n">${String(i + 1).padStart(2, "0")}</span>
      <span class="index__name">${esc(t.name)}</span>
      <p class="index__read">${esc(t.note)}</p>
      <span class="index__go"></span>
    </div>`
  )
  .join("\n");

pages.push({
  file: "creator.html",
  path: "/creator",
  title: `${creator.name} — the creator work of Affriee Darele Yvana`,
  description:
    "I publish as YVQUEEN: building in public, AI explained properly, entrepreneurship and learning in the open. Videos, channels and the topics I keep returning to.",
  body: `<section class="hero">
  <div class="wrap">
    <p class="label label--accent">Creator</p>
    <h1 class="display">${esc(creator.name)}</h1>
    <div class="hero__body">
      <div>
        <p class="lede">${esc(creator.intro)}</p>
      </div>
      <div>
        <p class="pull">If you cannot reach people, the product <em>does not matter</em>.</p>
      </div>
    </div>
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label">Featured</p></div>
      <div>
  <div class="videos">
${featuredItems}
  </div>
      </div>
    </div>
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label label--accent">Topics</p></div>
      <div>
        <h2>What I keep coming back to.</h2>
        <div class="index">
${topicItems}
        </div>
      </div>
    </div>
  </div>
</section>

<section class="section--dark">
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label">Why</p></div>
      <div class="prose">
        ${list(creator.why)}
      </div>
    </div>
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label label--accent">Where</p></div>
      <div>
        <h2>Channels.</h2>
        <p class="lede">These go live as I set them up. A link marked <span class="todo">Add link</span> is not published yet — it is not a broken link, and it will not pretend to be a working one.</p>
        <ul class="socials">
${channelItems}
        </ul>
      </div>
    </div>
  </div>
</section>`,
});

/* --- gallery ------------------------------------------------------------- */

pages.push({
  file: "gallery.html",
  path: "/gallery",
  title: "Photo gallery — Affriee Darele Yvana",
  description:
    "Photographs of Affriee Darele Yvana, Ivorian founder and technology builder — " +
    "portraits and working photographs, supplied by her, free to use with a credit.",
  // Every entry here points at a file that is actually in the repository, and
  // the dimensions are the real ones — schema that describes images the page
  // does not have is worse than no schema at all.
  extraJsonLd: {
    "@context": "https://schema.org",
    "@type": "ImageGallery",
    name: "Photographs of Affriee Darele Yvana",
    url: `${site.url}/gallery`,
    about: { "@type": "Person", name: "Affriee Darele Yvana", url: site.url },
    associatedMedia: photos.map((ph) => ({
      "@type": "ImageObject",
      contentUrl: `${site.url}/assets/img/photos/${ph.file}`,
      caption: ph.alt,
      width: ph.width,
      height: ph.height,
      creditText: "Affriee Darele Yvana",
    })),
  },
  body: `<section>
  <div class="wrap">
    <p class="label label--accent">Gallery</p>
    <h1>Photographs.</h1>
    <p class="lede">Every photograph on this page is of me and was supplied by me. There is no stock photography on this site, and there will not be: a personal site illustrated with a stranger is worse than one with no pictures at all.</p>
  </div>
</section>

<section>
  <div class="wrap">
${gallery(photos)}
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label">Using these</p></div>
      <div class="prose">
        <p>If you are writing about one of my ventures and need a photograph, you may use any of these with a credit. If you need something different — a specific crop, a higher resolution, or a photograph for a particular format — <a href="/contact">write to me</a> and I will send it.</p>
      </div>
    </div>
  </div>
</section>`,
});

/* --- journal ------------------------------------------------------------- */

const live = journal.entries.filter((e) => !e.draft);
const entryList = live.length
  ? `  <div class="entries">
${live
  .map(
    (e) => `    <a class="entry" href="/journal/${esc(e.slug)}">
      <span class="entry__date">${esc(e.date)}</span>
      <span>
        <span class="entry__title">${esc(e.title)}</span>
        <p class="entry__sum">${esc(e.summary)}</p>
      </span>
    </a>`
  )
  .join("\n")}
  </div>`
  : `  <div class="empty">
    <p class="label label--accent" style="margin-bottom:.75rem">Nothing published yet</p>
    <p style="max-width:46ch;margin-inline:auto;color:var(--ink-2)">The first entry is not written. When there is something worth saying, it goes here — and the list builds itself from <code style="font-family:var(--mono);font-size:.875em">content.mjs</code>.</p>
  </div>`;

pages.push({
  file: "journal.html",
  path: "/journal",
  title: "Journal — Affriee Darele Yvana",
  description:
    "Notes on building Harmony Verify and Adam, on engineering, on what I am reading and what I got wrong. Written when there is something worth saying.",
  body: `<section>
  <div class="wrap">
    <p class="label label--accent">Journal</p>
    <h1>Notes, in the <em>open</em>.</h1>
    <p class="lede">${esc(journal.intro)}</p>
  </div>
</section>

<section>
  <div class="wrap">
${entryList}
  </div>
</section>`,
});

for (const e of live) {
  pages.push({
    file: `journal/${e.slug}.html`,
    path: `/journal/${e.slug}`,
    title: `${e.title} — Affriee Darele Yvana`,
    description: e.summary,
    type: "article",
    extraJsonLd: {
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      headline: e.title,
      datePublished: e.iso || undefined,
      description: e.summary,
      author: { "@type": "Person", name: "Affriee Darele Yvana", url: site.url },
      mainEntityOfPage: `${site.url}/journal/${e.slug}`,
    },
    body: `<section>
  <div class="wrap wrap--narrow">
    <p class="label label--accent">${esc(e.date)}</p>
    <h1>${esc(e.title)}</h1>
    <p class="lede">${esc(e.summary)}</p>
  </div>
</section>
<section>
  <div class="wrap wrap--narrow">
    <div class="prose">
      ${paras(e.body)}
    </div>
    <hr class="rule" style="margin-top:3rem">
    <p style="margin-top:2rem"><a class="arrow" href="/journal">All entries</a></p>
  </div>
</section>`,
  });
}

/* --- contact ------------------------------------------------------------- */

pages.push({
  file: "contact.html",
  path: "/contact",
  title: "Contact Affriee Darele Yvana",
  description:
    "Get in touch about entrepreneurship, partnerships, product discussions, speaking or collaboration. Written to directly, not through a form that goes nowhere.",
  extraJsonLd: {
    "@context": "https://schema.org",
    "@type": "ContactPage",
    mainEntity: { "@type": "Person", name: "Affriee Darele Yvana", email: `mailto:${site.email}` },
  },
  body: `<section>
  <div class="wrap">
    <p class="label label--accent">Contact</p>
    <h1>Write to me <em>directly</em>.</h1>
    <p class="lede">I read everything. I answer what I can, and I would rather have a specific message than a polite one.</p>
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label">Email</p></div>
      <div>
        <p style="font-family:var(--serif);font-size:clamp(1.5rem,3.5vw,2.25rem);line-height:1.2;margin-bottom:1rem">
          <a href="mailto:${esc(site.email)}">${esc(site.email)}</a>
        </p>
        <p class="lede">Good reasons to write: you are building something in one of these areas, you work in healthcare and have an opinion about clinical AI, you verify content professionally, you want to talk about a partnership, you need a photograph for an article, or you have a question I have not thought about.</p>

        <div class="facts" style="margin-top:2.5rem">
          <div class="fact">
            <h3>Entrepreneurship &amp; partnerships</h3>
            <p>Working on something related, or seeing an overlap with any of the six ventures.</p>
          </div>
          <div class="fact">
            <h3>Product discussions</h3>
            <p>Especially if you work in healthcare, clinical AI, journalism, verification or digital forensics.</p>
          </div>
          <div class="fact">
            <h3>Speaking &amp; collaboration</h3>
            <p>Talks, interviews, content, or building something together.</p>
          </div>
          <div class="fact">
            <h3>Anything else</h3>
            <p>Questions, corrections and disagreement are all welcome.</p>
          </div>
        </div>
      </div>
    </div>
  </div>
</section>

<section>
  <div class="wrap">
    <div class="split">
      <div class="split__aside"><p class="label label--accent">Or use the form</p></div>
      <div>
        <!-- This form does not post anywhere yet, and says so rather than
             pretending to send. It needs a form endpoint (Formspree, Basin,
             or an API route) set in assets/js/site.js before it can work. -->
        <form class="form" id="contact-form" novalidate>
          <div class="field--row">
            <div class="field">
              <label for="cf-name">Your name</label>
              <input id="cf-name" name="name" type="text" autocomplete="name" required>
            </div>
            <div class="field">
              <label for="cf-email">Email</label>
              <input id="cf-email" name="email" type="email" autocomplete="email" required>
            </div>
          </div>
          <div class="field">
            <label for="cf-subject">What is this about?</label>
            <select id="cf-subject" name="subject">
              <option>Entrepreneurship or partnership</option>
              <option>Product discussion</option>
              <option>Speaking or collaboration</option>
              <option>Something else</option>
            </select>
          </div>
          <div class="field">
            <label for="cf-message">Message</label>
            <textarea id="cf-message" name="message" required></textarea>
            <span class="hint">Be specific — it makes a reply much more likely.</span>
          </div>
          <div>
            <button class="btn btn--accent" type="submit">Send message</button>
          </div>
          <p class="form__status" id="cf-status" role="status" data-tone="">
            <span class="todo">Not connected</span> This form has no endpoint yet, so it will not send. Email works today.
          </p>
          <p class="form__note">Until an endpoint is configured, the button opens your email client with the message pre-filled rather than silently failing.</p>
        </form>
      </div>
    </div>
  </div>
</section>`,
});

/* --- 404 ----------------------------------------------------------------- */

pages.push({
  file: "404.html",
  path: "/404",
  title: "Not found — Affriee Darele Yvana",
  description: "That page does not exist.",
  body: `<section class="hero">
  <div class="wrap">
    <p class="label label--accent">404</p>
    <h1 class="display">Not <em>here</em>.</h1>
    <p class="lede">That page does not exist, or it moved. The rest of the site is intact.</p>
    <div class="hero__actions">
      <a class="btn" href="/">Home</a>
      <a class="btn btn--ghost" href="/ventures">Ventures</a>
    </div>
  </div>
</section>`,
});

/* ------------------------------------------------------------- emit ----- */

let written = 0;
for (const pg of pages) {
  const target = out(pg.file);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, page(pg), "utf8");
  written++;
}

/* sitemap + robots, built from the same page list so they cannot disagree */
const urls = pages
  .filter((pg) => pg.path !== "/404")
  .map(
    (pg) => `  <url>
    <loc>${site.url}${pg.path === "/" ? "/" : pg.path}</loc>
    <changefreq>${pg.path === "/" || pg.path === "/journal" ? "weekly" : "monthly"}</changefreq>
    <priority>${pg.path === "/" ? "1.0" : pg.path.includes("/ventures/") ? "0.8" : "0.7"}</priority>
  </url>`
  )
  .join("\n");

await writeFile(
  out("sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`,
  "utf8"
);

await writeFile(
  out("robots.txt"),
  `User-agent: *
Allow: /

Sitemap: ${site.url}/sitemap.xml
`,
  "utf8"
);

console.log(`yvana: ${written} pages, sitemap (${pages.length - 1} urls), robots.txt — ${site.url}`);
