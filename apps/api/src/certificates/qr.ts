/**
 * The QR on a certificate.
 *
 * Encoded with a library rather than by hand, deliberately. A QR symbol needs
 * Reed-Solomon error correction, mask selection and format information, and a
 * hand-rolled one that is subtly wrong produces a picture that looks like a
 * QR code and does not scan — a failure nobody notices until a learner is
 * standing in front of an employer.
 *
 * The output is verified by DECODING IT BACK in the tests. Encoding alone
 * proves the function returned a matrix; decoding proves a scanner reads the
 * URL the credential actually points at.
 *
 * This is the only place the library is touched, and it takes our own URL as
 * input — not customer content — which is why a dependency is acceptable here
 * where the container parsers deliberately avoid one.
 */

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/*
 * Loaded at import, not on first use.
 *
 * A lazy require inside the function would make a missing or unresolvable
 * dependency surface at the worst possible moment: when a learner clicks
 * download, as a 500 on a public route, with nobody to report it. Loading it
 * here means a deployment that cannot draw a QR code fails its health check
 * and never goes live.
 */
const QRCode = require("qrcode") as {
  create(t: string, o: { errorCorrectionLevel: string }): { modules: { size: number; data: Uint8Array } };
};

export interface QrMatrix {
  readonly size: number;
  readonly dark: readonly boolean[];
}

/**
 * Error correction level M: about 15% recovery. Enough for a printed page
 * that may be creased or photographed at an angle, without the symbol growing
 * large enough to crowd the footer.
 */
export function encodeQr(text: string): QrMatrix {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "M" });
  return {
    size: modules.size,
    dark: Array.from(modules.data, (v: number) => v === 1),
  };
}
