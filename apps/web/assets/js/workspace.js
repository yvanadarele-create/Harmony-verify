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

  var RAIL = ["workspace", "evaluations", "reports", "agents", "api", "usage", "settings"];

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
            "<h2 style=\"margin:0 0 .75rem;font-size:1rem\">Create an organization</h2>" +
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
        organizationSlug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60),
        email: document.getElementById("su-email").value,
        fullName: null,
        password: document.getElementById("su-pass").value,
      }).then(function () { return API.me(); })
        .then(function (d) { state.principal = d; route(); },
              function (err) { box.innerHTML = failure(err, "Could not create the account."); });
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
      key: "output", eve: "Paste one output for me to scope against.",
      hint: "Fictional or de-identified text only. Never paste real patient data.",
      kind: "long", placeholder: "Paste the AI-generated text here…",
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
    } else if (q.kind === "choice") {
      body = '<div class="hv-grid hv-grid--3" role="group">' + q.options.map(function (o) {
        return '<button class="hv-card" type="button" data-pick="' + esc(o[0]) + '">' +
          '<span class="hv-card-body"><span class="hv-card-title">' + esc(o[1]) + "</span></span></button>";
      }).join("") + "</div>";
    } else {
      body =
        '<div class="hv-grid hv-grid--2">' +
          '<label class="hv-panel hv-panel--quiet"><span class="hv-eyebrow">Number of outputs</span>' +
            '<input class="hv-in" id="count" type="number" min="1" max="50" value="10"></label>' +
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
      last.insertAdjacentHTML("beforeend",
        '<p style="margin:.4rem 0 0;font-size:.875rem"><strong>You:</strong> ' + esc(label || value) + "</p>");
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

  /* ------------------------------------------------------------ submit - */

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
      outputs: [{ prompt: null, output: i.output, selfReportedConfidence: null, expectedReference: null, groundTruthCorrect: null }],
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
          '<div class="hv-detail" hidden id="ad' + n + '">' + agentDetail(a) + "</div></div>";
      }).join("") + "</div></div>");

    panels.querySelectorAll("[data-agent]").forEach(function (b) {
      b.addEventListener("click", function () {
        var box = document.getElementById("ad" + b.getAttribute("data-agent"));
        var open = b.getAttribute("aria-expanded") === "true";
        b.setAttribute("aria-expanded", open ? "false" : "true");
        box.hidden = open;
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
      if (a.rubric.anchors) {
        rows += "<dt>Score anchors</dt><dd>" + Object.keys(a.rubric.anchors).map(function (k) {
          return "<strong>" + esc(k) + "</strong> — " + esc(a.rubric.anchors[k]);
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
