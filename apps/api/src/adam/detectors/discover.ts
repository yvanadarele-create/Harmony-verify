/**
 * Finding sources for a claim, when the customer has not supplied one.
 *
 * The reason this exists: asking someone to paste a source URL asks them to
 * do the work they came here to have done. Someone wondering whether a claim
 * is true does not already know where it came from — if they did, they would
 * not be asking. Statement checking that only assesses a URL you already
 * found answers a question almost nobody has.
 *
 * WHAT THIS IS NOT. This is SOURCE DISCOVERY, and it is kept rigorously
 * separate from verification. Finding a page that discusses a claim says
 * something about the claim's visibility, not its truth. The distinction is
 * load-bearing enough that nothing in this file returns a verdict, a score or
 * a direction — it returns documents and what is known about them, and the
 * caller decides what, if anything, that supports.
 *
 * In particular: WIKIPEDIA CONTAINING A CLAIM IS NOT VERIFICATION OF IT. It
 * is a tertiary source anyone may edit. What it is genuinely good for is
 * being a well-indexed starting point with citations in it, and that is the
 * job it is given here — to locate the territory, never to settle the
 * question. The signals this produces are informational for that reason.
 *
 * Shapes here were read off the live API rather than recalled: the search
 * endpoint returns {pages:[{id, key, title, excerpt, description}]} and the
 * summary endpoint returns {title, description, timestamp, extract,
 * content_urls.desktop.page}. `timestamp` is the LAST REVISION time, not a
 * publication date, which is why it is reported under that name.
 */

import { keyTerms } from "./statement.ts";

const SEARCH_HOST = "https://en.wikipedia.org";

/**
 * Wikimedia asks automated clients to identify themselves and rate-limits
 * generic agents hard. It names the product and gives a URL to reach the
 * operator; it carries no personal contact details, which is deliberate.
 */
const USER_AGENT = "HarmonyVerify-Adam/1.0 (source-retrieval; +https://harmonyverify.org)";

/** One document found while looking for the claim. Never a verdict. */
export interface DiscoveredSource {
  readonly url: string;
  readonly title: string;
  /** One-line gloss from the index, where it offers one. */
  readonly description: string | null;
  /** Opening prose, as plain text. Evidence to read, not a conclusion. */
  readonly extract: string | null;
  /**
   * When the page was last EDITED. Not a publication date and not the date
   * of the fact: a page revised yesterday may have carried the same sentence
   * for a decade, or may have gained it yesterday.
   */
  readonly lastRevisedIso: string | null;
  /** Which index produced it, so a reader can weigh it. */
  readonly index: "wikipedia";
}

export type DiscoveryOutcome =
  | { readonly kind: "found"; readonly sources: readonly DiscoveredSource[]; readonly query: string }
  | { readonly kind: "none"; readonly query: string }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface DiscoveryOptions {
  /** How many documents to return. Kept small: these are read, not counted. */
  readonly limit?: number;
  readonly timeoutMs?: number;
  /** Injected so tests can drive this without a network. */
  readonly fetchImpl?: typeof fetch;
}

/**
 * A query from the claim's distinctive words.
 *
 * The whole sentence is a poor query — search engines match documents, and a
 * full sentence of function words matches everything weakly. `keyTerms`
 * already strips stopwords and punctuation for the existing corroboration
 * check, so the same terms are used here and the two stay consistent.
 */
export function discoveryQuery(statement: string): string {
  const terms = keyTerms(statement).slice(0, 8);
  return terms.length > 0 ? terms.join(" ") : statement.trim().slice(0, 200);
}

async function getJson(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ ok: true; body: unknown } | { ok: false; reason: string; rateLimited?: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { "user-agent": USER_AGENT, accept: "application/json" },
      signal: controller.signal,
      redirect: "follow",
    });
    if (res.status === 429) {
      // Named separately because it is not a failure of the claim or of the
      // index — it is us being throttled, and a reader should not read it as
      // "nothing was found".
      return { ok: false, rateLimited: true, reason: "The source index is rate-limiting requests. Nothing was searched." };
    }
    if (!res.ok) {
      return { ok: false, reason: `The source index answered ${res.status}. Nothing was searched.` };
    }
    return { ok: true, body: (await res.json()) as unknown };
  } catch (err) {
    const aborted = (err as Error)?.name === "AbortError";
    return {
      ok: false,
      reason: aborted
        ? "The source index did not answer in time. Nothing was searched."
        : "The source index could not be reached. Nothing was searched.",
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Strips the <span class="searchmatch"> highlighting the index adds. */
function plainExcerpt(html: unknown): string | null {
  if (typeof html !== "string" || html.trim() === "") return null;
  const text = html
    .replace(/<[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    // &amp; last, so "&amp;lt;" does not become "<".
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return text === "" ? null : text;
}

/**
 * Looks for documents that discuss the claim.
 *
 * Returns what it found and nothing about whether the claim is true. A
 * failure to reach the index is reported as `unavailable` rather than as an
 * empty result, because "we could not look" and "we looked and found
 * nothing" mean opposite things to a reader.
 */
export async function discoverSources(
  statement: string,
  opts: DiscoveryOptions = {},
): Promise<DiscoveryOutcome> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const limit = Math.min(Math.max(opts.limit ?? 3, 1), 10);

  const query = discoveryQuery(statement);
  if (query.trim() === "") {
    return { kind: "unavailable", reason: "The statement had no searchable terms." };
  }

  const searchUrl = `${SEARCH_HOST}/w/rest.php/v1/search/page?q=${encodeURIComponent(query)}&limit=${limit}`;
  let search = await getJson(searchUrl, fetchImpl, timeoutMs);
  if (!search.ok && search.rateLimited) {
    // Exactly one retry, after a short pause. Wikimedia throttles bursts from
    // shared egress addresses and usually clears within a second; more than
    // one retry would turn their rate limit into our outage, and holding a
    // customer's request for several seconds to maybe find a source is a
    // worse trade than saying the index was busy.
    await new Promise((r) => setTimeout(r, 1200));
    search = await getJson(searchUrl, fetchImpl, timeoutMs);
  }
  if (!search.ok) return { kind: "unavailable", reason: search.reason };

  const pages = (search.body as { pages?: unknown })?.pages;
  if (!Array.isArray(pages) || pages.length === 0) return { kind: "none", query };

  const sources: DiscoveredSource[] = [];
  for (const raw of pages.slice(0, limit)) {
    const page = raw as Record<string, unknown>;
    const key = typeof page["key"] === "string" ? page["key"] : null;
    const title = typeof page["title"] === "string" ? page["title"] : null;
    if (!key || !title) continue;

    // The summary call adds the canonical URL, plain prose and the revision
    // date. It is a second request per result, which is why `limit` is small.
    const summary = await getJson(
      `${SEARCH_HOST}/api/rest_v1/page/summary/${encodeURIComponent(key)}`,
      fetchImpl,
      timeoutMs,
    );
    const s = summary.ok ? (summary.body as Record<string, unknown>) : {};
    const urls = s["content_urls"] as { desktop?: { page?: unknown } } | undefined;
    const canonical = typeof urls?.desktop?.page === "string" ? urls.desktop.page : null;

    sources.push({
      // Falls back to the slug when the summary call failed: a URL built from
      // the key is still correct, and losing the result entirely because the
      // second request was throttled would be worse.
      url: canonical ?? `${SEARCH_HOST}/wiki/${encodeURIComponent(key)}`,
      title,
      description:
        typeof s["description"] === "string"
          ? s["description"]
          : typeof page["description"] === "string"
            ? page["description"]
            : null,
      extract:
        typeof s["extract"] === "string" && s["extract"].trim() !== ""
          ? s["extract"].trim()
          : plainExcerpt(page["excerpt"]),
      lastRevisedIso: typeof s["timestamp"] === "string" ? s["timestamp"] : null,
      index: "wikipedia",
    });
  }

  return sources.length > 0 ? { kind: "found", sources, query } : { kind: "none", query };
}
