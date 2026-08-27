import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { openDatabase } from "@harmony/database";
import { MemoryTransport } from "@harmony/notifications";
import {
  automationEligibility,
  buildQueue,
  canTransition,
  checkSendable,
  classify,
  classifyResponse,
  compose,
  createOutreachRepositories,
  DEFAULT_POLICY,
  dedupeKeyFor,
  detectSeniority,
  funnel,
  importRows,
  ingest,
  isRoleMailbox,
  isValidEmail,
  lint,
  markConverted,
  nextStep,
  approve as approveMessage,
  recordResponse,
  render,
  salutation,
  sendApproved,
  specialtyPhrase,
  splitMulti,
  stripQuotedReply,
  UnresolvedTokenError,
  type Contact,
  type ImportedContact,
  type SenderIdentity,
} from "@harmony/outreach";

/* --- Fixtures ----------------------------------------------------------- */

const SENDER: SenderIdentity = {
  name: "Y. Adarele",
  role: "Founder",
  company: "Harmony Verify",
  replyTo: "founder@example.org",
  bookingUrl: "https://example.org/book",
  siteUrl: "https://example.org",
  unsubscribeUrl: "https://example.org/unsubscribe",
  postalAddress: "1 Example Street, Accra",
};

const SHEET = [
  {
    "Full Name": "Alice Shaw",
    "Title / Role": "MD, PhD",
    Institution: "Dana-Farber Cancer Institute",
    Country: "USA",
    "Domain / Specialty": "Medical Oncology",
    Level: "Senior Faculty",
    Email: "—",
    Notes: "no address on the directory page",
  },
  {
    "Full Name": "Kimberly Stegmaier / Barbara Keane",
    "Title / Role": "Research Faculty",
    Institution: "Dana-Farber Cancer Institute",
    Country: "USA",
    "Domain / Specialty": "Oncology Research",
    Level: "Senior Faculty",
    Email: "k.stegmaier@dfci.harvard.edu / b.keane@dfci.harvard.edu",
  },
  {
    "Full Name": "Clinical Trials Office",
    "Title / Role": "Office",
    Institution: "Mass General Brigham",
    Country: "USA",
    "Domain / Specialty": "Clinical Trials",
    Level: "Institutional",
    Email: "ctomailbox@partners.org",
  },
  {
    "#": "▶  FULL PROFESSOR",
  },
];

const contact = (over: Partial<Contact> = {}): Contact => ({
  id: "otc_1",
  pipeline: "expert",
  fullName: "Frank M. Longo",
  email: "longo@stanford.edu",
  title: "MD, PhD — Professor of Neurology",
  organisation: "Stanford",
  country: "USA",
  domain: "Neurology",
  specialty: "neurology",
  seniority: "professor",
  tier: "a",
  source: "public faculty directory",
  status: "qualified",
  dedupeKey: "email:longo@stanford.edu",
  touchCount: 0,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
  ...over,
});

const imported = (over: Partial<ImportedContact> = {}): ImportedContact => ({
  pipeline: "expert",
  fullName: "Frank M. Longo",
  email: "longo@stanford.edu",
  title: "Professor of Neurology",
  organisation: "Stanford",
  domain: "Neurology",
  source: "public faculty directory",
  dedupeKey: "email:longo@stanford.edu",
  warnings: [],
  ...over,
});

/* --- Import ------------------------------------------------------------- */

describe("import", () => {
  test("an em dash is an empty cell, not an address", () => {
    const result = importRows(SHEET, { pipeline: "expert", source: "sheet", keepWithoutEmail: true });
    const alice = result.contacts.find((c) => c.fullName === "Alice Shaw");
    assert.ok(alice);
    assert.equal(alice.email, undefined);
  });

  test("two people in one row become two contacts", () => {
    const result = importRows(SHEET, { pipeline: "expert", source: "sheet", keepWithoutEmail: true });
    const names = result.contacts.map((c) => c.fullName);
    assert.ok(names.includes("Kimberly Stegmaier"));
    assert.ok(names.includes("Barbara Keane"));
    const keane = result.contacts.find((c) => c.fullName === "Barbara Keane");
    assert.equal(keane?.email, "b.keane@dfci.harvard.edu");
  });

  test("a banner row is reported as a heading, not as lost data", () => {
    const result = importRows(SHEET, { pipeline: "expert", source: "sheet", keepWithoutEmail: true });
    assert.ok(result.skipped.some((s) => s.reason.startsWith("section heading")));
  });

  test("re-importing the same sheet adds nobody", () => {
    const first = importRows(SHEET, { pipeline: "expert", source: "sheet", keepWithoutEmail: true });
    const second = importRows(SHEET, {
      pipeline: "expert",
      source: "sheet",
      keepWithoutEmail: true,
      existingKeys: first.contacts.map((c) => c.dedupeKey),
    });
    assert.equal(second.contacts.length, 0);
    assert.equal(second.stats.duplicates, first.contacts.length);
  });

  test("addresses are validated conservatively", () => {
    assert.ok(isValidEmail("a.b@sub.example.ac.uk"));
    assert.ok(!isValidEmail("no-at-sign.example.com"));
    assert.ok(!isValidEmail("two@@example.com"));
    assert.ok(!isValidEmail("spaces in@example.com"));
    assert.ok(!isValidEmail("trailing@example"));
  });

  test("commas stay inside a value, slashes separate values", () => {
    assert.deepEqual(splitMulti("MD, PhD"), ["MD, PhD"]);
    assert.deepEqual(splitMulti("a@x.com / b@y.com"), ["a@x.com", "b@y.com"]);
  });

  test("shared mailboxes are recognised", () => {
    assert.ok(isRoleMailbox("ctomailbox@partners.org"));
    assert.ok(isRoleMailbox("info@example.org"));
    assert.ok(!isRoleMailbox("longo@stanford.edu"));
  });

  test("a contact with no address still gets a stable identity", () => {
    const key = dedupeKeyFor({ fullName: "Alice Shaw", organisation: "Dana-Farber" });
    assert.equal(key, dedupeKeyFor({ fullName: "alice  shaw", organisation: "Dana-Farber" }));
  });
});

/* --- Classification ----------------------------------------------------- */

describe("classification", () => {
  test("a professor is read from the title", () => {
    assert.equal(detectSeniority({ title: "Professor of Neurology" }), "professor");
    assert.equal(detectSeniority({ seniorityHint: "Associate Professor" }), "senior-faculty");
  });

  test("a departmental mailbox is never qualified", () => {
    const verdict = classify(imported({
      fullName: "Clinical Trials Office",
      email: "ctomailbox@partners.org",
      title: "Office",
    }));
    assert.equal(verdict.qualified, false);
    assert.match(verdict.disqualifiedReason ?? "", /named contact/);
  });

  test("a contact with no address cannot be qualified", () => {
    const verdict = classify(imported({ email: undefined }));
    assert.equal(verdict.qualified, false);
  });

  test("Pipeline B needs both a clinical-AI company and a decision-maker", () => {
    const buyerAtClinicalCompany = classify(
      imported({
        pipeline: "customer",
        fullName: "R. Mensah",
        email: "r.mensah@example.com",
        title: "Chief Medical Officer",
        organisation: "Example Clinical AI",
        domain: "clinical decision support",
      }),
      "customer",
    );
    assert.equal(buyerAtClinicalCompany.qualified, true);

    const juniorAtSameCompany = classify(
      imported({
        pipeline: "customer",
        fullName: "J. Doe",
        email: "j.doe@example.com",
        title: "Marketing Associate",
        organisation: "Example Clinical AI",
        domain: "clinical decision support",
      }),
      "customer",
    );
    assert.equal(juniorAtSameCompany.qualified, false);

    // "No clinical output" in the margin is an operator's note about the company,
    // not evidence about it.
    const notesAreNotEvidence = classify(
      imported({
        pipeline: "customer",
        fullName: "K. Adjei",
        email: "k@example.com",
        title: "CEO",
        organisation: "Portside Logistics",
        domain: "freight routing",
        notes: "No clinical output",
      }),
      "customer",
    );
    assert.equal(notesAreNotEvidence.qualified, false);

    const buyerOutsideHealthcare = classify(
      imported({
        pipeline: "customer",
        fullName: "K. Adjei",
        email: "k@example.com",
        title: "CEO",
        organisation: "Example Logistics",
        domain: "freight",
      }),
      "customer",
    );
    assert.equal(buyerOutsideHealthcare.qualified, false);
  });
});

/* --- Personalisation ---------------------------------------------------- */

describe("personalisation", () => {
  test("a professor is not greeted as a first name", () => {
    assert.equal(salutation(contact()), "Dear Professor Longo");
    assert.equal(
      salutation(contact({ title: undefined, seniority: "unknown", fullName: "Jane Miller" })),
      "Dear Jane",
    );
  });

  test("a name with only an initial is greeted as written, not by bare surname", () => {
    assert.equal(
      salutation({ fullName: "R. Mensah", title: "Chief Medical Officer", seniority: "executive" }),
      "Dear R. Mensah",
    );
  });

  test("an unresolved token is an error, never an empty space", () => {
    assert.throws(
      () => render("Dear {{firstName}} at {{organisation}}", { firstName: "Jane" }),
      UnresolvedTokenError,
    );
  });

  test("a specialty outside the taxonomy is described in the contact's own words", () => {
    assert.equal(specialtyPhrase({ specialty: "oncology", domain: "Medical Oncology" }), "oncology");
    assert.equal(
      specialtyPhrase({ specialty: "other", domain: "Vascular Biology / Research" }),
      "vascular biology",
    );
    assert.equal(specialtyPhrase({ specialty: "other", domain: undefined }), undefined);
  });
});

/* --- Composition -------------------------------------------------------- */

describe("composition", () => {
  test("every message carries an opt-out and a postal address", () => {
    const message = compose(contact(), 0, SENDER);
    assert.match(message.text, /unsubscribe/);
    assert.match(message.text, /1 Example Street/);
    assert.equal(message.warnings.length, 0);
  });

  test("the footer states truthfully where the address came from", () => {
    const toClinician = compose(contact(), 0, SENDER);
    assert.match(toClinician.text, /published by your institution/);

    const toCompany = compose(
      contact({
        pipeline: "customer",
        fullName: "R. Mensah",
        title: "Chief Medical Officer",
        organisation: "Northlight Clinical AI",
        seniority: "executive",
      }),
      0,
      SENDER,
    );
    assert.match(toCompany.text, /published on your company's website/);
  });

  test("a contact missing a fact the template needs is refused, not fudged", () => {
    assert.throws(
      () => compose(contact({ specialty: undefined, domain: undefined }), 0, SENDER),
      UnresolvedTokenError,
    );
  });

  test("the linter catches a faked reply thread and a missing opt-out", () => {
    const warnings = lint({ subject: "Re: our conversation", text: "Hello, buy now." });
    assert.ok(warnings.some((w) => /fakes a reply thread/.test(w)));
    assert.ok(warnings.some((w) => /opt-out/.test(w)));
  });

  test("no step sends the same words twice", () => {
    const subjects = new Set([0, 1, 2].map((s) => compose(contact(), s as 0 | 1 | 2, SENDER).subject));
    assert.equal(subjects.size, 3);
  });
});

/* --- Queue -------------------------------------------------------------- */

describe("the approval gate", () => {
  const message = {
    id: "otm_1",
    contactId: "otc_1",
    pipeline: "expert" as const,
    step: 0 as const,
    subject: "s",
    bodyText: "t",
    bodyHtml: "<p>t</p>",
    status: "approved" as const,
    edited: false,
    createdAt: "2026-08-01T00:00:00.000Z",
  };
  const context = { suppressed: false, sentToday: 0, sentTodayToDomain: 0, now: new Date("2026-08-10T09:00:00Z") };

  test("an unapproved message cannot be sent", () => {
    const decision = checkSendable({ ...message, status: "pending-approval" }, contact(), context);
    assert.equal(decision.ok, false);
  });

  test("a suppression beats an approval", () => {
    const decision = checkSendable(message, contact(), { ...context, suppressed: true });
    assert.equal(decision.ok, false);
    assert.match((decision as { reason: string }).reason, /suppression/);
  });

  test("someone who replied is never followed up", () => {
    const decision = checkSendable(message, contact({ status: "responded" }), context);
    assert.equal(decision.ok, false);
  });

  test("a step cannot skip ahead of the touches that came before it", () => {
    const decision = checkSendable({ ...message, step: 2 }, contact({ touchCount: 0 }), context);
    assert.equal(decision.ok, false);
  });

  test("the daily cap and the per-domain cap both hold", () => {
    assert.equal(checkSendable(message, contact(), { ...context, sentToday: 20 }).ok, false);
    assert.equal(checkSendable(message, contact(), { ...context, sentTodayToDomain: 3 }).ok, false);
  });

  test("two messages to one person cannot land in the same day", () => {
    const decision = checkSendable(
      { ...message, step: 1 },
      contact({ touchCount: 1, lastTouchAt: "2026-08-10T06:00:00Z", status: "contacted" }),
      context,
    );
    assert.equal(decision.ok, false);
    assert.match((decision as { reason: string }).reason, /since the last message/);
  });

  test("a clean approved message goes out", () => {
    assert.equal(checkSendable(message, contact(), context).ok, true);
  });

  test("a sent message is terminal", () => {
    assert.equal(canTransition("sent", "draft"), false);
    assert.equal(canTransition("draft", "sent"), false);
    assert.equal(canTransition("approved", "sent"), true);
  });

  test("automation is refused until the messaging is proven", () => {
    const early = automationEligibility(
      { pipeline: "expert", manuallyApproved: 5, sent: 5, responded: 1, negativeRate: 0 },
      DEFAULT_POLICY,
    );
    assert.equal(early.eligible, false);

    const proven = automationEligibility(
      { pipeline: "expert", manuallyApproved: 30, sent: 30, responded: 6, negativeRate: 0.01 },
      DEFAULT_POLICY,
    );
    assert.equal(proven.eligible, true);

    const bouncing = automationEligibility(
      { pipeline: "expert", manuallyApproved: 30, sent: 30, responded: 6, negativeRate: 0.2 },
      DEFAULT_POLICY,
    );
    assert.equal(bouncing.eligible, false);
  });
});

/* --- Sequencing --------------------------------------------------------- */

describe("sequencing", () => {
  test("a first approach is due immediately", () => {
    assert.equal(nextStep(contact()).step, 0);
  });

  test("a follow-up waits for its day", () => {
    const contacted = contact({
      status: "contacted",
      touchCount: 1,
      firstContactedAt: "2026-08-01T09:00:00Z",
      lastTouchAt: "2026-08-01T09:00:00Z",
    });
    assert.equal(nextStep(contacted, new Date("2026-08-03T09:00:00Z")).dueAt?.slice(0, 10), "2026-08-07");
    assert.equal(nextStep(contacted, new Date("2026-08-08T09:00:00Z")).reason, "follow-up 1 is due");
  });

  test("three touches end the sequence", () => {
    const exhausted = contact({ status: "contacted", touchCount: 3 });
    assert.equal(nextStep(exhausted).step, null);
  });

  test("a reply ends the sequence at once", () => {
    assert.equal(nextStep(contact({ status: "responded", touchCount: 1 })).step, null);
  });
});

/* --- Responses ---------------------------------------------------------- */

describe("reading replies", () => {
  test("the quoted original does not classify the reply", () => {
    const body = [
      "No thanks, not for me.",
      "",
      "On Mon, 3 Aug 2026, Y. Adarele wrote:",
      "> If that sounds worth ten minutes, reply and I will send the reviewer brief.",
    ].join("\n");
    assert.match(stripQuotedReply(body), /^No thanks/);
    assert.equal(classifyResponse(body).classification, "not-interested");
  });

  test("an opt-out suppresses, whatever else the message says", () => {
    const verdict = classifyResponse("Interesting, but please remove me from your list.");
    assert.equal(verdict.classification, "unsubscribe");
    assert.equal(verdict.suppress, "unsubscribe");
  });

  test("a bounce is a bounce", () => {
    const verdict = classifyResponse("Delivery Status Notification (Failure): address not found");
    assert.equal(verdict.classification, "bounce");
    assert.equal(verdict.nextAction, "suppress");
  });

  test("an out-of-office is not a reply", () => {
    const verdict = classifyResponse("I am out of the office until 4 September and will reply on my return.");
    assert.equal(verdict.classification, "auto-reply");
    assert.equal(verdict.contactStatus, "contacted");
  });

  test("a meeting request outranks general interest", () => {
    const verdict = classifyResponse("Sounds interesting — happy to chat. Are you free Thursday?");
    assert.equal(verdict.classification, "meeting-requested");
    assert.equal(verdict.nextAction, "schedule-call");
  });

  test("a referral is routed as a referral", () => {
    const verdict = classifyResponse("Not my area — you should contact Dr Mensah, who leads our AI work.");
    assert.equal(verdict.classification, "referral");
  });

  test("anything unrecognised goes to a person", () => {
    const verdict = classifyResponse("Hmm.");
    assert.equal(verdict.classification, "unclear");
    assert.equal(verdict.nextAction, "human-review");
  });
});

/* --- Metrics ------------------------------------------------------------ */

describe("the funnel", () => {
  const counts = {
    imported: 2000, qualified: 900, contacted: 100, responded: 25, conversations: 20,
    converted: 10, messagesSent: 140, bounced: 2, unsubscribed: 1,
  };

  test("hitting every north-star number reads as on track", () => {
    assert.equal(funnel("expert", counts).onTrack, true);
  });

  test("the earliest stage that is short is the one named", () => {
    const report = funnel("expert", { ...counts, contacted: 40, conversations: 2, converted: 0 });
    assert.match(report.bottleneck, /contacted/);
  });

  test("a bad list outranks a thin funnel", () => {
    const report = funnel("expert", { ...counts, bounced: 20, unsubscribed: 10 });
    assert.match(report.bottleneck, /List quality/);
  });

  test("Pipeline B is judged against twenty companies, not two thousand", () => {
    const report = funnel("customer", {
      imported: 20, qualified: 20, contacted: 20, responded: 6, conversations: 5,
      converted: 1, messagesSent: 34, bounced: 0, unsubscribed: 1,
    });
    assert.equal(report.onTrack, true);
  });
});

/* --- End to end --------------------------------------------------------- */

describe("the pipeline end to end", () => {
  const setup = () => {
    const db = openDatabase(":memory:");
    return createOutreachRepositories(db);
  };

  test("import, queue, approve, send, reply", async () => {
    const repo = setup();
    const result = ingest(repo, SHEET, { pipeline: "expert", source: "public faculty directories" });
    assert.ok(result.qualified >= 2);

    const queued = buildQueue(repo, { pipeline: "expert", sender: SENDER });
    assert.ok(queued.drafted.length >= 2);
    assert.ok(queued.drafted.every((m) => m.status === "pending-approval"));

    // Nothing is sendable before a person says so.
    const transport = new MemoryTransport();
    const beforeApproval = await sendApproved(repo, {
      pipeline: "expert",
      transport,
      from: "founder@example.org",
    });
    assert.equal(beforeApproval.length, 0);
    assert.equal(transport.sent.length, 0);

    const first = queued.drafted[0]!;
    approveMessage(repo, first.id, "founder@example.org");
    const sent = await sendApproved(repo, {
      pipeline: "expert",
      transport,
      from: "founder@example.org",
    });
    assert.equal(sent.filter((o) => o.sent).length, 1);
    assert.equal(transport.sent.length, 1);
    assert.match(transport.sent[0]!.text, /unsubscribe/);

    const outcome = recordResponse(repo, {
      contactId: first.contactId,
      body: "Happy to chat — send me a sample case.",
    });
    assert.equal(outcome.needsHuman, true);
    assert.equal(repo.contacts.byId(first.contactId)?.status, "responded");

    markConverted(repo, first.contactId, "signed the reviewer agreement");
    const counts = repo.funnelCounts("expert");
    assert.equal(counts.contacted, 1);
    assert.equal(counts.converted, 1);
    assert.equal(counts.conversations, 1);
  });

  test("an unsubscribe cancels what is still queued", async () => {
    const repo = setup();
    ingest(repo, SHEET, { pipeline: "expert", source: "public faculty directories" });
    const queued = buildQueue(repo, { pipeline: "expert", sender: SENDER });
    const target = queued.drafted[0]!;
    approveMessage(repo, target.id, "founder@example.org");

    recordResponse(repo, { contactId: target.contactId, body: "Please unsubscribe me." });

    assert.equal(repo.messages.byId(target.id)?.status, "cancelled");
    const transport = new MemoryTransport();
    const outcomes = await sendApproved(repo, {
      pipeline: "expert",
      transport,
      from: "founder@example.org",
    });
    assert.equal(transport.sent.length, 0);
    assert.equal(outcomes.filter((o) => o.sent).length, 0);
  });

  test("a re-import of the same sheet creates nobody twice", () => {
    const repo = setup();
    ingest(repo, SHEET, { pipeline: "expert", source: "sheet" });
    const second = ingest(repo, SHEET, { pipeline: "expert", source: "sheet" });
    assert.equal(second.created, 0);
  });
});
