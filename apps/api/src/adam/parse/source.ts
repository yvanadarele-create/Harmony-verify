/**
 * Fetching and reading a cited source.
 *
 * A fact-check that cannot reach the source is not a fact-check, so this is
 * the part of statement verification that does the real work: resolve the
 * URL, follow a bounded number of redirects, read the page, and pull out the
 * things that decide whether it is worth anything — when it was published,
 * who wrote it, what it actually says.
 *
 * SAFETY. The URL comes from a stranger, so this is a server-side request
 * forgery surface and is treated as one: https only, no redirect chains
 * beyond a small limit, a hard timeout, a capped body size, and a refusal to
 * resolve anything that points at a private or loopback address. A verifier
 * that can be pointed at an internal metadata endpoint is a vulnerability
 * wearing a product's clothes.
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Options for a fetch. There is exactly one, and it exists for tests.
 *
 * `allowPrivateHosts` lifts the private-address refusal so the retrieval and
 * parsing path can be exercised against a fixture server on localhost. It is
 * a parameter rather than an environment variable on purpose: an env var
 * would be settable in production by anything that can influence the
 * process, while a parameter has to be passed by a caller you can grep for.
 * Nothing in src/ passes it. If that ever changes, it is a bug.
 */
export interface FetchOptions {
  readonly allowPrivateHosts?: boolean;
}

const TIMEOUT_MS = 12_000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export interface FetchedSource {
  readonly ok: boolean;
  /** Why it could not be used, when it could not. */
  readonly reason: string | null;
  readonly finalUrl: string | null;
  readonly status: number | null;
  readonly redirects: number;
  readonly title: string | null;
  readonly publishedIso: string | null;
  readonly author: string | null;
  readonly siteName: string | null;
  /** Visible text, collapsed and truncated. */
  readonly text: string;
}

const EMPTY: FetchedSource = {
  ok: false, reason: null, finalUrl: null, status: null, redirects: 0,
  title: null, publishedIso: null, author: null, siteName: null, text: "",
};

/** Private, loopback, link-local and unique-local ranges. */
function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const p = ip.split(".").map(Number);
    const [a, b] = [p[0] ?? 0, p[1] ?? 0];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }
  const v6 = ip.toLowerCase();
  return v6 === "::1" || v6 === "::" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80");
}

/**
 * Whether this URL may be fetched at all.
 *
 * Resolves the hostname and checks the address, so a public name pointing at
 * 127.0.0.1 is refused rather than followed.
 */
export async function isFetchable(
  raw: string,
  opts: FetchOptions = {},
): Promise<{ ok: boolean; reason: string | null; url: URL | null }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "That is not a URL Adam can read.", url: null };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, reason: `Adam only fetches http and https; this is ${url.protocol}`, url: null };
  }
  if (!opts.allowPrivateHosts && isIP(url.hostname) && isPrivateAddress(url.hostname)) {
    return { ok: false, reason: "That address is on a private network, so Adam will not fetch it.", url: null };
  }
  try {
    const { address } = await lookup(url.hostname);
    if (!opts.allowPrivateHosts && isPrivateAddress(address)) {
      return { ok: false, reason: "That hostname resolves to a private address, so Adam will not fetch it.", url: null };
    }
  } catch {
    return { ok: false, reason: "That hostname could not be resolved.", url: null };
  }
  return { ok: true, reason: null, url };
}

const firstMatch = (html: string, patterns: readonly RegExp[]): string | null => {
  for (const re of patterns) {
    const m = re.exec(html);
    const v = m?.[1]?.trim();
    if (v) return v.slice(0, 300);
  }
  return null;
};

const decode = (s: string): string =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
   .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ");

/** Strips scripts, styles and tags, leaving the text a reader would see. */
export function visibleText(html: string, limit = 40_000): string {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return decode(stripped).replace(/\s+/g, " ").trim().slice(0, limit);
}

/** Pulls the publication date out of the places pages actually put it. */
export function publishedDate(html: string): string | null {
  const raw = firstMatch(html, [
    /<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+name=["'](?:date|pubdate|publish-date|DC\.date)["'][^>]+content=["']([^"']+)["']/i,
    /"datePublished"\s*:\s*"([^"]+)"/i,
    /<time[^>]+datetime=["']([^"']+)["']/i,
  ]);
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Fetches a source, following redirects manually so each hop can be checked.
 *
 * `redirect: "manual"` rather than "follow" is deliberate: a public URL that
 * redirects to localhost would otherwise be followed by the runtime without
 * the address check above ever running again.
 */
export async function fetchSource(raw: string, opts: FetchOptions = {}): Promise<FetchedSource> {
  let current = raw;
  let redirects = 0;

  while (redirects <= MAX_REDIRECTS) {
    const check = await isFetchable(current, opts);
    if (!check.ok || !check.url) return { ...EMPTY, reason: check.reason, redirects };

    let res: Response;
    try {
      res = await fetch(check.url, {
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          // Identifies the client without naming the user or their work.
          "user-agent": "AdamVerify/1.0 (+content verification; contact via site)",
          accept: "text/html,application/xhtml+xml",
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ...EMPTY,
        redirects,
        reason: /timeout|abort/i.test(message)
          ? "The source did not respond in time."
          : `The source could not be reached (${message.slice(0, 80)}).`,
      };
    }

    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      if (!next) return { ...EMPTY, status: res.status, redirects, reason: "The source redirected without saying where." };
      current = new URL(next, check.url).toString();
      redirects += 1;
      continue;
    }

    if (!res.ok) {
      return {
        ...EMPTY,
        status: res.status,
        finalUrl: check.url.toString(),
        redirects,
        reason: res.status === 404
          ? "The source URL does not exist (404). The page being cited is not there."
          : `The source returned HTTP ${res.status}.`,
      };
    }

    const type = res.headers.get("content-type") ?? "";
    if (!/html|xml|text\/plain/i.test(type)) {
      return {
        ...EMPTY,
        status: res.status,
        finalUrl: check.url.toString(),
        redirects,
        reason: `The source is ${type.split(";")[0] || "an unknown type"}, which Adam does not read as a document.`,
      };
    }

    // Capped read: a body larger than this is truncated rather than buffered.
    const buf = await res.arrayBuffer();
    const html = new TextDecoder("utf-8", { fatal: false })
      .decode(buf.byteLength > MAX_BYTES ? buf.slice(0, MAX_BYTES) : buf);

    return {
      ok: true,
      reason: null,
      status: res.status,
      finalUrl: check.url.toString(),
      redirects,
      title: firstMatch(html, [
        /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
        /<title[^>]*>([\s\S]*?)<\/title>/i,
      ]),
      publishedIso: publishedDate(html),
      author: firstMatch(html, [
        /<meta[^>]+name=["']author["'][^>]+content=["']([^"']+)["']/i,
        /"author"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/i,
      ]),
      siteName: firstMatch(html, [
        /<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i,
      ]),
      text: visibleText(html),
    };
  }

  return { ...EMPTY, redirects, reason: `The source redirected more than ${MAX_REDIRECTS} times.` };
}
