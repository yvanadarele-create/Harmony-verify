/**
 * The public credential verification page.
 *
 * This is the one screen on the site a complete stranger uses: an employer
 * with a PDF in their hand and no reason to trust it. So it does three things
 * and refuses to do a fourth.
 *
 *   1. Reads the identifier from the URL (/credential/<id>), from ?id=, or
 *      from the box, and asks the API what the record says.
 *   2. Reports the status the API computed — valid, expired, revoked,
 *      suspended, or no such credential — in those words.
 *   3. Offers the certificate, but only when there is a valid record behind
 *      it.
 *
 * What it will not do is soften a bad answer. A revoked credential says
 * revoked, in the flagged colour, with the date it was issued still shown, so
 * the holder cannot claim the page was ambiguous. Nothing here is computed in
 * the browser: every word of the status comes from the API, because a status
 * a page can decide for itself is a status an attacker can decide for itself.
 */
(function () {
  "use strict";

  var API = window.HarmonyAPI;
  var form = document.getElementById("cred-form");
  var input = document.getElementById("cred-id");
  var slot = document.getElementById("cred-result");
  var errorSlot = document.querySelector('[data-error-for="cred-id"]');
  if (!form || !input || !slot) return;

  function esc(v) {
    return String(v === null || v === undefined ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /** Dates on this page are read by people in several countries. */
  function day(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
  }

  /**
   * How each status is shown.
   *
   * The wording is deliberately flat. "Valid" is not "verified ✓ authentic" —
   * this page reports a record, not a judgement about a person.
   */
  var STATUS = {
    valid: {
      chip: "chip--verified",
      label: "Valid",
      line: "This credential is on our register and is currently valid.",
    },
    expired: {
      chip: "chip--review",
      label: "Expired",
      line: "This credential was genuinely issued, and its validity period has since ended.",
    },
    revoked: {
      chip: "chip--flagged",
      label: "Revoked",
      line: "Harmony Verify has withdrawn this credential. It should not be relied on.",
    },
    suspended: {
      chip: "chip--flagged",
      label: "Suspended",
      line: "This credential is suspended pending review and should not be relied on for now.",
    },
  };

  function renderFound(d) {
    var c = d.credential;
    var s = STATUS[c.status] || {
      chip: "chip--review",
      label: c.status,
      line: "This credential has a status this page does not recognise. Treat it as unverified.",
    };
    var downloadable = c.status === "valid" || c.status === "expired";

    var rows = "";
    function row(label, value) {
      if (!value) return;
      rows += '<div class="sheet-row"><dt>' + esc(label) + "</dt><dd>" + esc(value) + "</dd></div>";
    }
    row("Issued to", c.recipientName);
    row("Programme", c.programmeName);
    // "foundation" is a key in the database; a person reads "Foundation".
    row("Level", c.level ? c.level.charAt(0).toUpperCase() + c.level.slice(1) : "");
    row("Issued", day(c.issuedAt));
    row("Expires", c.expiresAt ? day(c.expiresAt) : "Does not expire");
    /*
     * No score, and not by omission.
     *
     * The public lookup stopped returning one: a verifier needs to know the
     * credential is valid, not how well its holder did, and an examination
     * result is the holder's own record. They see theirs through their
     * account. This asked for a field that is deliberately absent, so it
     * rendered nothing — correct behaviour by accident, which is the kind
     * that stops being correct the day the field comes back.
     */
    row("Issued by", d.issuer);

    slot.innerHTML =
      '<div class="record" style="margin-top:30px">' +
        '<div class="record-bar">' +
          '<span class="chip ' + s.chip + '">' + esc(s.label) + "</span>" +
          '<span class="ref" style="text-transform:none">' + esc(c.publicId) + "</span>" +
        "</div>" +
        '<div class="record-body">' +
          "<p>" + esc(s.line) + "</p>" +
          '<dl class="sheet-rows" style="margin-top:18px">' + rows + "</dl>" +
          (downloadable
            ? '<p style="margin-top:22px"><a class="link-arrow" href="' +
              esc(API.credentials.certificateUrl(c.publicId)) +
              '">Download the certificate (PDF)</a></p>'
            : '<p class="form-note" style="margin-top:22px">No certificate is served for a ' +
              esc(s.label.toLowerCase()) + " credential.</p>") +
        "</div>" +
      "</div>";
  }

  function renderMessage(title, body, chip) {
    slot.innerHTML =
      '<div class="record" style="margin-top:30px">' +
        '<div class="record-bar"><span class="chip ' + chip + '">' + esc(title) + "</span></div>" +
        '<div class="record-body"><p>' + esc(body) + "</p></div>" +
      "</div>";
  }

  var busy = false;

  function check(publicId) {
    if (busy) return;
    if (errorSlot) errorSlot.textContent = "";
    var id = String(publicId || "").trim();
    if (!id) {
      if (errorSlot) errorSlot.textContent = "Enter the identifier printed on the certificate.";
      input.focus();
      return;
    }
    busy = true;
    renderMessage("Checking", "Looking up " + id + "…", "chip--review");

    API.credentials.verify(id).then(function (d) {
      busy = false;
      renderFound(d);
    }, function (err) {
      busy = false;
      if (err && err.status === 404) {
        renderMessage(
          "Not found",
          "No credential has that identifier. Check it against the certificate — it is 26 " +
          "characters and contains no letter i, l, o or u. If it is correct, the document is not " +
          "something Harmony Verify issued.",
          "chip--flagged",
        );
        return;
      }
      if (err && err.status === 429) {
        renderMessage("Too many checks", "Too many lookups from this address. Wait a minute and try again.", "chip--review");
        return;
      }
      renderMessage(
        "Could not check",
        (err && err.message) || "The verification service did not answer. Try again shortly.",
        "chip--review",
      );
    });
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    check(input.value);
  });

  /**
   * An identifier in the URL is checked on load, because that is the whole
   * point of the printed link: it has to work for someone who followed it
   * from a PDF and will not type anything.
   */
  function idFromUrl() {
    var m = window.location.pathname.match(/\/credential\/([^/?#]+)/);
    if (m) return decodeURIComponent(m[1]);
    var q = new URLSearchParams(window.location.search).get("id");
    return q ? q.trim() : "";
  }

  var initial = idFromUrl();
  if (initial) {
    // A page about one person's credential is not for search engines: it
    // names the holder. The bare lookup page stays indexable; this one does
    // not. (The server sends X-Robots-Tag too; this covers ?id= links.)
    var robots = document.querySelector('meta[name="robots"]');
    if (robots) robots.setAttribute("content", "noindex, nofollow");
    input.value = initial;
    check(initial);
  }
})();
