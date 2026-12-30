/**
 * Adam, the working part.
 *
 * The categories, the upload limit and the four outcomes are all read from
 * /v1/adam/capabilities rather than written here, so this interface cannot
 * advertise a modality the detector does not have. When the backend says
 * video is not built, the video button is disabled and carries the backend's
 * own reason — not a marketing phrase.
 *
 * The one rule the result rendering keeps: no outcome is ever presented as
 * "authentic". The API does not return such an outcome and this file does not
 * invent one. "No indicators found" is rendered with the sentence that says
 * it is not a clean bill of health, because that is the outcome most likely
 * to be misread.
 */
(function () {
  "use strict";

  var API = window.HarmonyAPI;
  var conn = document.getElementById("adam-conn");
  var cats = document.getElementById("adam-cats");
  var fileInput = document.getElementById("adam-file");
  var fileLabel = document.getElementById("adam-filename");
  var go = document.getElementById("adam-go");
  var out = document.getElementById("adam-out");
  var history = document.getElementById("adam-history");
  var claimBox = document.getElementById("adam-claim");
  var urlBox = document.getElementById("adam-url");
  var whyDisabled = document.getElementById("adam-why-disabled");
  var inputPanes = document.querySelectorAll("[data-input]");
  if (!API || !cats) return;

  /* The panel fills a laptop screen, so without this the answer lands below
     the fold and pressing "Check it" looks as if it did nothing. */
  function showOut() {
    var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    out.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
  }

  var picked = "image";

  /** The typed statement, trimmed. Empty string when there is nothing to check. */
  function claimText() {
    return claimBox ? claimBox.value.trim() : "";
  }
  var chosenFile = null;
  /* Module scope, not inside the capabilities callback: the file-input
     handler below reads it too, and a `var` in the callback left it
     undefined there. */
  var byKind = {};

  function esc(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function failure(err, what) {
    return '<div class="hv-note hv-note--fail"><strong>' + esc(what) + "</strong> " +
      esc(err && err.message ? err.message : "The request did not complete.") + "</div>";
  }

  /** Rounding to KB turned a 191-byte file into "0 KB". */
  function readableSize(bytes) {
    if (bytes < 1024) return bytes + " bytes";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  var ICONS = {
    image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 17 5-5 4 4 3-2 4 4"/></svg>',
    video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="5" width="13" height="14" rx="3"/><path d="m16 11 5-3v8l-5-3z"/></svg>',
    audio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 11v2M8 8v8M12 5v14M16 8v8M20 11v2"/></svg>',
    statement: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 6h16M4 11h16M4 16h9"/></svg>',
  };
  var LABELS = { image: "Image", video: "Video", audio: "Audio", statement: "Statement" };

  /* The file prompt is derived from the media types the API says it accepts,
     so it cannot drift from the backend the way a hardcoded one did: every
     category used to read "Choose an image to verify", and the picker only
     offered images, whichever category was selected. */
  var EXT = {
    "image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WebP",
    "video/mp4": "MP4", "video/quicktime": "MOV", "video/webm": "WebM",
    "video/x-matroska": "MKV",
    "audio/mpeg": "MP3", "audio/wav": "WAV", "audio/x-wav": "WAV",
    "audio/mp4": "M4A", "audio/ogg": "OGG", "audio/flac": "FLAC",
  };

  function filePrompt(kind, types) {
    var names = [];
    (types || []).forEach(function (t) {
      var n = EXT[t];
      if (n && names.indexOf(n) === -1) names.push(n);
    });
    var noun = kind === "audio" ? "audio file" : (LABELS[kind] || kind).toLowerCase();
    var article = "aeiou".indexOf(noun.charAt(0)) === -1 ? "a " : "an ";
    if (names.length === 0) return "Choose " + article + noun + " to check";
    var last = names.pop();
    var list = names.length ? names.join(", ") + " or " + last : last;
    return "Choose " + article + noun + " to check: " + list;
  }

  /* --------------------------------------------------- what Adam can do */

  API.adam.capabilities().then(function (c) {
    conn.textContent = "Files up to " + Math.round((c.maxUploadBytes || 0) / (1024 * 1024)) + " MB.";
    conn.title = "Detector " + (c.detectorVersion || "unknown");

    cats.innerHTML = (c.modalities || []).map(function (m) {
      var on = m.supported;
      return '<button class="hv-cat" type="button" data-kind="' + esc(m.kind) + '"' +
        ' aria-pressed="' + (on && m.kind === picked ? "true" : "false") + '"' +
        ' title="' + esc(m.note) + '">' +
        (ICONS[m.kind] || "") +
        "<span>" + esc(LABELS[m.kind] || m.kind) + "</span>" +
        "<small>" + (on ? "Available" : "Not built yet") + "</small></button>";
    }).join("");

    byKind = {};
    (c.modalities || []).forEach(function (m) { byKind[m.kind] = m; });

    /**
     * Shows the input the chosen category actually takes, and decides whether
     * Verify can do anything.
     *
     * A category with no detector keeps its own input visible and its button
     * off, with the backend's reason printed underneath. The alternative —
     * letting the button run and returning something — is the one thing this
     * product must never do.
     */
    function selectKind(kind) {
      picked = kind;
      cats.querySelectorAll("[data-kind]").forEach(function (o) {
        o.setAttribute("aria-pressed", o.getAttribute("data-kind") === kind ? "true" : "false");
      });

      var wantsText = kind === "statement";
      inputPanes.forEach(function (pane) {
        pane.hidden = pane.getAttribute("data-input") !== (wantsText ? "text" : "file");
      });

      var m = byKind[kind] || {};
      var supported = !!m.supported;

      if (!wantsText) {
        // A file chosen for one category must not survive a switch to
        // another: picking an image, then selecting Video, then verifying
        // would have submitted the image as a video.
        chosenFile = null;
        fileInput.value = "";
        fileInput.accept = (m.acceptedMediaTypes || []).join(",");
        fileLabel.textContent = filePrompt(kind, m.acceptedMediaTypes);
      }

      if (!supported) {
        go.disabled = true;
        whyDisabled.style.display = "";
        whyDisabled.innerHTML = "<strong>" + esc(LABELS[kind] || kind) +
          " verification is not available yet.</strong> " + esc(m.note || "") +
          " Adam will not return a result it cannot support.";
      } else {
        whyDisabled.style.display = "none";
        whyDisabled.textContent = "";
        go.disabled = wantsText ? !claimText() : !chosenFile;
      }
      out.innerHTML = "";
    }

    cats.querySelectorAll("[data-kind]").forEach(function (b) {
      // Every category is selectable, including the unavailable ones: a
      // visitor should be able to see what Adam will and will not do without
      // having to read a paragraph first.
      b.disabled = false;
      b.addEventListener("click", function () { selectKind(b.getAttribute("data-kind")); });
    });

    if (claimBox) {
      claimBox.addEventListener("input", function () {
        if (picked === "statement" && byKind.statement && byKind.statement.supported) {
          go.disabled = !claimText();
        }
      });
    }

    selectKind(picked);

  }, function (err) {
    // "Unreachable" was wrong for a 401 and alarming on a public page. The
    // two cases are different and now say so.
    if (err && err.status === 401) {
      conn.textContent = "Sign in to verify content";
      cats.innerHTML = '<div class="hv-note" style="grid-column:1/-1">' +
        "Adam needs an account before it will read a file. " +
        '<a href="workspace.html">Sign in or create one</a>.</div>';
      return;
    }
    conn.textContent = "Adam is unreachable — " + (err && err.message ? err.message : "no response");
    cats.innerHTML = '<div class="hv-note hv-note--fail" style="grid-column:1/-1">' +
      "Adam's backend did not answer, so this panel has nothing real to show. It will not " +
      "pretend otherwise.</div>";
  });

  /* ------------------------------------------------------------ upload */

  fileInput.addEventListener("change", function () {
    chosenFile = fileInput.files && fileInput.files[0];
    if (!chosenFile) {
      fileLabel.textContent = filePrompt(picked, (byKind[picked] || {}).acceptedMediaTypes);
      go.disabled = true;
      return;
    }
    fileLabel.textContent = chosenFile.name + " · " + readableSize(chosenFile.size);
    go.disabled = false;
  });

  /** Statements go to their own endpoint and come back in their own vocabulary. */
  function runStatement() {
    var claim = claimText();
    if (!claim) return;
    go.disabled = true;
    out.innerHTML = '<p class="hv-eyebrow">Fetching the source\u2026</p>';
    showOut();
    API.adam.checkStatement(claim, urlBox ? urlBox.value.trim() : "").then(function (d) {
      go.disabled = false;
      renderStatement(d.statement, d.verification);
      loadHistory();
    }, function (err) {
      go.disabled = false;
      out.innerHTML = failure(err, "check this statement");
    });
  }

  go.addEventListener("click", function () {
    if (picked === "statement") return runStatement();
    if (!chosenFile) return;
    go.disabled = true;
    out.innerHTML = '<p class="hv-eyebrow">Checking the file…</p>';
    showOut();

    API.adam.verify(chosenFile, chosenFile.name).then(function (d) {
      go.disabled = false;
      render(d.verification);
      loadHistory();
    }, function (err) {
      go.disabled = false;
      out.innerHTML = err && err.status === 401
        ? '<div class="hv-note"><strong>Sign in first.</strong> ' +
          "Verifications belong to an organization, so Adam needs an account before it reads a " +
          'file. <a href="workspace.html">Sign in or create one</a>, then try again.</div>'
        : failure(err, "Adam could not verify this.");
    });
  });

  /* ------------------------------------------------------------ result */

  /*
   * NONE of Adam's four outcomes is a pass, and "no-indicators-found" least
   * of all. It used to render green, and a green chip is read as "this is
   * fine" however carefully the sentence underneath is worded — colour is
   * read first and it overrides prose. A founder testing the product with
   * images she had generated herself was told, in effect, that they were
   * genuine. They carried no markers because everything that passes through a
   * platform is stripped of metadata, which is the commonest case and not a
   * clean bill of health.
   *
   * Green is now reserved for a statement being SUPPORTED by evidence, which
   * is a claim about evidence rather than about a file.
   */
  /**
   * A locator rendered as a link when, and only when, it is an http(s) URL.
   *
   * Source discovery puts the page's address in `locator`, and an address
   * printed as grey text is an address nobody visits — which defeats the
   * point of finding it. Everything else (byte offsets, segment names) stays
   * plain text.
   *
   * Only http and https: a locator is content-derived, and rendering an
   * arbitrary scheme as a href is how javascript: gets into an anchor.
   * noopener/noreferrer because these pages are, by definition, not ours.
   */
  function locatorHtml(locator) {
    var raw = String(locator == null ? "" : locator);
    var url = null;
    try {
      var u = new URL(raw);
      if (u.protocol === "http:" || u.protocol === "https:") url = u.href;
    } catch (e) { url = null; }
    if (!url) return esc(raw);
    return '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(raw) + "</a>";
  }

  var BAND = {
    "evidence-of-generation": "fail",
    "possible-indicators": "warn",
    "no-indicators-found": "none",
    "insufficient-evidence": "none",
  };
  var HEADLINE = {
    "evidence-of-generation": "Evidence of generation",
    "possible-indicators": "Possible indicators",
    "no-indicators-found": "Nothing found. This is not a clean result",
    "insufficient-evidence": "Insufficient evidence",
  };

  /* "Probably not AI" is deliberately not green: it is an estimate, and it
     says nothing about editing or context. */
  var ANSWER_BAND = {
    "ai-generated": "fail",
    "partly-ai-generated": "fail",
    "likely-ai": "fail",
    "unclear": "warn",
    "probably-not-ai": "none",
    "cannot-tell": "none",
  };

  var CONF_WORD = { high: "High", moderate: "Moderate", low: "Low", none: "None" };

  /**
   * The result, kept short on purpose.
   *
   * A verdict, how much weight it carries, at most three findings, what it
   * does not establish — and everything else folded into a details element
   * for whoever wants it. The previous version printed the whole technical
   * record at once, which buried the one line most readers need.
   *
   * The confidence shown is the backend's, and it is a word rather than a
   * percentage. There is no measured accuracy rate for this detector, so a
   * number here would be invented, and it would be the number a reader
   * trusted most.
   */
  function render(v) {
    var sigs = v.signals || [];
    var conf = v.confidence || null;
    var ans = v.answer || null;
    var examined = sigs.some(function (sig) { return String(sig.code).indexOf("pixels.") === 0; });

    // Most informative first: a conclusive marker outranks a weak one, and a
    // finding pointing toward generation outranks one pointing away.
    var rank = { conclusive: 0, strong: 1, weak: 2, informational: 3 };
    var key = sigs.slice().sort(function (a, b) {
      if (a.direction !== b.direction) return a.direction === "toward" ? -1 : 1;
      return (rank[a.strength] === undefined ? 9 : rank[a.strength]) -
             (rank[b.strength] === undefined ? 9 : rank[b.strength]);
    }).slice(0, 3);

    out.innerHTML =
      '<div class="adam-result hv-enter">' +

        /* An image gets a plain answer first, because "is it AI?" is what was
           asked. The outcome chip stays for everything without one. */
        (ans
          ? '<p class="hv-eyebrow" style="margin:0">Is it AI?</p>' +
            '<h3 class="adam-answer adam-answer--' + (ANSWER_BAND[ans.key] || "none") + '">' + esc(ans.headline) + "</h3>" +
            '<p style="margin:.4rem 0 0">' + esc(ans.because) + "</p>" +
            (ans.reliability
              ? '<p style="margin:.35rem 0 0;font-size:.875rem;color:var(--hv-ink-2)">' + esc(ans.reliability) + "</p>"
              : "")
          : '<span class="hv-status hv-status--' + (BAND[v.outcome] || "none") + '">' +
            esc(HEADLINE[v.outcome] || v.outcome) + "</span>") +

        /* Directly under the answer, because this is the sentence that stops
           "nothing found" being read as "genuine". */
        (v.outcome === "no-indicators-found" && !examined
          ? '<div class="hv-note hv-note--fail" style="margin-top:.75rem">' +
              "<strong>This does not mean the content is genuine.</strong> Adam could only read what " +
              "the file says about itself, and it says nothing. That is normal for anything " +
              "screenshotted, re-saved or posted online." +
              (v.kind === "image" ? " The picture itself was not examined." : "") +
            "</div>"
          : "") +

        (conf
          ? '<p style="margin:.75rem 0 0;font-size:.875rem">' +
              "<strong>Confidence: " + esc(CONF_WORD[conf.level] || conf.level) + "</strong> " +
              '<span style="color:var(--hv-ink-2)">' + esc(conf.basis) + "</span></p>" +
            '<p style="margin:.35rem 0 0;font-size:.875rem;color:var(--hv-ink-2)">' +
              "Confidence is how much weight this answer carries. It is not an accuracy rate.</p>"
          : "") +

        '<p style="margin:.8rem 0 0;font-size:.9375rem;line-height:1.55">' + esc(v.summary) + "</p>" +

        (key.length
          ? '<h3 style="margin:1.1rem 0 .5rem;font-size:.9375rem">Key findings</h3>' +
            '<ul class="hv-rows">' + key.map(function (sig) {
              var band = sig.direction === "toward" ? (sig.strength === "conclusive" ? "fail" : "warn")
                : sig.direction === "away" ? "pass" : "none";
              return '<li class="hv-row">' +
                '<span class="hv-status hv-status--' + band + '">' + esc(sig.strength) + "</span>" +
                "<span><strong>" + esc(sig.summary) + "</strong><br>" +
                '<span style="font-size:.875rem;color:var(--hv-ink-2)">Read from ' + locatorHtml(sig.locator) +
                (sig.observed ? " · <code>" + esc(sig.observed) + "</code>" : "") + "</span></span></li>";
            }).join("") + "</ul>" +
            (sigs.length > key.length
              ? '<p style="margin:.5rem 0 0;font-size:.875rem;color:var(--hv-ink-2)">' +
                (sigs.length - key.length) + " further signal(s) in the technical detail below.</p>"
              : "")
          : '<p style="margin:.9rem 0 0;font-size:.875rem;color:var(--hv-ink-2)">No signals were found in the checks performed.</p>') +

        (v.limits && v.limits.length
          ? '<div class="hv-note"><strong>What this does not establish.</strong>' +
            '<ul style="margin:.4rem 0 0;padding-left:1.1rem">' +
            v.limits.map(function (l) { return "<li>" + esc(l) + "</li>"; }).join("") + "</ul></div>"
          : "") +

        '<details class="hv-details">' +
          "<summary>Technical detail</summary>" +

          (sigs.length > key.length
            ? '<h4 style="margin:.9rem 0 .4rem;font-size:.875rem">All signals</h4><ul class="hv-rows">' +
              sigs.slice(key.length).map(function (sig) {
                return '<li class="hv-row">' +
                  '<span class="hv-status hv-status--none">' + esc(sig.strength) + "</span>" +
                  "<span><strong>" + esc(sig.summary) + "</strong><br>" +
                  '<span style="font-size:.875rem;color:var(--hv-ink-2)">Read from ' + locatorHtml(sig.locator) +
                  (sig.observed ? " · <code>" + esc(sig.observed) + "</code>" : "") + "</span></span></li>";
              }).join("") + "</ul>"
            : "") +

          (v.notChecked && v.notChecked.length
            ? '<h4 style="margin:.9rem 0 .4rem;font-size:.875rem">What was not checked</h4>' +
              '<ul style="margin:0;padding-left:1.1rem;font-size:.875rem;color:var(--hv-ink-2)">' +
              v.notChecked.map(function (n) {
                return "<li><strong>" + esc(n.check) + ":</strong> " + esc(n.reason) + "</li>";
              }).join("") + "</ul>" : "") +

          '<dl class="hv-dl">' +
            "<dt>File</dt><dd>" + esc(v.submission.filename || "(unnamed)") + " · " +
              esc(String(v.submission.byteSize)) + " bytes" +
              (v.submission.pixelWidth ? " · " + v.submission.pixelWidth + "×" + v.submission.pixelHeight : "") + "</dd>" +
            "<dt>Digest</dt><dd><code style=\"font-size:.75rem;word-break:break-all\">" + esc(v.submission.sha256 || "—") + "</code></dd>" +
            "<dt>Stored</dt><dd>" + (v.submission.stored ? "Yes" : "No — the file was read and dropped; only this description was kept.") + "</dd>" +
            "<dt>Detector</dt><dd>" + esc(v.detectorVersion || "—") + "</dd>" +
            "<dt>Price recorded</dt><dd>" + (v.price.cents === 0 ? "$0.00 — no check ran, so nothing is chargeable"
              : "$" + (v.price.cents / 100).toFixed(2)) + " · payment " + esc(v.price.paymentState) + "</dd>" +
          "</dl>" +
        "</details>" +
      "</div>";

    mountChat(v.id);
  }

  var VERDICT_BAND = {
    supported: "pass",
    contradicted: "fail",
    misleading: "warn",
    unverified: "none",
  };
  var VERDICT_WORD = {
    supported: "Supported",
    contradicted: "Contradicted",
    misleading: "Misleading",
    unverified: "Unverified",
  };

  /**
   * A statement result.
   *
   * Same shape as the media result — verdict, confidence, findings, limits,
   * expandable detail — because a reader should not have to learn two
   * layouts. The source panel is the part that is specific to a statement:
   * whether it resolved, when it was published, who is accountable for it.
   */
  function renderStatement(st, verification) {
    var sigs = (verification && verification.signals) || [];
    var key = sigs.filter(function (x) { return x.strength !== "informational"; }).slice(0, 3);
    if (key.length === 0) key = sigs.slice(0, 2);
    var src = st.source;

    out.innerHTML =
      '<div class="adam-result hv-enter">' +
        '<span class="hv-status hv-status--' + (VERDICT_BAND[st.verdict] || "none") + '">' +
          esc(VERDICT_WORD[st.verdict] || st.verdict) + "</span>" +

        (st.confidence
          ? '<p style="margin:.75rem 0 0;font-size:.875rem"><strong>Confidence: ' +
              esc(st.confidence.level.charAt(0).toUpperCase() + st.confidence.level.slice(1)) +
              '</strong> <span style="color:var(--hv-ink-2)">' + esc(st.confidence.basis) + "</span></p>" +
            '<p style="margin:.35rem 0 0;font-size:.875rem;color:var(--hv-ink-2)">' +
              "Confidence is how much weight this verdict carries. It is not an accuracy rate." +
            "</p>"
          : "") +

        '<p style="margin:.8rem 0 0;font-size:.9375rem;line-height:1.55">' + esc(st.summary) + "</p>" +

        (src
          ? '<h3 style="margin:1.1rem 0 .5rem;font-size:.9375rem">The source</h3>' +
            '<dl class="hv-dl">' +
              "<dt>Resolved</dt><dd>" + (src.status ? "HTTP " + esc(String(src.status)) : "could not be reached") +
                (src.finalUrl ? ' \u00b7 <a href="' + esc(src.finalUrl) + '" rel="noopener nofollow">open</a>' : "") + "</dd>" +
              (src.title ? "<dt>Title</dt><dd>" + esc(src.title) + "</dd>" : "") +
              "<dt>Published</dt><dd>" + (src.publishedIso ? esc(src.publishedIso.slice(0, 10)) : "not declared on the page") + "</dd>" +
              "<dt>Author</dt><dd>" + (src.author ? esc(src.author) : "none named") + "</dd>" +
              "<dt>Accountability</dt><dd>" + esc(
                src.authority === "identifiable" ? "Someone is identifiable behind this page"
                : src.authority === "thin" ? "Thin \u2014 only one of author, publication or date is present"
                : "None \u2014 the page names nobody and carries no date"
              ) + "</dd>" +
            "</dl>"
          : '<p style="margin:.9rem 0 0;font-size:.875rem;color:var(--hv-ink-2)">No source was supplied with this statement.</p>') +

        (key.length
          ? '<h3 style="margin:1.1rem 0 .5rem;font-size:.9375rem">Key findings</h3><ul class="hv-rows">' +
            key.map(function (sig) {
              var band = sig.direction === "toward" ? (sig.strength === "conclusive" ? "fail" : "warn")
                : sig.direction === "away" ? "pass" : "none";
              return '<li class="hv-row">' +
                '<span class="hv-status hv-status--' + band + '">' + esc(sig.strength) + "</span>" +
                "<span><strong>" + esc(sig.summary) + "</strong></span></li>";
            }).join("") + "</ul>"
          : "") +

        (st.limits && st.limits.length
          ? '<div class="hv-note"><strong>What this does not establish.</strong>' +
            '<ul style="margin:.4rem 0 0;padding-left:1.1rem">' +
            st.limits.map(function (l) { return "<li>" + esc(l) + "</li>"; }).join("") + "</ul></div>"
          : "") +

        '<details class="hv-details"><summary>Technical detail</summary>' +
          (sigs.length
            ? '<ul class="hv-rows" style="margin-top:.6rem">' + sigs.map(function (sig) {
                return '<li class="hv-row">' +
                  '<span class="hv-status hv-status--none">' + esc(sig.strength) + "</span>" +
                  "<span><strong>" + esc(sig.summary) + "</strong><br>" +
                  '<span style="font-size:.875rem;color:var(--hv-ink-2)">' + locatorHtml(sig.locator) + "</span></span></li>";
              }).join("") + "</ul>"
            : "") +
          ((verification && verification.notChecked && verification.notChecked.length)
            ? '<h4 style="margin:.9rem 0 .4rem;font-size:.875rem">What was not checked</h4>' +
              '<ul style="margin:0;padding-left:1.1rem;font-size:.875rem;color:var(--hv-ink-2)">' +
              verification.notChecked.map(function (n) {
                return "<li><strong>" + esc(n.check) + ":</strong> " + esc(n.reason) + "</li>";
              }).join("") + "</ul>"
            : "") +
        "</details>" +
      "</div>";

    if (verification && verification.id) mountChat(verification.id);
  }

  /* -------------------------------------------------------------- chat */

  /**
   * Adam, in conversation about the result just shown.
   *
   * Grounded in one verification on purpose. A free-floating chat box would
   * have nothing behind it, and the backend refuses to answer without
   * findings — so an ungrounded panel could only ever produce an apology.
   *
   * It asks the backend whether a model is connected BEFORE drawing an input.
   * A box that accepts a question and then refuses it is worse than no box:
   * it teaches a reader the product is broken rather than that a key is
   * missing. The three states it can be in are the three the API reports.
   */
  function mountChat(verificationId) {
    if (!verificationId) return;

    var wrap = document.createElement("div");
    wrap.className = "adam-chat";
    out.appendChild(wrap);

    wrap.innerHTML =
      '<p class="hv-eyebrow adam-chat__title">Ask Adam about this</p>' +
      '<p class="adam-chat__status">Checking whether a model is connected\u2026</p>';

    var status = wrap.querySelector(".adam-chat__status");

    API.adam.explainAvailability().then(function (a) {
      if (!a.available) {
        // Says which of the two reasons it is, in the backend's own words,
        // rather than a generic "unavailable".
        status.className = "adam-chat__status adam-chat__status--off";
        status.textContent = a.reason ||
          "Adam cannot talk about this result yet.";
        return;
      }
      draw(a.usingOwnKey);
    }, function () {
      status.className = "adam-chat__status adam-chat__status--off";
      status.textContent =
        "Adam could not be reached to check whether a model is connected.";
    });

    function draw(usingOwnKey) {
      var history = [];
      wrap.innerHTML =
        '<p class="hv-eyebrow adam-chat__title">Ask Adam about this</p>' +
        '<div class="adam-chat__log" role="log" aria-live="polite"></div>' +
        '<form class="adam-chat__form">' +
          '<label class="hv-sr" for="adam-ask">Your question about this result</label>' +
          '<input id="adam-ask" class="adam-chat__input" type="text" autocomplete="off"' +
            ' placeholder="Ask in your own words — \u201cwhat does this actually mean?\u201d">' +
          '<button class="hv-btn hv-btn--ink" type="submit">Ask</button>' +
        "</form>" +
        '<p class="adam-chat__foot">' +
          (usingOwnKey
            ? "Answers run on your organization\u2019s own provider key, billed to your account."
            : "Answers run on this deployment\u2019s model provider.") +
          " Adam can only describe what this verification found." +
        "</p>";

      var log = wrap.querySelector(".adam-chat__log");
      var form = wrap.querySelector(".adam-chat__form");
      var input = wrap.querySelector(".adam-chat__input");
      var send = wrap.querySelector("button[type=submit]");

      function bubble(role, text, pending) {
        var el = document.createElement("div");
        el.className = "adam-chat__msg adam-chat__msg--" + role +
          (pending ? " adam-chat__msg--pending" : "");
        el.textContent = text;
        log.appendChild(el);
        log.scrollTop = log.scrollHeight;
        return el;
      }

      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var question = (input.value || "").trim();
        if (!question) return;

        bubble("you", question, false);
        input.value = "";
        input.disabled = true;
        send.disabled = true;
        var waiting = bubble("adam", "Adam is reading the findings\u2026", true);

        API.adam.explain(verificationId, question, history).then(function (d) {
          waiting.classList.remove("adam-chat__msg--pending");
          waiting.textContent = d.reply;
          history.push({ role: "user", text: question });
          history.push({ role: "adam", text: d.reply });
          if (history.length > 20) history = history.slice(-20);
          input.disabled = false;
          send.disabled = false;
          input.focus();
        }, function (err) {
          waiting.classList.remove("adam-chat__msg--pending");
          waiting.classList.add("adam-chat__msg--failed");
          // The backend's own words: it distinguishes "no model connected"
          // from "your stored key will not open", and a reader can act on
          // the difference.
          waiting.textContent = (err && err.message) ||
            "Adam could not answer. Nothing was concluded from this.";
          input.disabled = false;
          send.disabled = false;
        });
      });
    }
  }

  /* ----------------------------------------------------------- history */

  function loadHistory() {
    API.adam.list({ limit: 20 }).then(function (d) {
      var rows = d.verifications || [];
      history.innerHTML = rows.length === 0
        ? '<p style="color:var(--hv-ink-2);margin:0">Nothing verified yet.</p>'
        : '<ul class="hv-rows">' + rows.map(function (v) {
            return '<li class="hv-row"><span class="hv-status hv-status--' + (BAND[v.outcome] || "none") + '">' +
              esc(HEADLINE[v.outcome] || v.status) + "</span><strong>" +
              esc(v.submission.filename || v.kind) + '</strong><span class="hv-row-end">' +
              esc(new Date(v.createdAt).toLocaleString()) + "</span></li>";
          }).join("") + "</ul>";
    }, function (err) {
      history.innerHTML = err && err.status === 401
        ? '<p style="color:var(--hv-ink-2);margin:0">Sign in to keep a verification history. ' +
          '<a href="workspace.html">Sign in</a>.</p>'
        : failure(err, "Could not load history.");
    });
  }
  loadHistory();

  /* No floating dock here. This page already carries the site's two
     assistant buttons, and the verification panel above is Adam's own
     interface — a third round button in the same corner is clutter. The
     workspace, which carries no chat widgets, keeps its Eve dock. */
})();
