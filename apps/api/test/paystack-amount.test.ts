/**
 * What the Paystack adapter actually puts on the wire.
 *
 * money.test.ts pins the conversion; this pins that the adapter uses it. The
 * two are separate on purpose, because the bug that shipped was not a wrong
 * formula — there was no formula. The adapter passed the stored integer
 * straight through, which is correct for every currency whose minor unit is
 * the hundredth and wrong by a factor of a hundred for the one currency this
 * company collects in.
 *
 * It was found the only way it could be: a live checkout for Adam image
 * verification, priced at 6,000 XOF, opened with `amount: 6000`, and
 * Paystack's own page answered "Pay XOF 60".
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { createPaystackClient } from "../src/billing/paystack.ts";

/** Records what the adapter sends and answers what the test tells it to. */
function stubFetch(answer: unknown): { calls: { url: string; body: Record<string, unknown> }[]; impl: typeof fetch } {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      body: init?.body === undefined ? {} : (JSON.parse(String(init.body)) as Record<string, unknown>),
    });
    return new Response(JSON.stringify({ status: true, data: answer }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

describe("the amount the Paystack adapter sends", () => {
  test("a 6,000 franc product is authorized for 600000, not 6000", async () => {
    const { calls, impl } = stubFetch({
      authorization_url: "https://checkout.paystack.test/x",
      access_code: "ac_x",
      reference: "hv_test_ref",
    });
    const client = createPaystackClient({ secretKey: "sk_test_x", fetchImpl: impl });

    await client.initialize({
      reference: "hv_test_ref",
      email: "buyer@example.com",
      amountCents: 6000,
      currency: "XOF",
      label: "Adam — image verification",
      callbackUrl: null,
      metadata: {},
    });

    assert.equal(calls.length, 1);
    assert.match(calls[0]?.url ?? "", /\/transaction\/initialize$/);
    assert.equal(
      calls[0]?.body["amount"],
      600_000,
      "Paystack counts hundredths for every currency; 6000 renders as XOF 60",
    );
    assert.equal(calls[0]?.body["currency"], "XOF");
  });

  test("a dollar amount is sent unchanged", async () => {
    const { calls, impl } = stubFetch({
      authorization_url: "https://checkout.paystack.test/y",
      access_code: "ac_y",
      reference: "hv_test_usd",
    });
    const client = createPaystackClient({ secretKey: "sk_test_x", fetchImpl: impl });

    await client.initialize({
      reference: "hv_test_usd",
      email: "buyer@example.com",
      amountCents: 2900,
      currency: "USD",
      label: "Something in dollars",
      callbackUrl: null,
      metadata: {},
    });

    assert.equal(calls[0]?.body["amount"], 2900);
  });

  /**
   * The other half, and the half that would have been missed.
   *
   * Converting only on the way out makes every genuine franc payment look like
   * a hundredfold overpayment when it comes back, and the settlement guard
   * refuses anything that does not match the quoted amount — so the customer
   * would pay 6,000 francs and be granted nothing.
   */
  test("what the provider reports is read back in francs", async () => {
    const { impl } = stubFetch({
      reference: "hv_test_ref",
      status: "success",
      amount: 600_000,
      currency: "XOF",
      paid_at: "2026-12-26T22:30:00.000Z",
      id: 1234,
      channel: "mobile_money",
      customer: { email: "buyer@example.com" },
    });
    const client = createPaystackClient({ secretKey: "sk_test_x", fetchImpl: impl });

    const verified = await client.verify("hv_test_ref");
    assert.equal(verified.amountCents, 6_000, "600000 from Paystack is 6,000 francs to us");
    assert.equal(verified.currency, "XOF");
    assert.equal(verified.status, "success");
  });

  test("a franc checkout and its settlement agree, which is what lets a payment settle", async () => {
    const quoted = 30_000; // one evaluation
    const out = stubFetch({ authorization_url: "u", access_code: "a", reference: "r" });
    const client = createPaystackClient({ secretKey: "sk_test_x", fetchImpl: out.impl });
    await client.initialize({
      reference: "r", email: "buyer@example.com", amountCents: quoted,
      currency: "XOF", label: "One evaluation", callbackUrl: null, metadata: {},
    });
    const sent = out.calls[0]?.body["amount"] as number;

    const back = stubFetch({
      reference: "r", status: "success", amount: sent, currency: "XOF",
      paid_at: "2026-12-26T22:30:00.000Z", id: 1, channel: "card",
      customer: { email: "buyer@example.com" },
    });
    const verified = await createPaystackClient({ secretKey: "sk_test_x", fetchImpl: back.impl })
      .verify("r");

    assert.equal(verified.amountCents, quoted, "paying exactly what was quoted must settle");
  });
});
