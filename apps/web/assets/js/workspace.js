/**
 * The Harmony Verify workspace.
 *
 * This is the product, not a page about the product. Every number on screen
 * comes from one of three real sources and nothing else:
 *
 *   * window.HarmonyPrices — generated from packages/pricing-engine.
 *   * window.HarmonyAgents — generated from the running agent registry.
 *   * HarmonyAPI          — the live backend, through the same-origin proxy.
 *
 * Three rules this file keeps, because breaking any of them would make the
 * interface a lie:
 *
 *   1. Nothing claims an evaluation has started until the API has accepted it
 *      and returned an id. Progress is read back from the API, never faked
 *      with a timer.
 *   2. No payment screen. Customer payment collection does not exist in the
 *      backend, so the quote says so plainly and the evaluation proceeds
 *      unpaid in this environment.
 *   3. If the backend cannot be reached, the interface says that, with the
 *      real error. It does not fall back to sample data.
 */
(function () {
  "use strict";

  var API = window.HarmonyAPI;
  var PRICES = window.HarmonyPrices;
  var DATA = window.HarmonyAgents;
  var panels = document.getElementById("panels");
  var conn = document.getElementById("conn");
  if (!panels || !API) return;

  var state = {
    principal: null,       // null until /v1/auth/me answers
    reachable: null,       // null unknown, true/false once /health/ready answers
    intake: {},
    step: 0,
    evaluationId: null,
  };

  /* ------------------------------------------------------------ helpers */

  function esc(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  var money = function (cents) {
    return "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  function el(html) {
    var d = document.createElement("div");
    d.innerHTML = html.trim();
    return d.firstElementChild;
  }
  function show(html) {
    panels.innerHTML = html;
    panels.firstElementChild && panels.firstElementChild.classList.add("hv-enter");
  }
  /** The only way a failure reaches the screen: with its real message. */
  function failure(err, what) {
    return '<div class="hv-note hv-note--fail"><strong>' + esc(what) + "</strong> " +
      esc(err && err.message ? err.message : "The request did not complete.") +
      (err && err.code ? ' <span class="hv-eyebrow" style="display:inline">(' + esc(err.code) + ")</span>" : "") +
      "</div>";
  }

  /* --------------------------------------------------------- the rail -- */

  var RAIL = ["workspace", "evaluations", "reports", "agents", "api", "provider", "usage", "settings"];

  function current() {
    var h = (location.hash || "#workspace").slice(1);
    return RAIL.indexOf(h) === -1 ? "workspace" : h;
  }

  function paintRail() {
    var now = current();
    Array.prototype.forEach.call(document.querySelectorAll("[data-rail]"), function (a) {
      if (a.getAttribute("data-rail") === now) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }

  window.addEventListener("hashchange", function () {
    paintRail();
    route();
  });

  /* The rail switches a view; it does not link to a fragment of this page,
     and writing it as anchors to ids that never exist in the HTML was a lie
     the site's own link checker caught. Buttons that set the hash keep the
     deep link (/workspace#agents still opens the agents view) without
     claiming a target that is not there. */
  document.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest("[data-rail]") : null;
    if (!b) return;
    e.preventDefault();
    var want = b.getAttribute("data-rail");
    if (current() === want) { paintRail(); route(); return; }
    location.hash = "#" + want;
  });

  /* ------------------------------------------------------------- boot -- */

  API.ready().then(function (d) {
    state.reachable = true;
    conn.textContent = "Backend connected · database " + (d && d.database ? d.database : "ok");
  }, function (err) {
    state.reachable = false;
    conn.textContent = "Backend unreachable — " + (err && err.message ? err.message : "no response");
  });

  API.me().then(function (d) {
    state.principal = d;
  }, function () {
    state.principal = null;   // Not an error: a signed-out visitor.
  }).then(function () {
    paintRail();
    route();
  });

  function route() {
    var where = current();
    if (!state.principal && where !== "agents") return renderSignIn(where);
    if (where === "workspace") return renderIntake();
    if (where === "evaluations") return renderEvaluations();
    if (where === "reports") return renderReports();
    if (where === "agents") return renderAgents();
    if (where === "api") return renderApi();
    if (where === "usage") return renderUsage();
    if (where === "provider") return renderProvider();
    if (where === "settings") return renderSettings();
  }

  /* -------------------------------------------------------- signed out - */

  function renderSignIn(where) {
    show(
      '<div class="hv-panel">' +
        '<p class="hv-eyebrow">Sign in</p>' +
        "<h1 style=\"margin:0 0 .4rem;font-size:1.5rem\">Your workspace needs an account</h1>" +
        '<p style="margin:0 0 1.2rem;color:var(--hv-ink-2);font-size:.9375rem">' +
          "Evaluations belong to an organization, and the API keeps one organization's work " +
          "invisible to every other. " + (where === "workspace" ? "" : "This section needs an account too.") +
          " <strong>Coming back? Sign in on the left.</strong>" +
        "</p>" +
        '<div class="hv-grid hv-grid--2">' +
          '<form id="signin" class="hv-panel hv-panel--quiet">' +
            "<h2 style=\"margin:0 0 .75rem;font-size:1rem\">Sign in</h2>" +
            '<label class="hv-eyebrow" for="si-email">Email</label>' +
            '<input class="hv-in" id="si-email" type="email" required autocomplete="email">' +
            '<label class="hv-eyebrow" for="si-pass" style="margin-top:.6rem;display:block">Password</label>' +
            '<input class="hv-in" id="si-pass" type="password" required autocomplete="current-password">' +
            '<button class="hv-btn hv-btn--ink" type="submit" style="margin-top:.9rem;width:100%">Sign in</button>' +
            '<div id="si-err"></div>' +
          "</form>" +
          '<form id="signup" class="hv-panel hv-panel--quiet">' +
            "<h2 style=\"margin:0 0 .75rem;font-size:1rem\">First time here? Create an organization</h2>" +
            '<p style="margin:-.4rem 0 .7rem;font-size:.8125rem;color:var(--hv-ink-3)">' +
              "Only if you have never signed up. If you already have an account, use " +
              "<strong>Sign in</strong> \u2014 creating a second organization would give you an " +
              "empty workspace and leave your existing work in the first one.</p>" +
            '<label class="hv-eyebrow" for="su-org">Organization name</label>' +
            '<input class="hv-in" id="su-org" required>' +
            '<label class="hv-eyebrow" for="su-email" style="margin-top:.6rem;display:block">Work email</label>' +
            '<input class="hv-in" id="su-email" type="email" required autocomplete="email">' +
            '<label class="hv-eyebrow" for="su-pass" style="margin-top:.6rem;display:block">Password (12+ characters)</label>' +
            '<input class="hv-in" id="su-pass" type="password" minlength="12" required autocomplete="new-password">' +
            '<button class="hv-btn hv-btn--gold" type="submit" style="margin-top:.9rem;width:100%">Create account</button>' +
            '<div id="su-err"></div>' +
          "</form>" +
        "</div>" +
      "</div>",
    );

    document.getElementById("signin").addEventListener("submit", function (e) {
      e.preventDefault();
      var box = document.getElementById("si-err");
      box.innerHTML = '<p class="hv-eyebrow">Signing in…</p>';
      API.signIn(document.getElementById("si-email").value, document.getElementById("si-pass").value)
        .then(function () { return API.me(); })
        .then(function (d) { state.principal = d; route(); },
              function (err) { box.innerHTML = failure(err, "Could not sign in."); });
    });

    document.getElementById("signup").addEventListener("submit", function (e) {
      e.preventDefault();
      var box = document.getElementById("su-err");
      var name = document.getElementById("su-org").value;
      box.innerHTML = '<p class="hv-eyebrow">Creating…</p>';
      API.register({
        organizationName: name,
        // No slug: the server derives one from the name, strips accents the
        // way a French or Ivorian name needs, and resolves a collision by
        // itself. This line used to send "clinique-m-dicale" for Clinique
        // Médicale, and handed the customer a 409 they could do nothing with.
        email: document.getElementById("su-email").value,
        fullName: null,
        password: document.getElementById("su-pass").value,
      }).then(function () { return API.me(); })
        .then(function (d) { state.principal = d; route(); },
              function (err) {
                if (err && err.status === 409 && /already has an account/i.test(err.message || "")) {
                  box.innerHTML = '<div class="hv-note" style="margin-top:.8rem">' +
                    "<strong>You already have an account.</strong> Use the Sign in form on the left " +
                    "with this email \u2014 your organization and all its work are still there.</div>";
                  var si = document.getElementById("si-email");
                  if (si) { si.value = document.getElementById("su-email").value; si.focus(); }
                  return;
                }
                box.innerHTML = failure(err, "Could not create the account.");
              });
    });
  }

  /* ------------------------------------------------------------ intake - */

  var SPECIALTIES = [
    ["general-medicine", "General medicine"], ["cardiology", "Cardiology"],
    ["oncology", "Oncology"], ["neurology", "Neurology"],
    ["radiology", "Radiology"], ["other", "Another area"],
  ];

  /* Five questions, because five is what the submission needs to be priced
     and scoped. Specialty, complexity and risk key the generated price
     table; count and review mode complete it. */
  var QUESTIONS = [
    {
      key: "what", eve: "What would you like to evaluate?",
      hint: "One line. The system under test and what it produces.",
      kind: "text", placeholder: "e.g. an oncology triage assistant's patient summaries",
    },
    {
      key: "specialty", eve: "Which clinical area is it working in?",
      hint: "This sets who reviews it and what it costs.",
      kind: "choice", options: SPECIALTIES,
    },
    {
      key: "output", eve: "Paste an output, or upload the document it is in.",
      hint: "Fictional or de-identified text only. Never paste real patient data.",
      kind: "long", placeholder: "Paste the AI-generated text here…", upload: true,
    },
    {
      key: "complexity", eve: "How complex is the judgement involved?",
      hint: "Low is routine documentation. High needs a specialist to read it closely.",
      kind: "choice", options: [["low", "Low — routine"], ["medium", "Medium"], ["high", "High — specialist"]],
    },
    {
      key: "risk", eve: "If it were wrong, how much harm could follow?",
      hint: "This drives the safety floor and whether two reviewers are required.",
      kind: "choice", options: [["low", "Low"], ["medium", "Medium"], ["high", "High — could affect care"]],
    },
    {
      key: "scale", eve: "How many outputs, and how many reviewers?",
      hint: "Two reviewers are recorded separately; nothing reconciles them.",
      kind: "scale",
    },
  ];

  function renderIntake() {
    state.step = 0;
    state.intake = {};
    state.evaluationId = null;
    show(
      '<div class="hv-panel" id="ask">' +
        '<div class="hv-eve">' +
          '<div class="hv-eve-head">' +
            '<span class="hv-eve-face">' + faceSvg() + "</span>" +
            "<div><p class=\"hv-eyebrow\" style=\"margin:0\">Eve · evaluation assistant</p>" +
            "<h1 style=\"margin:.1rem 0 0;font-size:1.5rem\">What would you like to evaluate?</h1></div>" +
          "</div>" +
        "</div>" +
        '<div id="thread" style="margin-top:1rem"></div>' +
      "</div>",
    );
    ask();
  }

  function faceSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<rect x="4" y="7" width="16" height="12" rx="6" fill="rgba(255,255,255,.18)"/>' +
      '<circle cx="9.5" cy="13" r="1.9" fill="#BFE0FF"/><circle cx="14.5" cy="13" r="1.9" fill="#BFE0FF"/>' +
      '<path d="M12 3v3" stroke="#BFE0FF" stroke-width="1.6" stroke-linecap="round"/>' +
      '<circle cx="12" cy="2.5" r="1.3" fill="#BFE0FF"/></svg>';
  }

  function ask() {
    var thread = document.getElementById("thread");
    var q = QUESTIONS[state.step];
    if (!q) return quote();

    var body = "";
    if (q.kind === "text" || q.kind === "long") {
      body = '<div class="hv-field"><' + (q.kind === "long" ? 'textarea rows="4"' : 'input type="text"') +
        ' id="ans-' + state.step + '" placeholder="' + esc(q.placeholder || "") + '"></' +
        (q.kind === "long" ? "textarea" : "input") +
        '><button class="hv-send" id="go-' + state.step + '" type="button" aria-label="Continue">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M5 12h13M13 6l6 6-6 6"/></svg></button></div>';
      if (q.upload) body += uploaderHtml();
    } else if (q.kind === "choice") {
      body = '<div class="hv-grid hv-grid--3" role="group">' + q.options.map(function (o) {
        return '<button class="hv-card" type="button" data-pick="' + esc(o[0]) + '">' +
          '<span class="hv-card-body"><span class="hv-card-title">' + esc(o[1]) + "</span></span></button>";
      }).join("") + "</div>";
    } else {
      body =
        '<div class="hv-grid hv-grid--2">' +
          '<label class="hv-panel hv-panel--quiet"><span class="hv-eyebrow">Number of outputs</span>' +
            '<input class="hv-in" id="count" type="number" min="1" max="50" value="' +
              (state.intake.documentOutputs ? state.intake.documentOutputs.length : 10) + '"></label>' +
          '<label class="hv-panel hv-panel--quiet"><span class="hv-eyebrow">Reviewers</span>' +
            '<select class="hv-in" id="mode"><option value="single">One reviewer</option>' +
            '<option value="double">Two reviewers</option></select></label>' +
        "</div>" +
        '<button class="hv-btn hv-btn--gold" id="go-' + state.step + '" type="button" style="margin-top:.8rem">Price it</button>';
    }

    thread.insertAdjacentHTML("beforeend",
      '<div class="hv-detail hv-enter" style="margin-top:.75rem">' +
        '<p style="margin:0 0 .15rem;font-weight:600">' + esc(q.eve) + "</p>" +
        '<p style="margin:0 0 .75rem;color:var(--hv-ink-2);font-size:.8125rem">' + esc(q.hint) + "</p>" +
        body +
      "</div>");

    // Scoped to the block just added, so an earlier step's disabled controls
    // can never be the ones wired up.
    var last = thread.lastElementChild;
    var go = last.querySelector(".hv-send, .hv-btn");
    var ans = last.querySelector("input[type=text], textarea");
    if (ans) ans.focus();
    if (q.upload) mountUploader(last, ans);

    /**
     * An answered question collapses to the answer.
     *
     * Disabling the controls and leaving them on screen was the obvious
     * thing and it was wrong twice over: the thread turns into a wall of
     * dead buttons, and two steps offer the same choices — complexity and
     * risk are both low/medium/high — so a stale "high" sits above the live
     * one and anything selecting by value gets the dead one. Removing them
     * keeps the thread readable and leaves exactly one live control.
     */
    function accept(value, label) {
      if (!value) return;
      state.intake[q.key] = value;
      last.querySelectorAll(".hv-field, .hv-grid, .hv-btn").forEach(function (n) { n.remove(); });
      // The uploader is a panel rather than a field, so the line above does
      // not reach it: without this it stays behind with a live file input and
      // live-looking checkboxes that no longer change what is submitted,
      // which is the stale-control trap this function exists to avoid.
      var up = last.querySelector("#doc-up");
      if (up) up.remove();
      last.insertAdjacentHTML("beforeend",
        '<p style="margin:.4rem 0 0;font-size:.875rem"><strong>You:</strong> ' + esc(label || value) + "</p>");
      var kept = state.intake.documentOutputs;
      if (up && kept && kept.length) {
        last.insertAdjacentHTML("beforeend",
          '<p style="margin:.3rem 0 0;font-size:.8125rem;color:var(--hv-ink-2)">' +
            kept.length + (kept.length === 1 ? " passage" : " passages") + " read from " +
            esc(state.intake.documentName || "a document") + ", each submitted as its own output.</p>");
      }
      state.step += 1;
      ask();
    }

    if (go && ans) {
      go.addEventListener("click", function () { accept(ans.value.trim()); });
      ans.addEventListener("keydown", function (e) {
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); accept(ans.value.trim()); }
      });
    }
    last.querySelectorAll("[data-pick]").forEach(function (b) {
      b.addEventListener("click", function () {
        accept(b.getAttribute("data-pick"), b.textContent.trim());
      });
    });
    if (q.kind === "scale" && go) {
      go.addEventListener("click", function () {
        state.intake.count = Math.max(1, Math.min(50, parseInt(last.querySelector("#count").value, 10) || 1));
        state.intake.mode = last.querySelector("#mode").value;
        accept(state.intake.mode, state.intake.count + " output(s), " +
          (state.intake.mode === "double" ? "two reviewers" : "one reviewer"));
      });
    }
  }

  /* ------------------------------------------------------------- quote - */

  function quote() {
    var i = state.intake;
    var key = [i.specialty, i.complexity, i.risk, i.mode].join("|");
    var entry = PRICES && PRICES.perReview ? PRICES.perReview[key] : null;
    var thread = document.getElementById("thread");

    if (!entry) {
      thread.insertAdjacentHTML("beforeend",
        '<div class="hv-note hv-note--warn" style="margin-top:.75rem">I do not have a published price for ' +
        "that combination, so I am not going to invent one. " +
        '<a href="contact.html">Send us the details</a> and we will price it properly.</div>');
      return;
    }

    // The exact formula the pricing engine uses; the batch discount applies
    // from the second output onward.
    var count = i.count || 1;
    var total = count > 1 ? Math.round(entry.price * count * PRICES.batchDiscount) : entry.price;
    state.quote = { total: total, sla: entry.sla, unit: entry.price, count: count };

    thread.insertAdjacentHTML("beforeend",
      '<div class="hv-panel hv-panel--quiet hv-enter" style="margin-top:.9rem">' +
        '<p class="hv-eyebrow">Your quote — from the pricing engine, not an estimate</p>' +
        '<dl class="hv-dl">' +
          "<dt>Scope</dt><dd>" + esc(i.what) + "</dd>" +
          "<dt>Area</dt><dd>" + esc(label(SPECIALTIES, i.specialty)) + "</dd>" +
          "<dt>Complexity</dt><dd>" + esc(i.complexity) + "</dd>" +
          "<dt>Risk</dt><dd>" + esc(i.risk) + "</dd>" +
          "<dt>Outputs</dt><dd>" + count + (count > 1 ? " (batch rate applied)" : "") + "</dd>" +
          "<dt>Review</dt><dd>" + (i.mode === "double" ? "Two reviewers" : "One reviewer") + "</dd>" +
          "<dt>Turnaround</dt><dd>Target " + entry.sla + " hours</dd>" +
        "</dl>" +
        '<p style="margin:.9rem 0 0;font-size:1.5rem;font-weight:600">' + money(total) +
          ' <span style="font-size:.8125rem;font-weight:400;color:var(--hv-ink-2)">USD · fixed for this scope</span></p>' +
        '<div class="hv-note hv-note--warn" style="margin-top:.9rem"><strong>Payment is not collected.</strong> ' +
          "Customer payment collection is not built in the backend, so this is a quote and not a checkout. " +
          "Approving it submits the evaluation and charges nothing.</div>" +
        '<div style="display:flex;gap:.5rem;flex-wrap:wrap;margin-top:.9rem">' +
          '<button class="hv-btn hv-btn--gold" id="approve" type="button">Approve and submit</button>' +
          '<button class="hv-btn hv-btn--quiet" id="restart" type="button">Start again</button>' +
        "</div>" +
        '<div id="submit-out"></div>' +
      "</div>");

    document.getElementById("restart").addEventListener("click", renderIntake);
    document.getElementById("approve").addEventListener("click", submit);
  }

  /** "clinical-accuracy" and "submittedToday" are slugs; people read prose. */
  function humanise(key) {
    var t = String(key || "")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[-_]+/g, " ")
      .toLowerCase()
      .trim();
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  /** An ISO timestamp in a dashboard row is a date nobody reads. */
  function pretty(v) {
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
      var d = new Date(v);
      if (!isNaN(d.getTime())) return d.toLocaleString();
    }
    if (typeof v === "boolean") return v ? "Yes" : "No";
    return String(v);
  }

  function label(pairs, value) {
    for (var n = 0; n < pairs.length; n += 1) if (pairs[n][0] === value) return pairs[n][1];
    return value;
  }


  /* -------------------------------------------------- document upload - */

  /**
   * Reading outputs out of a Word file or a PDF.
   *
   * Clinical AI outputs live in a discharge summary or an exported report,
   * not in a textarea, and retyping them is the hour of clerical work that
   * stops an evaluation happening at all.
   *
   * EXTRACTION IS SHOWN BEFORE IT IS USED, which is the whole reason the API
   * keeps it as a separate call. Reading a document is lossy: a table becomes
   * prose, a two-column PDF interleaves, a heading arrives as a paragraph. So
   * what was read is put on screen to be checked and trimmed. Filling the box
   * silently would mean discovering the mangling in the report.
   */
  function uploaderHtml() {
    return '<div class="hv-panel hv-panel--quiet" id="doc-up" style="margin-top:.6rem">' +
      '<p class="hv-eyebrow" style="margin:0 0 .35rem">Or read them out of a document</p>' +
      '<p id="doc-formats" style="margin:0 0 .5rem;color:var(--hv-ink-2);font-size:.8125rem">Checking what this server can read…</p>' +
      '<input class="hv-in" id="doc-file" type="file" disabled>' +
      '<div id="doc-out"></div>' +
    "</div>";
  }

  function mountUploader(scope, textarea) {
    var box = scope.querySelector("#doc-up");
    if (!box) return;
    var input = box.querySelector("#doc-file");
    var note = box.querySelector("#doc-formats");
    var out = box.querySelector("#doc-out");

    // Ask what the server can actually read before offering it. PDF needs a
    // binary the deployment may not have; Word needs nothing.
    API.documents.availability().then(function (d) {
      var f = (d && d.formats) || {};
      var accept = [".txt", ".md"];
      var names = [];
      if (f.word) { accept.push(".docx"); names.push("Word (.docx)"); }
      if (f.pdf) { accept.push(".pdf"); names.push("PDF"); }
      names.push("plain text");
      input.accept = accept.join(",");
      input.disabled = false;
      note.textContent = "This server can read " + names.join(", ") + ". Up to " +
        Math.round((d.maxBytes || 0) / (1024 * 1024)) + " MB. Nothing is stored.";
      if (!f.pdf && d.reason) {
        note.textContent += " " + d.reason;
      }
    }, function (err) {
      // Never silently offer a picker whose upload will fail.
      note.textContent = "Could not check which formats this server reads (" +
        (err && err.message ? err.message : "the request failed") + "), so upload is not offered. Paste the text instead.";
    });

    input.addEventListener("change", function () {
      var file = input.files && input.files[0];
      if (!file) return;
      out.innerHTML = '<p class="hv-eyebrow" style="margin:.6rem 0 0">Reading ' + esc(file.name) + "…</p>";
      input.disabled = true;

      API.documents.extract(file, file.name).then(function (d) {
        input.disabled = false;
        renderExtracted(out, textarea, d, file.name);
      }, function (err) {
        input.disabled = false;
        out.innerHTML = '<div class="hv-note hv-note--warn" style="margin-top:.6rem">' +
          esc(documentError(err)) + "</div>";
      });
    });
  }

  /**
   * A failure that is the file's fault reads differently from one that is
   * ours, and conflating them makes someone re-export a perfectly good PDF
   * because a tool is missing on our side.
   */
  function documentError(err) {
    var status = err && err.status;
    if (status === 413) return "That file is larger than this server accepts. Split it, or paste the part you need.";
    if (status === 503) {
      return "This server cannot read that format right now — that is a fault on our side, not a problem with your file. " +
        (err.message || "");
    }
    if (status === 400) return err.message || "That file could not be read as a document.";
    return (err && err.message) || "The document could not be read.";
  }

  function renderExtracted(out, textarea, d, filename) {
    var paras = (d && d.paragraphs) || [];
    if (!paras.length) {
      out.innerHTML = '<div class="hv-note hv-note--warn" style="margin-top:.6rem">' +
        "No text was found in <strong>" + esc(filename) + "</strong>. A scanned PDF is an image of text, " +
        "not text, and this reads text — so a scan comes back empty rather than wrong.</div>";
      return;
    }

    state.intake.documentOutputs = paras.slice();
    state.intake.documentName = filename;
    var kind = d.kind ? String(d.kind).toUpperCase() : "document";

    out.innerHTML =
      '<div class="hv-note" style="margin:.6rem 0 .5rem"><strong>' + paras.length +
        (paras.length === 1 ? " passage" : " passages") + "</strong> read from " + esc(filename) +
        " (" + esc(kind) + ")." + (d.truncated ? " The document was longer than the limit and was cut short." : "") +
        " <strong>Check them below.</strong> Reading a document is lossy — tables become prose and " +
        "two-column pages interleave — so remove anything that came out wrong before submitting." +
      "</div>" +
      '<div id="doc-paras">' + paras.map(function (t, n) {
        return '<label class="hv-panel hv-panel--quiet" style="display:block;margin-bottom:.4rem">' +
          '<input type="checkbox" class="doc-pick" data-n="' + n + '" checked> ' +
          '<span class="hv-eyebrow">Passage ' + (n + 1) + "</span>" +
          '<span style="display:block;margin-top:.25rem;font-size:.8125rem;white-space:pre-wrap">' +
            esc(t.length > 600 ? t.slice(0, 600) + "…" : t) + "</span></label>";
      }).join("") + "</div>" +
      '<p id="doc-count" class="hv-eyebrow" style="margin:.4rem 0 .5rem"></p>' +
      '<button class="hv-btn hv-btn--gold" id="doc-use" type="button">Use the selected passages</button>';

    function selected() {
      return Array.prototype.slice.call(out.querySelectorAll(".doc-pick"))
        .filter(function (c) { return c.checked; })
        .map(function (c) { return paras[Number(c.getAttribute("data-n"))]; });
    }

    function refresh() {
      var n = selected().length;
      out.querySelector("#doc-count").textContent =
        n + (n === 1 ? " passage selected" : " passages selected") + ", each evaluated as its own output.";
      out.querySelector("#doc-use").disabled = n === 0;
    }

    out.addEventListener("change", function (e) {
      if (e.target && e.target.classList.contains("doc-pick")) refresh();
    });
    refresh();

    out.querySelector("#doc-use").addEventListener("click", function () {
      var chosen = selected();
      if (!chosen.length) return;
      state.intake.documentOutputs = chosen;
      // The textarea is what the scoping question reads, and it stays
      // editable: the customer can still correct what was extracted.
      textarea.value = chosen[0];
      textarea.focus();
      out.querySelector("#doc-count").textContent =
        chosen.length + (chosen.length === 1 ? " passage" : " passages") +
        " ready. Continue, and all of them are submitted as separate outputs.";
    });
  }

  /* ------------------------------------------------------------ submit - */

  /**
   * The outputs to submit.
   *
   * A document contributes every passage the customer kept, each as its own
   * output, because that is what reading the document was for. Without one
   * there is the single pasted output.
   *
   * The textarea stays authoritative for the FIRST output even when a
   * document was used, since it is editable and the customer may have
   * corrected what was extracted there. Ignoring that edit would quietly
   * submit text they had already fixed on screen.
   */
  function outputsFor(i) {
    var texts = i.documentOutputs && i.documentOutputs.length ? i.documentOutputs.slice() : [i.output];
    if (i.documentOutputs && i.documentOutputs.length && i.output) texts[0] = i.output;
    return texts
      .filter(function (t) { return typeof t === "string" && t.trim() !== ""; })
      .map(function (t) {
        return { prompt: null, output: t, selfReportedConfidence: null, expectedReference: null, groundTruthCorrect: null };
      });
  }

  function submit() {
    var out = document.getElementById("submit-out");
    var btn = document.getElementById("approve");
    btn.disabled = true;
    out.innerHTML = '<p class="hv-eyebrow" style="margin-top:.8rem">Submitting to the evaluation API…</p>';

    var i = state.intake;
    API.submitEvaluation({
      title: i.what.slice(0, 300),
      systemUnderTest: i.what.slice(0, 300),
      taskContext: "Clinical area: " + label(SPECIALTIES, i.specialty) +
        ". Complexity: " + i.complexity + ". Risk: " + i.risk +
        ". Submitted from the Harmony Verify workspace.",
      outputs: outputsFor(i),
      references: [],
      model: null,
      provider: null,
    }, "ws-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10))
      .then(function (d) {
        // Only now is it true that an evaluation exists.
        state.evaluationId = d.evaluation.id;
        out.innerHTML =
          '<div class="hv-note" style="margin-top:.8rem"><strong>Accepted.</strong> The API has the ' +
          "evaluation and the worker will pick it up. Id <code>" + esc(d.evaluation.id) + "</code>.</div>" +
          '<div id="progress" style="margin-top:.75rem"></div>';
        watch(d.evaluation.id);
      }, function (err) {
        btn.disabled = false;
        out.innerHTML = failure(err, "The evaluation was not accepted.");
      });
  }

  function watch(id) {
    var box = document.getElementById("progress");
    var stages = ["queued", "running", "completed"];

    function paint(status) {
      var at = stages.indexOf(status);
      box.innerHTML =
        '<ul class="hv-steps-rail">' + stages.map(function (s, n) {
          var st = n < at ? "done" : n === at ? "now" : "todo";
          return '<li><span class="hv-step-dot" data-state="' + st + '">' + (n + 1) +
            '</span><span class="hv-step-label">' + s + "</span></li>";
        }).join("") + "</ul>" +
        '<p class="hv-eyebrow" style="margin-top:.5rem">Status read from the API: ' + esc(status) + "</p>";
    }

    paint("queued");
    API.waitForEvaluation(id, paint).then(function (d) {
      var status = d.evaluation.status;
      if (status !== "completed") {
        box.insertAdjacentHTML("beforeend",
          '<div class="hv-note hv-note--warn" style="margin-top:.6rem">The evaluation is <strong>' +
          esc(status) + "</strong>" + (d.evaluation.failureReason ? ": " + esc(d.evaluation.failureReason) : "") +
          ". Nothing has been concluded from it.</div>");
        return;
      }
      return API.result(id).then(function (r) { renderResult(box, id, r.result); });
    }, function (err) {
      box.innerHTML = failure(err, "Lost contact while the evaluation was running.");
    });
  }

  /**
   * Says whether a model was consulted, in the panel, above the score.
   *
   * A reader takes the number first and the small print later, so a result
   * with nothing behind it has to interrupt rather than footnote. An unknown
   * value is reported as unknown rather than assumed benign: a result whose
   * provenance cannot be read is not a result that may be trusted.
   */
  function executionModeNote(mode) {
    if (mode === "real_provider") {
      return '<p class="hv-eyebrow" style="margin:0 0 .5rem;color:var(--hv-ink-2)">' +
        "A language model was consulted for the judgment dimensions.</p>";
    }
    if (mode === "deterministic") {
      return '<div class="hv-note" style="margin-bottom:.6rem"><strong>No model was consulted.</strong> ' +
        "Every dimension below was computed by rule.</div>";
    }
    if (mode === "mock") {
      return '<div class="hv-note hv-note--warn" style="margin-bottom:.6rem">' +
        "<strong>Not a real evaluation.</strong> No language model was consulted — this was produced " +
        "by the built-in simulator, which reacts to the text but has no clinical knowledge. " +
        "Do not rely on the score or findings below.</div>";
    }
    return '<div class="hv-note hv-note--warn" style="margin-bottom:.6rem">' +
      "<strong>Unknown provenance.</strong> This result does not record whether a model was " +
      "consulted, so it cannot be relied on.</div>";
  }

  function renderResult(box, id, result) {
    if (!result) {
      box.insertAdjacentHTML("beforeend", '<div class="hv-note">The evaluation finished with no result body.</div>');
      return;
    }
    var band = result.overallCalculable
      ? (result.overallScore >= 80 ? "pass" : result.overallScore >= 60 ? "warn" : "fail")
      : "none";

    box.insertAdjacentHTML("beforeend",
      '<div class="hv-panel hv-enter" style="margin-top:.9rem">' +
        '<p class="hv-eyebrow">Result — from the backend</p>' +
        // Whether a model was actually consulted, before any score is read.
        // The provider's name is not enough: a simulated provider can carry a
        // vendor's name, so `executionMode` is the field that cannot be
        // fooled. A simulated run has to say so above the number, not below.
        executionModeNote(result.executionMode) +
        '<p style="margin:0 0 .6rem;font-size:1.75rem;font-weight:600">' +
          (result.overallCalculable ? esc(String(result.overallScore)) + "<span style=\"font-size:1rem;font-weight:400\"> / 100</span>"
            : '<span style="font-size:1rem">No overall score</span>') +
          ' <span class="hv-status hv-status--' + band + '">' +
          (result.overallCalculable ? "scored" : "withheld") + "</span></p>" +
        (result.overallWithheldReason
          ? '<div class="hv-note" style="margin-bottom:.6rem">' + esc(result.overallWithheldReason) + "</div>" : "") +
        (result.requiresHumanReview
          ? '<div class="hv-note hv-note--warn" style="margin-bottom:.6rem"><strong>Human review required.</strong> ' +
            esc((result.humanReviewReasons || []).join(" ")) + "</div>" : "") +
        // The API calls the field `dimension`, and carries why a dimension
        // could not be measured. Showing the score without that reason was
        // the difference between "not measured" and "not measured, because…".
        (Array.isArray(result.dimensions) && result.dimensions.length
          ? '<ul class="hv-rows">' + result.dimensions.map(function (d) {
              var band = !d.measurable ? "none" : d.score >= 80 ? "pass" : d.score >= 60 ? "warn" : "fail";
              return '<li class="hv-row" style="align-items:flex-start;border-radius:14px">' +
                '<span class="hv-status hv-status--' + band + '">' +
                  (d.measurable ? esc(String(d.score)) : "n/a") + "</span>" +
                "<span><strong>" + esc(humanise(d.dimension)) + "</strong>" +
                '<span style="color:var(--hv-ink-3);font-size:.75rem"> · weight ' + esc(String(d.weight)) + "</span>" +
                (d.measurable
                  ? (d.rationale ? '<br><span style="font-size:.8125rem;color:var(--hv-ink-2)">' + esc(d.rationale) + "</span>" : "")
                  : '<br><span style="font-size:.8125rem;color:var(--hv-ink-2)">Not measured: ' +
                    esc(d.notMeasurableReason || "no reason recorded") + "</span>") +
                "</span></li>";
            }).join("") + "</ul>" : "") +
        '<div style="display:flex;gap:.5rem;flex-wrap:wrap;margin-top:.9rem">' +
          '<a class="hv-btn hv-btn--ink" href="' + esc(API.reportPdfUrl(id)) + '">Download the PDF report</a>' +
          '<a class="hv-btn hv-btn--quiet" href="#evaluations">All evaluations</a>' +
        "</div>" +
      "</div>");
  }

  /* ------------------------------------------------------- other panels */

  function renderEvaluations() {
    show('<div class="hv-panel"><p class="hv-eyebrow">Evaluations</p><p>Loading from the API…</p></div>');
    API.listEvaluations({ limit: 50 }).then(function (d) {
      var rows = d.evaluations || [];
      show('<div class="hv-panel"><p class="hv-eyebrow">Evaluations · ' + d.pagination.total + " total</p>" +
        (rows.length === 0
          ? '<p style="color:var(--hv-ink-2)">Nothing submitted yet. <a href="#workspace">Start one.</a></p>'
          : '<ul class="hv-rows">' + rows.map(function (e) {
              var band = e.status === "completed" ? "pass" : e.status === "failed" ? "fail"
                : e.status === "cancelled" ? "none" : "warn";
              return '<li class="hv-row"><strong>' + esc(e.title) + "</strong>" +
                '<span class="hv-status hv-status--' + band + '">' + esc(e.status) + "</span>" +
                '<span class="hv-row-end">' + esc(new Date(e.createdAt).toLocaleDateString()) + "</span></li>";
            }).join("") + "</ul>") +
        "</div>");
    }, function (err) { show('<div class="hv-panel">' + failure(err, "Could not list evaluations.") + "</div>"); });
  }

  function renderReports() {
    show('<div class="hv-panel"><p class="hv-eyebrow">Reports</p><p>Loading…</p></div>');
    API.listEvaluations({ limit: 50, status: "completed" }).then(function (d) {
      var rows = d.evaluations || [];
      show('<div class="hv-panel"><p class="hv-eyebrow">Reports</p>' +
        (rows.length === 0
          ? '<p style="color:var(--hv-ink-2)">A report appears here once an evaluation completes.</p>'
          : '<ul class="hv-rows">' + rows.map(function (e) {
              return '<li class="hv-row"><strong>' + esc(e.title) + "</strong>" +
                '<span class="hv-row-end"><a class="hv-btn hv-btn--quiet" style="min-height:2rem" href="' +
                esc(API.reportPdfUrl(e.id)) + '">PDF</a></span></li>';
            }).join("") + "</ul>") +
        "</div>");
    }, function (err) { show('<div class="hv-panel">' + failure(err, "Could not list reports.") + "</div>"); });
  }

  function renderUsage() {
    show('<div class="hv-panel"><p class="hv-eyebrow">Usage</p><p>Loading…</p></div>');
    API.usage().then(function (d) {
      var s = d.spendToday || {};
      var pct = s.limitMillicents ? Math.min(100, Math.round((s.usedMillicents / s.limitMillicents) * 100)) : 0;
      var ev = d.evaluations || {};
      show('<div class="hv-panel">' +
        '<p class="hv-eyebrow">Usage — this organization</p>' +
        "<h1 style=\"margin:0 0 1rem;font-size:1.35rem\">Spend today</h1>" +
        '<p style="margin:0 0 .4rem;font-size:1.5rem;font-weight:600">' + esc(s.used || "—") +
          ' <span style="font-size:.875rem;font-weight:400;color:var(--hv-ink-2)">of ' + esc(s.limit || "—") + "</span></p>" +
        '<div class="hv-meter"><span style="width:' + pct + '%"></span></div>' +
        '<p class="hv-eyebrow" style="margin-top:.5rem">' + esc(s.remaining || "—") + " remaining · ceiling set by " +
          esc(s.limitSource || "—") + " · resets at 00:00 UTC</p>" +
        (s.exhausted ? '<div class="hv-note hv-note--warn" style="margin-top:.8rem">The ceiling is reached. ' +
          "The next submission will be refused until the window resets.</div>" : "") +
        (Object.keys(ev).length
          ? '<h2 style="margin:1.4rem 0 .6rem;font-size:1rem">Evaluations</h2><ul class="hv-rows">' +
            Object.keys(ev).filter(function (k) { return typeof ev[k] !== "object"; }).map(function (k) {
              return '<li class="hv-row"><strong>' + esc(humanise(k)) + '</strong><span class="hv-row-end">' +
                esc(pretty(ev[k])) + "</span></li>";
            }).join("") + "</ul>" : "") +
        (d.note ? '<div class="hv-note" style="margin-top:1rem">' + esc(d.note) + "</div>" : "") +
        "</div>");
    }, function (err) { show('<div class="hv-panel">' + failure(err, "Could not read usage.") + "</div>"); });
  }

  function renderSettings() {
    show('<div class="hv-panel"><p class="hv-eyebrow">Settings</p><p>Loading…</p></div>');
    API.request("/v1/organization").then(function (d) {
      var o = d.organization || {};
      show('<div class="hv-panel"><p class="hv-eyebrow">Organization</p>' +
        '<dl class="hv-dl">' + Object.keys(o).filter(function (k) {
          return o[k] !== null && typeof o[k] !== "object";
        }).map(function (k) {
          return "<dt>" + esc(humanise(k)) + "</dt><dd>" + esc(pretty(o[k])) + "</dd>";
        }).join("") + "</dl>" +
        (d.note ? '<div class="hv-note" style="margin-top:1rem">' + esc(d.note) + "</div>" : "") +
        '<button class="hv-btn hv-btn--quiet" id="signout" style="margin-top:1rem">Sign out</button></div>');
      document.getElementById("signout").addEventListener("click", function () {
        API.signOut().then(function () { state.principal = null; location.hash = "#workspace"; route(); });
      });
    }, function (err) { show('<div class="hv-panel">' + failure(err, "Could not read the organization.") + "</div>"); });
  }

  /* --------------------------------------------- the customer's own key */

  /**
   * Connecting a model-provider key.
   *
   * Its own screen rather than a section of "API & integration", because the
   * two keys there are the opposite of this one and the documentation has to
   * spend a paragraph saying so. A key a customer uses to call US, and a key
   * WE use to call their model vendor, are not interchangeable, and putting
   * them side by side is how someone pastes the wrong one.
   *
   * The key is never read back from the server — no route returns it — so
   * this screen cannot show it either, and does not try. It is cleared from
   * the input the moment it is sent, so it does not sit in the DOM of a
   * logged-in browser waiting for someone to walk past.
   */
  /* Display names and model hints only. WHICH providers exist comes from the
     server's `supportedProviders`, so a provider added there appears here
     without a second edit — a hardcoded copy is exactly what went stale in
     the Adam file picker. */
  var PROVIDER_LABEL = { anthropic: "Anthropic", openai: "OpenAI" };
  var PROVIDER_HINT = { anthropic: "claude-opus-5", openai: "gpt-5" };

  function renderProvider() {
    show('<div class="hv-panel"><p class="hv-eyebrow">Model provider</p><p>Loading…</p></div>');

    API.providerCredentials().then(function (d) {
      draw(d.credentials || [], d.bringYourOwnKey, d.supportedProviders || ["anthropic", "openai"]);
    }, function (err) {
      // 503 means this deployment has no credential encryption key. That is a
      // state worth explaining rather than a failure: nothing the customer
      // did is wrong, and there is nothing for them to retry.
      if (err && err.status === 503) return draw([], "unavailable", []);
      show('<div class="hv-panel">' + failure(err, "Could not read the provider key.") + "</div>");
    });

    function draw(creds, availability, supported) {
      var off = availability === "unavailable";

      show('<div class="hv-panel">' +
        '<p class="hv-eyebrow">Model provider</p>' +
        '<h1 style="margin:0 0 .3rem;font-size:1.35rem">Run on your own account</h1>' +
        '<p style="margin:0 0 1rem;color:var(--hv-ink-2);font-size:.9375rem">' +
          "Harmony Verify\u2019s agents and Adam\u2019s explanations need a language model. " +
          "Connect your own Anthropic or OpenAI key and they run on your account, billed to " +
          "you, visible in your own console, and revocable by you without asking us.</p>" +

        '<div class="hv-note" style="margin-bottom:1rem">' +
          "<strong>This is not your Harmony Verify API key.</strong> That one is under " +
          '<a href="#api">API &amp; integration</a> and is how your systems call us. ' +
          "This one is how we call your model vendor. They are not interchangeable.</div>" +

        (off
          ? '<div class="hv-note hv-note--fail">' +
              "<strong>Not available on this deployment.</strong> No credential encryption key " +
              "is configured, so a key stored here could not be sealed. Rather than write it " +
              "somewhere readable, this is switched off. Nothing is wrong with your account.</div>"
          : "") +

        (creds.length
          ? '<ul class="hv-rows" style="margin-top:.5rem">' + creds.map(function (c) {
              return '<li class="hv-row"><strong>' + esc(labelFor(c.provider)) + "</strong> " +
                '<span style="color:var(--hv-ink-2)">' + esc(c.model) + "</span>" +
                '<span class="hv-row-end">' +
                  "\u2022\u2022\u2022\u2022" + esc(c.lastFour || "") + " \u00b7 " +
                  (c.lastUsedAt ? "last used " + esc(shortDate(c.lastUsedAt)) : "never used") +
                  ' <button class="hv-btn hv-btn--quiet" type="button" data-drop="' +
                    esc(c.provider) + '" style="min-height:2rem;padding:0 .8rem;margin-left:.6rem">Remove</button>' +
                "</span></li>";
            }).join("") + "</ul>"
          : (off ? "" : '<p style="margin:.5rem 0 0;color:var(--hv-ink-2)">No provider key connected yet.</p>')) +

        (off ? "" :
          '<div id="pc-out"></div>' +
          '<form id="pc-form" style="margin-top:1.1rem;display:grid;gap:.6rem;max-width:30rem">' +
            '<label class="hv-eyebrow" for="pc-provider">Provider</label>' +
            '<select id="pc-provider" class="adam-chat__input" style="border-radius:12px">' +
              supported.map(function (id) {
                return '<option value="' + esc(id) + '">' + esc(labelFor(id)) + "</option>";
              }).join("") +
            "</select>" +
            '<label class="hv-eyebrow" for="pc-model">Model</label>' +
            '<input id="pc-model" class="adam-chat__input" style="border-radius:12px" type="text"' +
              ' autocomplete="off" placeholder="claude-opus-5">' +
            '<label class="hv-eyebrow" for="pc-key">Key</label>' +
            '<input id="pc-key" class="adam-chat__input" style="border-radius:12px" type="password"' +
              ' autocomplete="off" spellcheck="false" placeholder="Paste your provider key">' +
            '<button class="hv-btn hv-btn--gold" type="submit" id="pc-go" style="justify-self:start">Connect</button>' +
          "</form>" +

          '<div class="hv-note" style="margin-top:1rem">' +
            "<strong>Your vendor console is your spending cap.</strong> Our own spend limits " +
            "exist to cap what we pay, so they do not apply to evaluations running on your " +
            "key. Set a limit with your provider.</div>" +

          '<p style="margin:.8rem 0 0;font-size:.8125rem;color:var(--hv-ink-3)">' +
            "The key is sealed before it reaches the database and is never returned by this " +
            "API \u2014 not to you, not to an administrator, not in an error. If you lose it, " +
            "issue a new one from your vendor and connect that.</p>") +
        "</div>");

      if (off) return;

      var form = document.getElementById("pc-form");
      var out = document.getElementById("pc-out");
      var keyInput = document.getElementById("pc-key");
      var modelInput = document.getElementById("pc-model");
      var providerSelect = document.getElementById("pc-provider");

      var goBtn = document.getElementById("pc-go");

      /* There is only ever one key per provider: storing a second REPLACES
         the first. The button has to say so, or someone with a key already
         connected reasonably reads "Connect" as "add another". */
      function hintFor() {
        var id = providerSelect.value;
        modelInput.placeholder = PROVIDER_HINT[id] || "model name";
        var existing = creds.filter(function (c) { return c.provider === id; })[0];
        goBtn.textContent = existing ? "Replace key" : "Connect";
        if (existing && !modelInput.value) modelInput.value = existing.model;
      }
      providerSelect.addEventListener("change", hintFor);
      hintFor();

      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var provider = providerSelect.value;
        var model = (modelInput.value || "").trim();
        var key = keyInput.value || "";

        if (!model) { out.innerHTML = note("Name the model this key should use."); return; }
        if (!key.trim()) { out.innerHTML = note("Paste the key from your provider."); return; }

        // Cleared before the request, not after it: if the call hangs or the
        // tab is left open, the secret should already be gone from the DOM.
        keyInput.value = "";
        out.innerHTML = '<p class="hv-eyebrow" style="margin-top:.8rem">Sealing and storing\u2026</p>';

        API.setProviderCredential(provider, model, key).then(function () {
          renderProvider();
        }, function (err) {
          // The server never echoes the submitted value, and neither does this.
          out.innerHTML = failure(err, "That key could not be stored.");
        });
      });

      Array.prototype.forEach.call(document.querySelectorAll("[data-drop]"), function (b) {
        b.addEventListener("click", function () {
          var provider = b.getAttribute("data-drop");
          if (!window.confirm(
            "Remove the " + labelFor(provider) + " key?\n\n" +
            "Evaluations and Adam's explanations stop immediately until a key is connected again."
          )) return;
          b.disabled = true;
          API.removeProviderCredential(provider).then(function () {
            renderProvider();
          }, function (err) {
            b.disabled = false;
            var out2 = document.getElementById("pc-out");
            if (out2) out2.innerHTML = failure(err, "That key could not be removed.");
          });
        });
      });
    }

    function labelFor(id) {
      return PROVIDER_LABEL[id] || id;
    }
    function shortDate(iso) {
      try { return new Date(iso).toLocaleDateString(); } catch (e) { return iso; }
    }
    function note(text) {
      return '<div class="hv-note" style="margin-top:.8rem">' + esc(text) + "</div>";
    }
  }

  /* ----------------------------------------------------------- api keys */

  function renderApi() {
    show('<div class="hv-panel"><p class="hv-eyebrow">API &amp; integration</p><p>Loading keys…</p></div>');
    API.apiKeys().then(function (d) {
      var keys = d.apiKeys || d.keys || [];
      show('<div class="hv-panel">' +
        '<p class="hv-eyebrow">API &amp; integration</p>' +
        "<h1 style=\"margin:0 0 .3rem;font-size:1.35rem\">Call Harmony Verify from your own system</h1>" +
        '<p style="margin:0 0 1rem;color:var(--hv-ink-2);font-size:.9375rem">' +
          "A key is shown once, at creation. We store only a hash of it, so we cannot show it to you again — " +
          "if you lose it, revoke it and make another.</p>" +
        '<div class="hv-field" style="max-width:28rem">' +
          '<input id="keyname" type="text" placeholder="Name this key, e.g. staging-integration">' +
          '<button class="hv-send" id="mkkey" type="button" aria-label="Create key">+</button></div>' +
        '<div id="keyout"></div>' +
        (keys.length ? '<ul class="hv-rows" style="margin-top:1rem">' + keys.map(function (k) {
          return '<li class="hv-row"><strong>' + esc(k.name) + "</strong>" +
            '<span class="hv-row-end">' + esc(k.prefix || "") + " · " +
            (k.revokedAt ? "revoked" : "active") + "</span></li>";
        }).join("") + "</ul>" : '<p style="margin-top:1rem;color:var(--hv-ink-2)">No keys yet.</p>') +
        '<div class="hv-detail" style="margin-top:1rem"><p class="hv-eyebrow">Submit an evaluation</p>' +
        "<pre style=\"margin:0;overflow:auto;font-size:.8125rem\"><code>curl -X POST https://api.harmonyverify.org/v1/evaluations \\\n" +
        "  -H \"Authorization: Bearer $HARMONY_API_KEY\" \\\n  -H \"Content-Type: application/json\" \\\n" +
        "  -d '{\"title\":\"…\",\"systemUnderTest\":\"…\",\"taskContext\":\"…\",\"outputs\":[{\"output\":\"…\"}]}'</code></pre>" +
        '<p style="margin:.6rem 0 0;font-size:.8125rem;color:var(--hv-ink-2)">Full reference: ' +
        '<a href="platform.html#access">API documentation</a>.</p></div>' +
        "</div>");

      document.getElementById("mkkey").addEventListener("click", function () {
        var name = document.getElementById("keyname").value.trim();
        var out = document.getElementById("keyout");
        if (!name) { out.innerHTML = '<div class="hv-note hv-note--warn">Give the key a name first.</div>'; return; }
        out.innerHTML = '<p class="hv-eyebrow">Creating…</p>';
        API.createApiKey(name).then(function (k) {
          var secret = k.token || k.secret || (k.apiKey && k.apiKey.token);
          out.innerHTML = '<div class="hv-note" style="margin-top:.8rem"><strong>Copy this now.</strong> ' +
            "It will not be shown again.<br><code style=\"word-break:break-all\">" + esc(secret || "(the API returned no secret)") +
            "</code></div>";
        }, function (err) { out.innerHTML = failure(err, "Could not create the key."); });
      });
    }, function (err) { show('<div class="hv-panel">' + failure(err, "Could not list API keys.") + "</div>"); });
  }

  /* ------------------------------------------------------------ agents - */

  function renderAgents() {
    if (!DATA || !DATA.agents) {
      show('<div class="hv-panel"><p>The agent registry did not load.</p></div>');
      return;
    }
    // Mandatory first, then those owning a rubric dimension by weight, then
    // the rest. A reader scanning the grid meets the load-bearing ones first.
    var ordered = DATA.agents.slice().sort(function (x, y) {
      if (x.mandatory !== y.mandatory) return x.mandatory ? -1 : 1;
      if (!!x.rubric !== !!y.rubric) return x.rubric ? -1 : 1;
      if (x.rubric && y.rubric && x.rubric.weight !== y.rubric.weight) return y.rubric.weight - x.rubric.weight;
      return x.title.localeCompare(y.title);
    });

    show('<div class="hv-panel">' +
      '<p class="hv-eyebrow">Dashboard › AI Agents</p>' +
      "<h1 style=\"margin:0 0 .25rem;font-size:1.5rem\">Evaluation agents</h1>" +
      '<p style="margin:0 0 1rem;color:var(--hv-ink-2);font-size:.9375rem">' + ordered.length +
        " agents working together on one submission. Click one to see exactly what it checks.</p>" +
      '<div class="hv-grid hv-grid--2" id="agrid">' + ordered.map(function (a, n) {
        return '<div><button class="hv-card" type="button" aria-expanded="false" data-agent="' + n + '">' +
          '<span class="hv-card-ico hv-t' + ((n % 6) + 1) + '">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="m9 12 2 2 4-4"/></svg></span>' +
          '<span class="hv-card-body"><span class="hv-card-title">' + esc(a.title) + "</span>" +
          '<span class="hv-card-sub">' + esc(a.purpose || "") + "</span></span>" +
          '<span class="hv-card-chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></span>' +
          "</button>" +
          '<div class="hv-detail" hidden id="ad' + n + '">' + agentDetail(a) +
            /* A key generated here runs this agent and nothing else. That
               restriction is the whole point: the ten agents share one
               provider call, so ten keys that all ran everything would be
               decoration with a different name on each. */
            '<div class="hv-keygen" style="margin-top:.9rem;padding-top:.9rem;border-top:1px solid var(--hv-line-light)">' +
              '<p class="hv-eyebrow" style="margin:0 0 .4rem">API key for this agent</p>' +
              '<p style="margin:0 0 .6rem;font-size:.8125rem;color:var(--hv-ink-2)">' +
                "Submissions made with it run <strong>" + esc(a.title) +
                "</strong> and no other agent, so an integration cannot quietly " +
                "run — or be billed for — the other nine.</p>" +
              '<button class="hv-btn hv-btn--quiet" type="button" data-keyfor="' + esc(a.id) +
                '" data-keyname="' + esc(a.title) + '">Generate a key for this agent</button>' +
              '<div data-keyout="' + esc(a.id) + '"></div>' +
            "</div>" +
          "</div></div>";
      }).join("") + "</div></div>");

    panels.querySelectorAll("[data-agent]").forEach(function (b) {
      b.addEventListener("click", function () {
        var box = document.getElementById("ad" + b.getAttribute("data-agent"));
        var open = b.getAttribute("aria-expanded") === "true";
        b.setAttribute("aria-expanded", open ? "false" : "true");
        box.hidden = open;
      });
    });

    panels.querySelectorAll("[data-keyfor]").forEach(function (b) {
      b.addEventListener("click", function () {
        var agentId = b.getAttribute("data-keyfor");
        var out = panels.querySelector('[data-keyout="' + agentId + '"]');
        b.disabled = true;
        out.innerHTML = '<p class="hv-eyebrow" style="margin-top:.6rem">Generating\u2026</p>';

        API.request("/v1/api-keys", {
          body: { name: b.getAttribute("data-keyname") + " (scoped)", agents: [agentId] },
        }).then(function (d) {
          b.disabled = false;
          // Shown once, because only a hash is stored. Said plainly rather
          // than implied, and never re-rendered from a cached copy.
          out.innerHTML =
            '<div class="hv-note" style="margin-top:.6rem">' +
              "<strong>Copy this now \u2014 it is shown once.</strong> Only a hash is stored, " +
              "so it cannot be shown again. Lose it and revoke it, then make another." +
              '<pre style="margin:.6rem 0 0;overflow:auto;font-size:.8125rem;' +
                'white-space:pre-wrap;word-break:break-all"><code>' +
                esc(d.secret || d.key || d.token || "") + "</code></pre>" +
              '<p style="margin:.5rem 0 0;font-size:.75rem;color:var(--hv-ink-3)">' +
                "Scoped to " + esc(agentId) + ". Manage and revoke it under " +
                '<a href="#api">API &amp; integration</a>.</p>' +
            "</div>";
        }, function (err) {
          b.disabled = false;
          out.innerHTML = failure(err, "Could not generate a key for this agent.");
        });
      });
    });
  }

  function agentDetail(a) {
    var rows = "<dt>Execution</dt><dd>" + esc(a.execution === "model-judgment"
      ? "A language model answers this agent's question." : "Deterministic — no model is involved.") + "</dd>";
    if (a.mandatory) rows += "<dt>Required</dt><dd>Runs on every evaluation.</dd>";
    if (a.rubric) {
      rows += "<dt>Rubric dimension</dt><dd>" + esc(a.rubric.label) + " · weight " + esc(String(a.rubric.weight)) + "</dd>";
      if (a.rubric.definition) rows += "<dt>What it means</dt><dd>" + esc(a.rubric.definition) + "</dd>";
      if (a.rubric.anchors && a.rubric.anchors.length) {
        /* anchors is an ARRAY of { at, means }, not an object map. Reading it
           with Object.keys gave the array indices and printed each value as
           "[object Object]", so every scoring agent's detail showed
           "0 — [object Object]" where the score anchors should be. */
        rows += "<dt>Score anchors</dt><dd>" + [].concat(a.rubric.anchors).map(function (an) {
          return "<strong>" + esc(String(an.at)) + "</strong> — " + esc(an.means || "");
        }).join("<br>") + "</dd>";
      }
    } else {
      // The three coordination agents own no dimension, and the page says so
      // rather than inventing one for symmetry.
      rows += "<dt>Rubric dimension</dt><dd>None. This agent coordinates rather than scores.</dd>";
    }
    if (a.reads) rows += "<dt>Reads</dt><dd>" + esc([].concat(a.reads).join(", ")) + "</dd>";
    if (a.neverDoes) rows += "<dt>Must never</dt><dd>" + esc([].concat(a.neverDoes).join(" ")) + "</dd>";
    return '<dl class="hv-dl">' + rows + "</dl>";
  }

  /* --------------------------------------------------------- eve dock -- */

  var dock = el('<button class="hv-dock" type="button" aria-label="Ask Eve">' + faceSvg() + "</button>");
  dock.addEventListener("click", function () {
    location.hash = "#workspace";
    route();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  document.body.appendChild(dock);
})();
