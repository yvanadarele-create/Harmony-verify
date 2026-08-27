/**
 * Delivery.
 *
 * Two transports and no more. "console" prints the message it would have sent,
 * which is what every run should use until the words have been read aloud and the
 * first twenty replies are in. "resend" posts to a provider over HTTPS with no SDK,
 * because a dependency that can send email on your behalf deserves more scrutiny
 * than 30 lines of fetch.
 */

/** Prints instead of sending. The default, deliberately. */
export class ConsoleTransport {
  constructor(stream = process.stdout) {
    this.stream = stream;
    this.count = 0;
  }

  async send(message) {
    this.count += 1;
    this.stream.write(
      [
        "",
        "─".repeat(72),
        `To:      ${message.to}`,
        `Subject: ${message.subject}`,
        "─".repeat(72),
        message.text,
        "",
      ].join("\n"),
    );
    return { id: `console_${this.count}` };
  }
}

export class ResendTransport {
  constructor({ apiKey, from, replyTo }) {
    if (!apiKey) throw new Error("RESEND_API_KEY is required when OUTREACH_TRANSPORT=resend.");
    this.apiKey = apiKey;
    this.from = from;
    this.replyTo = replyTo;
  }

  async send(message) {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        reply_to: this.replyTo,
        subject: message.subject,
        text: message.text,
        html: message.html,
        // A one-click opt-out header, so a recipient's mail client can unsubscribe
        // them without their having to find the line at the bottom.
        headers: { "List-Unsubscribe": `<mailto:${this.replyTo}?subject=unsubscribe>` },
      }),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`Resend refused the message (${response.status}): ${detail.slice(0, 200)}`);
    }
    const body = await response.json();
    return { id: body.id ?? "resend" };
  }
}

export function transportFor(config, sender) {
  return config === "resend"
    ? new ResendTransport({
        apiKey: process.env["RESEND_API_KEY"],
        from: `${sender.name} <${sender.from}>`,
        replyTo: sender.replyTo,
      })
    : new ConsoleTransport();
}
