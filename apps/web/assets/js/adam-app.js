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
  if (!API || !cats) return;

  var picked = "image";
  var chosenFile = null;

  function esc(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function failure(err, what) {
    return '<div class="hv-note hv-note--fail" style="margin-top:.9rem"><strong>' + esc(what) + "</strong> " +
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

  /* --------------------------------------------------- what Adam can do */

  API.adam.capabilities().then(function (c) {
    conn.textContent = "Adam connected · detector " + (c.detectorVersion || "unknown") +
      " · limit " + Math.round((c.maxUploadBytes || 0) / (1024 * 1024)) + " MB";

    cats.innerHTML = (c.modalities || []).map(function (m) {
      var on = m.supported;
      return '<button class="hv-cat" type="button" data-kind="' + esc(m.kind) + '"' +
        ' aria-pressed="' + (on && m.kind === picked ? "true" : "false") + '"' +
        (on ? "" : " disabled") +
        ' title="' + esc(m.note) + '">' +
        (ICONS[m.kind] || "") +
        "<span>" + esc(LABELS[m.kind] || m.kind) + "</span>" +
        "<small>" + (on ? "Available" : "Not built yet") + "</small></button>";
    }).join("");

    cats.querySelectorAll("[data-kind]").forEach(function (b) {
      b.addEventListener("click", function () {
        picked = b.getAttribute("data-kind");
        cats.querySelectorAll("[data-kind]").forEach(function (o) {
          o.setAttribute("aria-pressed", o === b ? "true" : "false");
        });
      });
    });

    // The backend's own reason for each unavailable modality, verbatim.
    var missing = (c.modalities || []).filter(function (m) { return !m.supported; });
    if (missing.length) {
      cats.insertAdjacentHTML("afterend",
        '<div class="hv-note" style="margin-top:.8rem"><strong>Not built yet, and why.</strong><br>' +
        missing.map(function (m) {
          return "<strong>" + esc(LABELS[m.kind] || m.kind) + ":</strong> " + esc(m.note);
        }).join("<br>") + "</div>");
    }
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
      fileLabel.textContent = "Choose an image to verify — JPEG, PNG or WebP";
      go.disabled = true;
      return;
    }
    fileLabel.textContent = chosenFile.name + " · " + readableSize(chosenFile.size);
    go.disabled = false;
  });

  go.addEventListener("click", function () {
    if (!chosenFile) return;
    go.disabled = true;
    out.innerHTML = '<p class="hv-eyebrow" style="margin-top:.9rem">Reading the file…</p>';

    API.adam.verify(chosenFile, chosenFile.name).then(function (d) {
      go.disabled = false;
      render(d.verification);
      loadHistory();
    }, function (err) {
      go.disabled = false;
      out.innerHTML = err && err.status === 401
        ? '<div class="hv-note" style="margin-top:.9rem"><strong>Sign in first.</strong> ' +
          "Verifications belong to an organization, so Adam needs an account before it reads a " +
          'file. <a href="workspace.html">Sign in or create one</a>, then try again.</div>'
        : failure(err, "Adam could not verify this.");
    });
  });

  /* ------------------------------------------------------------ result */

  var BAND = {
    "evidence-of-generation": "fail",
    "possible-indicators": "warn",
    "no-indicators-found": "pass",
    "insufficient-evidence": "none",
  };
  var HEADLINE = {
    "evidence-of-generation": "Evidence of generation",
    "possible-indicators": "Possible indicators",
    "no-indicators-found": "No indicators found",
    "insufficient-evidence": "Insufficient evidence",
  };

  function render(v) {
    var sigs = v.signals || [];
    out.innerHTML =
      '<div class="hv-panel hv-panel--quiet hv-enter" style="margin-top:1rem">' +
        '<span class="hv-status hv-status--' + (BAND[v.outcome] || "none") + '">' +
          esc(HEADLINE[v.outcome] || v.outcome) + "</span>" +
        '<p style="margin:.7rem 0 0;font-size:.9375rem;line-height:1.55">' + esc(v.summary) + "</p>" +

        (sigs.length
          ? '<h3 style="margin:1.1rem 0 .5rem;font-size:.9375rem">What was found, and where</h3>' +
            '<ul class="hv-rows">' + sigs.map(function (s) {
              var band = s.direction === "toward" ? (s.strength === "conclusive" ? "fail" : "warn")
                : s.direction === "away" ? "pass" : "none";
              return '<li class="hv-row" style="align-items:flex-start;border-radius:14px">' +
                '<span class="hv-status hv-status--' + band + '">' + esc(s.strength) + "</span>" +
                "<span><strong>" + esc(s.summary) + "</strong><br>" +
                '<span style="font-size:.8125rem;color:var(--hv-ink-2)">Read from ' + esc(s.locator) +
                (s.observed ? " · <code>" + esc(s.observed) + "</code>" : "") + "</span></span></li>";
            }).join("") + "</ul>"
          : '<p style="margin:.9rem 0 0;font-size:.875rem;color:var(--hv-ink-2)">No signals were found in the checks performed.</p>') +

        (v.notChecked && v.notChecked.length
          ? '<h3 style="margin:1.1rem 0 .5rem;font-size:.9375rem">What was not checked</h3>' +
            '<ul style="margin:0;padding-left:1.1rem;font-size:.875rem;color:var(--hv-ink-2)">' +
            v.notChecked.map(function (n) {
              return "<li><strong>" + esc(n.check) + ":</strong> " + esc(n.reason) + "</li>";
            }).join("") + "</ul>" : "") +

        (v.limits && v.limits.length
          ? '<div class="hv-note" style="margin-top:1rem"><strong>What this does not establish.</strong><ul style="margin:.4rem 0 0;padding-left:1.1rem">' +
            v.limits.map(function (l) { return "<li>" + esc(l) + "</li>"; }).join("") + "</ul></div>" : "") +

        '<dl class="hv-dl" style="margin-top:1rem">' +
          "<dt>File</dt><dd>" + esc(v.submission.filename || "(unnamed)") + " · " +
            esc(String(v.submission.byteSize)) + " bytes" +
            (v.submission.pixelWidth ? " · " + v.submission.pixelWidth + "×" + v.submission.pixelHeight : "") + "</dd>" +
          "<dt>Digest</dt><dd><code style=\"font-size:.75rem;word-break:break-all\">" + esc(v.submission.sha256 || "—") + "</code></dd>" +
          "<dt>Stored</dt><dd>" + (v.submission.stored ? "Yes" : "No — the file was read and dropped; only this description was kept.") + "</dd>" +
          "<dt>Detector</dt><dd>" + esc(v.detectorVersion || "—") + "</dd>" +
          "<dt>Price recorded</dt><dd>" + (v.price.cents === 0 ? "$0.00 — no check ran, so nothing is chargeable"
            : "$" + (v.price.cents / 100).toFixed(2)) + " · payment " + esc(v.price.paymentState) + "</dd>" +
        "</dl>" +
      "</div>";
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
