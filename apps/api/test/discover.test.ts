import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { discoverSources, discoveryQuery } from "../src/adam/detectors/discover.ts";
import { verifyStatement } from "../src/adam/verify.ts";

/**
 * Source discovery, against responses recorded from the live API.
 *
 * The fixtures in test/fixtures/wikipedia were captured by calling the real
 * endpoints, not written from memory, which is the point: the parser has to
 * survive the shape the API actually returns. Two things in that shape would
 * have been got wrong by guessing — the search `excerpt` is HTML carrying
 * `<span class="searchmatch">` highlighting, and the summary `timestamp` is
 * the page's last revision rather than a publication date.
 *
 * The behaviour these tests guard most carefully is the distinction between
 * FINDING a source and VERIFYING a claim. A verification product that lets
 * the first quietly become the second is worse than one that cannot search
 * at all.
 */

const SEARCH = readFileSync(new URL("./fixtures/wikipedia/search-eiffel.json", import.meta.url), "utf8");
const SUMMARY = readFileSync(new URL("./fixtures/wikipedia/summary-eiffel.json", import.meta.url), "utf8");

/** A fetch that answers from the recorded responses. */
function recorded(opts: { search?: string; summary?: string; status?: number } = {}): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const status = opts.status ?? 200;
    const body = url.includes("/search/page") ? (opts.search ?? SEARCH) : (opts.summary ?? SUMMARY);
    return new Response(body, { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}

const CLAIM = "The Eiffel Tower was completed in 1889 in Paris.";

describe("finding sources for a claim", () => {
  test("the query is the claim's distinctive terms, not the whole sentence", () => {
    const q = discoveryQuery(CLAIM);
    assert.ok(q.includes("eiffel"));
    assert.ok(q.includes("1889"));
    // Function words match everything weakly and are worse than useless.
    assert.ok(!q.includes(" was "), `stopwords survived: ${q}`);
    assert.ok(!q.includes(" the "), `stopwords survived: ${q}`);
  });

  test("real recorded responses parse into usable sources", async () => {
    const out = await discoverSources(CLAIM, { limit: 2, fetchImpl: recorded() });
    assert.equal(out.kind, "found");
    if (out.kind !== "found") return;

    const first = out.sources[0]!;
    assert.equal(first.url, "https://en.wikipedia.org/wiki/Eiffel_Tower");
    assert.equal(first.title, "Eiffel Tower");
    assert.equal(first.index, "wikipedia");
    assert.ok(first.extract && first.extract.length > 40, "no readable prose was kept");
    assert.ok(first.lastRevisedIso && /^\d{4}-\d{2}-\d{2}T/.test(first.lastRevisedIso));
  });

  test("the search-match highlighting is stripped from the excerpt", async () => {
    // With no summary available the excerpt is the fallback, and it is HTML.
    const out = await discoverSources(CLAIM, {
      limit: 1,
      fetchImpl: (async (input: string | URL) =>
        String(input).includes("/search/page")
          ? new Response(SEARCH, { status: 200 })
          : new Response("nope", { status: 500 })) as unknown as typeof fetch,
    });
    assert.equal(out.kind, "found");
    if (out.kind !== "found") return;
    const extract = out.sources[0]!.extract ?? "";
    assert.ok(!extract.includes("<span"), "raw HTML reached the reader");
    assert.ok(!extract.includes("searchmatch"), "highlighting markup reached the reader");
    assert.ok(extract.includes("Eiffel"), "the text itself was lost with the markup");
  });

  test("a failed summary still yields a correct URL rather than dropping the source", async () => {
    const out = await discoverSources(CLAIM, {
      limit: 1,
      fetchImpl: (async (input: string | URL) =>
        String(input).includes("/search/page")
          ? new Response(SEARCH, { status: 200 })
          : new Response("boom", { status: 500 })) as unknown as typeof fetch,
    });
    assert.equal(out.kind, "found");
    if (out.kind !== "found") return;
    assert.match(out.sources[0]!.url, /^https:\/\/en\.wikipedia\.org\/wiki\/Eiffel_Tower$/);
  });

  /* --- the failure modes have to stay distinguishable -------------------- */

  test("being rate-limited is reported as not-searched, never as nothing-found", async () => {
    const out = await discoverSources(CLAIM, { limit: 1, fetchImpl: recorded({ status: 429 }) });
    assert.equal(out.kind, "unavailable", "a rate limit was reported as an empty result");
    if (out.kind !== "unavailable") return;
    assert.match(out.reason, /rate-limit/i);
  });

  test("an empty result set is nothing-found, which is not the same thing", async () => {
    const out = await discoverSources(CLAIM, {
      limit: 1,
      fetchImpl: recorded({ search: JSON.stringify({ pages: [] }) }),
    });
    assert.equal(out.kind, "none");
  });

  test("a network failure is reported, not swallowed", async () => {
    const out = await discoverSources(CLAIM, {
      limit: 1,
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    assert.equal(out.kind, "unavailable");
  });

  test("a timeout is reported as a timeout", async () => {
    const out = await discoverSources(CLAIM, {
      limit: 1,
      timeoutMs: 20,
      fetchImpl: (async (_i: unknown, init?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const e = new Error("aborted");
            e.name = "AbortError";
            reject(e);
          });
        })) as unknown as typeof fetch,
    });
    assert.equal(out.kind, "unavailable");
    if (out.kind !== "unavailable") return;
    assert.match(out.reason, /in time/i);
  });
});

describe("discovery is not verification", () => {
  test("a found source never points toward the claim being true", async () => {
    const r = await verifyStatement(CLAIM, null, {
      discoverImpl: ((s: string, o: Record<string, unknown>) =>
        discoverSources(s, { ...o, fetchImpl: recorded() })) as never,
    });

    assert.equal(r.verdict, "unverified", "finding a page produced a verdict about the claim");
    for (const s of r.signals) {
      assert.notEqual(s.direction, "toward", `${s.code} points toward the claim being true`);
      assert.equal(s.strength, "informational", `${s.code} carries weight it has not earned`);
    }
    assert.ok(r.signals.some((s) => s.code === "discovery.source-found"), "the source was not reported at all");
  });

  test("the result says the sources were located but not read for support", async () => {
    const r = await verifyStatement(CLAIM, null, {
      discoverImpl: ((s: string, o: Record<string, unknown>) =>
        discoverSources(s, { ...o, fetchImpl: recorded() })) as never,
    });
    const checks = r.notChecked.map((n) => n.check).join(" | ");
    assert.match(checks, /support/i, "nothing says whether the sources support the claim was not assessed");
  });

  test("Wikipedia containing the claim is never stated as confirmation", async () => {
    const r = await verifyStatement(CLAIM, null, {
      discoverImpl: ((s: string, o: Record<string, unknown>) =>
        discoverSources(s, { ...o, fetchImpl: recorded() })) as never,
    });
    /*
     * Read the SENTENCE, not the substring. "not as evidence the claim is
     * true" contains "is true" and says the opposite of it — a bare
     * includes() flags the very wording that makes the result honest. This
     * is the same trap the site-claims guard fell into, so it is avoided the
     * same way: a sentence is a problem only when it makes the claim
     * WITHOUT negating it.
     */
    const sentences = [r.summary, ...r.limits, ...r.signals.map((s) => s.summary)]
      .join(" ")
      .toLowerCase()
      .split(/(?<=[.!?])\s+/);
    const negated = /\b(not|never|no|cannot|does not|is not|without|rather than)\b/;

    for (const sentence of sentences) {
      for (const forbidden of ["confirms", "verified", "proves", "is true"]) {
        if (!sentence.includes(forbidden)) continue;
        assert.ok(
          negated.test(sentence),
          `a sentence asserts the statement "${forbidden}": ${sentence}`,
        );
      }
    }
  });

  test("discovery can be switched off, and then nothing is searched", async () => {
    const r = await verifyStatement(CLAIM, null, { discover: false });
    assert.equal(r.verdict, "unverified");
    assert.ok(!r.signals.some((s) => s.code.startsWith("discovery.")), "something was searched anyway");
  });

  test("a supplied source is assessed instead of going looking for others", async () => {
    let searched = false;
    await verifyStatement(CLAIM, "https://example.test/page", {
      discoverImpl: (() => {
        searched = true;
        return Promise.resolve({ kind: "none" as const, query: "" });
      }) as never,
    });
    assert.equal(searched, false, "Adam went looking despite being given a source to check");
  });
});
