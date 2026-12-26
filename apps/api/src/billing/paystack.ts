import { createHmac, timingSafeEqual } from "node:crypto";

import { fromProviderAmount, toProviderAmount, type Currency as MoneyCurrency } from "./money.ts";

/**
 * The Paystack client, as this service uses it.
 *
 * Three calls and one signature check. Deliberately small, and deliberately
 * not the payment-page API.
 *
 * WHY TRANSACTION INITIALIZATION AND NOT A PAYMENT PAGE. A Paystack page is a
 * durable object with an amount baked into it, which means one page per
 * product per price — created by hand, outliving the price it was created for,
 * and reachable by anyone who kept the link. Initialization produces a
 * single-use authorization URL for one amount under one reference, computed at
 * the moment of purchase from the catalogue. The amount cannot go stale
 * because it does not persist, and the link cannot be recirculated to buy
 * last quarter's price.
 *
 * `packages/payments` still carries the page-based helpers and is untouched:
 * they are what the expert payout work was built against. Nothing here
 * replaces them, and nothing there is on this path.
 *
 * The secret key is read from configuration, sent only in an Authorization
 * header, and never logged, never returned, and never put in an error message
 * — including the errors below, which report only Paystack's own text.
 */

export const PAYSTACK_API = "https://api.paystack.co";

/* The currency list lives in money.ts with the ratio each one needs; a second
   copy here would be the thing that disagrees with it later. */
export type Currency = MoneyCurrency;

export class PaystackError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "PaystackError";
    this.status = status;
  }
}

export interface PaystackClient {
  /** Opens a single-use checkout for one amount under one reference. */
  initialize(input: InitializeInput): Promise<InitializedTransaction>;
  /**
   * Asks Paystack what actually happened to a reference.
   *
   * This is the authority on whether a service may be turned on. A webhook is
   * a message; this is the answer.
   */
  verify(reference: string): Promise<VerifiedTransaction>;
}

export interface InitializeInput {
  reference: string;
  email: string;
  /** From the catalogue, via open_checkout_session. Never from a request. */
  amountCents: number;
  currency: Currency;
  /** Shown to the customer on the Paystack page. */
  label: string;
  /**
   * Echoed back on the webhook. Useful in Paystack's dashboard during a
   * dispute, and useless as an authorization input: the settle function reads
   * the product and the organization from our own session row, because
   * metadata travels with an event whose sender we are still deciding whether
   * to trust.
   */
  metadata?: Record<string, string | number>;
  callbackUrl?: string | null;
}

export interface InitializedTransaction {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
}

export type ProviderStatus = "success" | "failed" | "abandoned" | "pending";

export interface VerifiedTransaction {
  reference: string;
  status: ProviderStatus;
  amountCents: number;
  currency: string;
  paidAt: string | null;
  customerEmail: string | null;
  providerTransactionId: string | null;
  channel: string | null;
}

interface Envelope<T> {
  status: boolean;
  message: string;
  data: T;
}

export interface PaystackConfig {
  secretKey: string;
  callbackUrl?: string | null;
  fetchImpl?: typeof fetch;
}

async function call<T>(
  config: PaystackConfig,
  path: string,
  method: "GET" | "POST",
  body?: unknown,
): Promise<T> {
  const doFetch = config.fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== "function") {
    throw new PaystackError("No fetch implementation is available in this runtime.", 500);
  }

  let response: Response;
  try {
    response = await doFetch(`${PAYSTACK_API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${config.secretKey}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    // The caught error is deliberately not interpolated: on some runtimes a
    // fetch failure carries the request, and the request carries the key.
    throw new PaystackError(`Could not reach the payment provider (${path}).`, 502);
  }

  const text = await response.text();
  let payload: Envelope<T> | null = null;
  try {
    payload = text ? (JSON.parse(text) as Envelope<T>) : null;
  } catch {
    payload = null;
  }

  if (!response.ok || !payload?.status) {
    // A 401 from Paystack means our key is wrong, which is our fault and not
    // the customer's, so it surfaces as a 500 rather than a gateway error.
    throw new PaystackError(
      `The payment provider refused ${method} ${path} (${String(response.status)}): ` +
        `${payload?.message ?? "unexpected response"}`,
      response.status === 401 ? 500 : 502,
    );
  }

  return payload.data;
}

export function createPaystackClient(config: PaystackConfig): PaystackClient {
  return {
    async initialize(input) {
      if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
        throw new PaystackError(
          "The amount must be a positive whole number of the currency's minor unit.",
          400,
        );
      }
      const data = await call<{ authorization_url: string; access_code: string; reference: string }>(
        config,
        "/transaction/initialize",
        "POST",
        {
          reference: input.reference,
          email: input.email,
          // Hundredths of the major unit, which is what Paystack counts in for
          // every currency — the franc included, despite having no hundredth.
          amount: toProviderAmount(input.amountCents, input.currency),
          currency: input.currency,
          label: input.label.slice(0, 100),
          callback_url: input.callbackUrl ?? config.callbackUrl ?? undefined,
          metadata: input.metadata ?? {},
        },
      );
      return {
        authorizationUrl: data.authorization_url,
        accessCode: data.access_code,
        reference: data.reference,
      };
    },

    async verify(reference) {
      const data = await call<{
        reference: string;
        status: ProviderStatus;
        amount: number;
        currency: string;
        paid_at: string | null;
        id?: number | string;
        channel?: string | null;
        customer?: { email?: string };
      }>(config, `/transaction/verify/${encodeURIComponent(reference)}`, "GET");

      return {
        reference: data.reference,
        status: data.status,
        amountCents: fromProviderAmount(data.amount, data.currency),
        currency: data.currency,
        paidAt: data.paid_at ?? null,
        customerEmail: data.customer?.email ?? null,
        providerTransactionId: data.id === undefined ? null : String(data.id),
        channel: data.channel ?? null,
      };
    },
  };
}

/* ============================================================== webhooks == */

/**
 * Paystack signs the raw request body with HMAC-SHA512 under the secret key.
 *
 * Verified against the raw bytes, never a re-serialised object: `JSON.parse`
 * followed by `JSON.stringify` reorders keys and normalises whitespace, which
 * breaks the signature in a way that looks exactly like an attack and is not.
 * This is why the route reads the body with readRawBody and parses afterwards.
 */
export function verifyWebhookSignature(rawBody: string, signature: string, secret: string): boolean {
  if (!signature || !secret) return false;
  const expected = createHmac("sha512", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  // Length is compared first because timingSafeEqual throws on a mismatch;
  // the length of a hex digest is not a secret.
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface PaystackEvent {
  event: string;
  data: {
    reference?: string;
    status?: string;
    amount?: number;
    currency?: string;
    paid_at?: string;
    id?: number | string;
    channel?: string;
    customer?: { email?: string };
    metadata?: Record<string, unknown>;
  };
}

/** Parses a webhook body only after its signature has been checked. */
export function parseWebhook(rawBody: string, signature: string, secret: string): PaystackEvent {
  if (!verifyWebhookSignature(rawBody, signature, secret)) {
    throw new PaystackError("The webhook signature does not match.", 401);
  }
  try {
    return JSON.parse(rawBody) as PaystackEvent;
  } catch {
    throw new PaystackError("The webhook body is not valid JSON.", 400);
  }
}

/**
 * Our reference for a checkout.
 *
 * Ours rather than Paystack's, so an event ties back to a session without
 * trusting anything in the event, and so a retry cannot read as a second
 * purchase. The shape is pinned by a CHECK on checkout_sessions.reference.
 */
export function checkoutReference(random: () => string): string {
  const suffix = random().replace(/-/g, "").slice(0, 20).toLowerCase();
  return `hv_${Date.now().toString(36)}_${suffix}`;
}
