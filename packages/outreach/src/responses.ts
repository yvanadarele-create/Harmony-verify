import type { ContactStatus, NextAction, ResponseClass, SuppressionReason } from "./types.js";

/**
 * Reading the reply.
 *
 * Deterministic, and biased towards "a human should look at this". The expensive
 * mistake is not an unclassified reply — that costs a minute of attention. It is
 * classifying "please take me off your list" as a question and following up, or
 * filing a warm "yes, tell me more" under auto-reply and never answering it.
 *
 * So the rules run in order of consequence: anything that means stop is checked
 * before anything that means go.
 */

export interface ClassifiedResponse {
  classification: ResponseClass;
  confidence: number;
  nextAction: NextAction;
  /** The phrases that decided it, so a human can check the machine's reasoning. */
  matched: string[];
  /** Contact status this reply implies, applied by the caller. */
  contactStatus: ContactStatus;
  /** Set when the reply means this address must never be written to again. */
  suppress?: SuppressionReason;
}

interface Rule {
  classification: ResponseClass;
  patterns: readonly RegExp[];
  confidence: number;
  nextAction: NextAction;
  contactStatus: ContactStatus;
  suppress?: SuppressionReason;
}

/**
 * Order matters and is the whole design. Stop-signals first, then hard nos, then
 * anything that could be a yes.
 */
const RULES: readonly Rule[] = [
  {
    classification: "bounce",
    patterns: [
      /address not found|recipient not found|user unknown|mailbox (is )?(full|unavailable)/i,
      /delivery (status notification|has failed|failure)|undeliverable|550[ -]5\.\d/i,
      /no longer (works|at|with) (here|this|the) (address|institution|company)/i,
      /mail delivery (subsystem|failed)/i,
    ],
    confidence: 0.95,
    nextAction: "suppress",
    contactStatus: "closed",
    suppress: "bounce",
  },
  {
    classification: "unsubscribe",
    patterns: [
      /unsubscribe|remove me|take me off|opt[- ]out|stop (emailing|contacting|writing)/i,
      /do not (contact|email|write to) me|don't (contact|email) me again/i,
      /no thanks?\b.*\b(remove|list)|report(ing)? (this )?as spam/i,
    ],
    confidence: 0.95,
    nextAction: "suppress",
    contactStatus: "closed",
    suppress: "unsubscribe",
  },
  {
    // Checked before "interested", because an out-of-office frequently contains
    // warm-sounding language written for somebody else entirely.
    classification: "auto-reply",
    patterns: [
      /out of (the )?office|automatic reply|auto[- ]?reply|autoresponder/i,
      /on (annual |sick |parental )?leave until|away until|on sabbatical/i,
      /i am currently (away|out|on leave)|thank you for your (email|message).{0,40}(will|shall) (be )?(respond|reply)/i,
    ],
    confidence: 0.85,
    nextAction: "follow-up-later",
    // An auto-reply is not a reply: the sequence stays where it was.
    contactStatus: "contacted",
  },
  {
    classification: "not-interested",
    patterns: [
      /not interested|no,? thank(s| you)|not for me|we'll pass|we will pass/i,
      /not (something|a) (we|i) (do|need|want)|no need|decline/i,
      /please stop|not the right (fit|time|person).{0,20}(ever|at all)/i,
    ],
    confidence: 0.8,
    nextAction: "close-lost",
    contactStatus: "closed",
  },
  {
    classification: "referral",
    patterns: [
      /you (should|might want to) (contact|speak|talk|write) to|better placed|better person/i,
      /(copying|cc'?ing|forwarded (this )?to|passing (this|you) (on )?to) (my|our|dr|prof|the)/i,
      /(colleague|my|our) .{0,30}(handles|leads|is responsible for|looks after) (this|that)/i,
      /not my (area|remit|department)/i,
    ],
    confidence: 0.75,
    nextAction: "record-referral",
    contactStatus: "responded",
  },
  {
    classification: "meeting-requested",
    patterns: [
      /(happy|glad|would be pleased) to (meet|chat|talk|speak|call)/i,
      /(let'?s|shall we|can we) (set up|schedule|arrange|book) (a )?(call|meeting|time|chat)/i,
      /(are you|would you be) (free|available) (on|next|this|at)/i,
      /send (me )?(a )?(calendar )?(invite|link)|book a time|my calendar/i,
    ],
    confidence: 0.85,
    nextAction: "schedule-call",
    contactStatus: "responded",
  },
  {
    classification: "interested",
    patterns: [
      /(yes|sure|certainly),? (i'?m |i am |we'?re |we are )?(interested|keen|happy|willing)/i,
      /(i'?m|i am|we'?re|we are) interested|sounds (interesting|good|useful)|count me in/i,
      /please send (me )?(the |a )?(sample|brief|more|details|information)|send it over|tell me more/i,
      /\bsample\b|\bbrief\b.{0,20}please/i,
    ],
    confidence: 0.8,
    nextAction: "send-materials",
    contactStatus: "responded",
  },
  {
    classification: "not-now",
    patterns: [
      /not (right )?now|later in the year|next (quarter|year|term)|after (the|my)/i,
      /circle back|revisit|too busy|bandwidth|check back (with me )?in/i,
      /keep me (posted|on|in mind)|get back to you/i,
    ],
    confidence: 0.7,
    nextAction: "follow-up-later",
    contactStatus: "responded",
  },
  {
    classification: "question",
    patterns: [
      /how (much|does|do|would|many)|what (is|does|are|would)|who (is|are)|can you (explain|clarify|tell)/i,
      /(is|are) (this|these|it|they) (paid|compensated|remote|regulated|approved)/i,
      /\?\s*$/,
    ],
    confidence: 0.6,
    nextAction: "human-review",
    contactStatus: "responded",
  },
];

/**
 * Classifies a reply. Anything the rules cannot place comes back as "unclear" with
 * a human-review action — never as a guess with a confident label attached.
 */
export function classifyResponse(body: string): ClassifiedResponse {
  const text = stripQuotedReply(body);

  for (const rule of RULES) {
    const matched = rule.patterns
      .map((p) => text.match(p)?.[0])
      .filter((m): m is string => Boolean(m));
    if (matched.length === 0) continue;

    // Several independent hits on the same rule is stronger evidence than one.
    const confidence = Math.min(0.98, rule.confidence + (matched.length - 1) * 0.05);
    const result: ClassifiedResponse = {
      classification: rule.classification,
      confidence,
      nextAction: rule.nextAction,
      contactStatus: rule.contactStatus,
      matched: matched.map((m) => m.trim().slice(0, 60)),
    };
    if (rule.suppress) result.suppress = rule.suppress;
    return result;
  }

  return {
    classification: "unclear",
    confidence: 0.3,
    nextAction: "human-review",
    contactStatus: "responded",
    matched: [],
  };
}

/**
 * Drops the quoted original from a reply.
 *
 * Without this, every reply matches every rule — the quoted text contains the whole
 * outreach email, including the word "unsubscribe" in its own footer.
 */
export function stripQuotedReply(body: string): string {
  const lines = body.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) break;
    if (/^\s*-{2,}\s*original message\s*-{2,}/i.test(line)) break;
    if (/^\s*on .{5,80}\bwrote:\s*$/i.test(line)) break;
    if (/^\s*from:\s*.+@/i.test(line)) break;
    if (/^\s*-{3}\s*$/.test(line)) break;
    kept.push(line);
  }
  const text = kept.join("\n").trim();
  // A reply that is nothing but quoted text still has to be classified on something.
  return text.length > 0 ? text : body.trim();
}

/** Human-readable summary for the review queue. */
export function describeResponse(r: ClassifiedResponse): string {
  const confidence = `${Math.round(r.confidence * 100)}%`;
  const evidence = r.matched.length > 0 ? ` (“${r.matched[0]}”)` : "";
  return `${r.classification} at ${confidence}${evidence} → ${r.nextAction}`;
}
