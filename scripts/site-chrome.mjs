#!/usr/bin/env node
/**
 * Writes the header and footer into every English page from one definition.
 *
 * There is no template engine here: each page in apps/web is a complete
 * document, and the header and footer were copied into all of them by hand.
 * That is fine until the navigation changes, at which point it is nineteen
 * edits that have to agree with each other, and the one that silently did not
 * is the one nobody notices for a month.
 *
 * So the chrome lives here and is stamped in. Run it after adding a page or
 * changing the navigation:
 *
 *   node scripts/site-chrome.mjs           # write
 *   node scripts/site-chrome.mjs --check   # fail if any page is out of date
 *
 * A page opts in by carrying either the existing <header class="nav"> block or
 * a <div data-nav-here></div> placeholder, and likewise <footer class="footer">
 * or <div data-footer-here></div>. The localized sites are generated from these
 * pages afterwards, so they are never written to directly.
 */
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, "../apps/web");

/* --- The navigation ------------------------------------------------------
 *
 * Six top-level items. The information architecture asks for twelve, which is
 * more than the desktop bar holds without shrinking the type to the point
 * where the company looks smaller rather than bigger — so two of them are
 * groups. Everything in the requested structure is still reachable in one
 * click or one hover, and nothing was dropped.
 *
 * The group label is a real link rather than a button: the submenu opens on
 * :focus-within, and a submenu hidden with `visibility: hidden` cannot receive
 * focus, so something focusable has to sit above it or a keyboard user can
 * never open the group at all. main.js upgrades these into proper disclosures
 * with aria-expanded; without JavaScript they still open on hover and focus
 * and every destination is reachable.
 */
const NAV_GROUPS = {
  products: [
    ["platform.html", "Harmony Verify", "Clinical AI evaluation"],
    ["adam.html", "Adam", "Digital content verification", "assets/img/adam-mark.webp"],
  ],
  company: [
    ["company.html", "About", null],
    ["founder.html", "Founder", null],
    ["partners.html", "Partners", null],
    ["investors.html", "Investors", null],
    ["trust.html", "Trust", null],
    ["faq.html", "FAQ", null],
    ["support.html", "Support", null],
    ["contact.html", "Contact", null],
  ],
};

const sub = (items) =>
  `\n<ul class="nav-sub">\n` +
  items
    .map(([href, label, note, icon]) => {
      // The mark is decoration beside its own name, so it carries no alt text.
      const mark = icon ? `<img class="nav-sub-mark" src="${icon}" width="20" height="20" alt="">` : "";
      const text = note ? `<span class="nav-sub-note">${note}</span>` : "";
      return `<li><a href="${href}">${mark}<span>${label}${text}</span></a></li>`;
    })
    .join("\n") +
  `\n</ul>`;

const HEADER = `<header class="nav">
<a class="brand" href="index.html">
<img src="assets/img/mark.svg" alt="Harmony Verify" width="30" height="30">
<span class="brand-name">Harmony <b>Verify</b>
<span class="brand-sub">Clinical AI Assurance</span>
</span>
</a>
<button class="nav-toggle" type="button" aria-expanded="false" aria-controls="nav-links" aria-label="Menu">
<span></span><span></span><span></span>
</button>
<ul class="nav-links" id="nav-links">
<li><a href="workspace.html">Workspace</a></li>
<li class="nav-group"><a href="platform.html" class="nav-group-label">Products</a>${sub(NAV_GROUPS.products)}</li>
<li><a href="agents.html">AI Agents</a></li>
<li><a href="solutions.html">Solutions</a></li>
<li><a href="pricing.html">Pricing</a></li>
<li><a href="experts.html">Experts</a></li>
<li class="nav-group"><a href="company.html" class="nav-group-label">Company</a>${sub(NAV_GROUPS.company)}</li>
<li><a class="btn btn--ghost btn--sm" href="request-verification.html">Request verification</a></li>
<li><a class="btn btn--gold btn--sm" href="contact.html" data-book-demo>Book a demo</a></li>
</ul>
</header>`;

const FOOTER = `<footer class="footer">
  <div class="wrap">
    <div class="footer-grid">
      <div class="footer-brand">
        <a class="brand" href="index.html">
          <img src="assets/img/mark.svg" alt="Harmony Verify" width="30" height="30">
          <span class="brand-name">Harmony <b>Verify</b>
            <span class="brand-sub">Clinical AI Assurance</span>
          </span>
        </a>
        <p>Clinical verification infrastructure for healthcare AI.</p>
      </div>
      <div>
        <h3>Harmony Verify</h3>
        <ul>
          <li><a href="workspace.html">Workspace</a></li>
          <li><a href="platform.html">Platform</a></li>
          <li><a href="agents.html">AI agents</a></li>
          <li><a href="agents.html#orchestration">How orchestration works</a></li>
          <li><a href="platform.html#rubric">Review rubric</a></li>
          <li><a href="solutions.html">Solutions</a></li>
          <li><a href="pricing.html">Pricing</a></li>
          <li><a href="request-verification.html">Request verification</a></li>
        </ul>
      </div>
      <div>
        <h3>Adam</h3>
        <ul>
          <li><a href="adam.html">Overview</a></li>
          <li><a href="adam.html#how">How it works</a></li>
          <li><a href="adam.html#results">Results and limits</a></li>
          <li><a href="adam.html#content">What it examines</a></li>
        </ul>
      </div>
      <div>
        <h3>Company</h3>
        <ul>
          <li><a href="company.html">About</a></li>
          <li><a href="founder.html">Founder</a></li>
          <li><a href="experts.html">Expert network</a></li>
          <li><a href="partners.html">Partners</a></li>
          <li><a href="investors.html">Investors</a></li>
          <li><a href="contact.html">Contact</a></li>
          <li><a href="contact.html" data-book-demo>Book a demo</a></li>
        </ul>
      </div>
      <div>
        <h3>Trust</h3>
        <ul>
          <li><a href="trust.html">Security &amp; privacy</a></li>
          <li><a href="faq.html">FAQ</a></li>
          <li><a href="support.html">Support</a></li>
          <li><a href="privacy.html">Privacy notice</a></li>
          <li><a href="terms.html">Terms</a></li>
        </ul>
      </div>
    </div>
    <div class="footer-base">
      <span>&copy; <span data-year>2026</span> Harmony Verify. All rights reserved.</span>
      <span>Harmony Verify does not practise medicine and does not provide medical advice.</span>
      <button class="footer-link" type="button" data-consent-open>Cookie preferences</button>
    </div>
  </div>
</footer>`;

const HEADER_RE = /<header class="nav">[\s\S]*?<\/header>|<div data-nav-here><\/div>/;
const FOOTER_RE = /<footer class="footer">[\s\S]*?<\/footer>|<div data-footer-here><\/div>/;

const check = process.argv.includes("--check");
const pages = readdirSync(webRoot).filter((f) => f.endsWith(".html")).sort();
const changed = [];
const skipped = [];

for (const page of pages) {
  const path = join(webRoot, page);
  const before = readFileSync(path, "utf8");

  if (!HEADER_RE.test(before) || !FOOTER_RE.test(before)) {
    // 404.html and the legal pages may carry a reduced chrome on purpose.
    skipped.push(page);
    continue;
  }

  const after = before.replace(HEADER_RE, HEADER).replace(FOOTER_RE, FOOTER);
  if (after === before) continue;
  changed.push(page);
  if (!check) writeFileSync(path, after, "utf8");
}

if (check && changed.length > 0) {
  console.error(`site chrome: out of date in ${changed.join(", ")} — run node scripts/site-chrome.mjs`);
  process.exit(1);
}

console.log(
  `site chrome: ${pages.length - skipped.length} page(s) carry the shared chrome` +
    (changed.length ? `, ${check ? "would update" : "updated"} ${changed.length}` : ", all current") +
    (skipped.length ? ` — no chrome in ${skipped.join(", ")}` : ""),
);
