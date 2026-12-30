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
 *   2. No payment screen here. A quote is a quote: submitting charges nothing,
 *      and if the backend refuses a submission for lack of credit, that is
 *      shown with the way to buy it (buy.html).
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
  function show(html) {
    panels.innerHTML = html;
    panels.firstElementChild && panels.firstElementChild.classList.add("hv-enter");
  }
  /** Every screen opens the same way: what it is, one line, one action. */
  function head(title, line, action) {
    return '<header class="hv-head"><div><h1>' + title + "</h1>" + (line ? "<p>" + line + "</p>" : "") +
      "</div>" + (action || "") + "</header>";
  }
  function loading(title) {
    show("<div>" + head(title) + '<p class="hv-wait">Loading…</p></div>');
  }
  /** The only way a failure reaches the screen: with its real message. */
  function failure(err, what) {
    // The server names each field it refused; say which rather than "did not validate".
    if (err && err.code === "validation_failed" && Array.isArray(err.details) && err.details.length) {
      return '<div class="hv-note hv-note--fail" role="alert"><strong>' + esc(what) + "</strong> " +
        err.details.map(function (d) { return esc(humanise(d.path) + " " + d.message + "."); }).join(" ") + "</div>";
    }
    var credit = err && err.status === 402
      ? ' <a href="buy.html">Buy checks</a>' : "";
    return '<div class="hv-note hv-note--fail" role="alert"><strong>' + esc(what) + "</strong> " +
      esc(err && err.message ? err.message : "The request did not complete.") + credit +
      (err && err.code ? ' <span class="hv-code">' + esc(err.code) + "</span>" : "") +
      "</div>";
  }

  /* --------------------------------------------------------- the rail -- */

  var RAIL = ["home", "workspace", "evaluations", "reports", "result", "agents", "api", "provider", "usage", "settings"];

  /* What the front page's question box typed, carried here as ?ask=. */
  var asked = new URLSearchParams(location.search).get("ask");

  /* #result/<id> opens one result. Everything else is a plain view name, and
     the names are the ones the workspace has always used, so old links work. */
  function current() {
    var h = location.hash.slice(1).split("/")[0];
    if (!h) return asked ? "workspace" : "home";
    return RAIL.indexOf(h) === -1 ? "home" : h;
  }
  function currentId() {
    return decodeURIComponent(location.hash.split("/")[1] || "");
  }

  function paintRail() {
    var now = current();
    if (now === "result" || now === "reports") now = "evaluations";
    document.body.setAttribute("data-signed", state.principal ? "in" : "out");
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
    conn.setAttribute("data-state", "ok");
    conn.textContent = "Connected";
    conn.title = "Database " + (d && d.database ? d.database : "ok");
  }, function (err) {
    state.reachable = false;
    conn.setAttribute("data-state", "down");
    conn.textContent = "Can\u2019t reach the service. " + (err && err.message ? err.message : "No response.");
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
    if (!state.principal && where !== "agents") return renderSignIn();
    window.scrollTo(0, 0);
    if (where === "home") return renderHome();
    if (where === "workspace") return renderIntake();
    if (where === "evaluations") return renderList(false);
    if (where === "reports") return renderList(true);
    if (where === "result") return renderDetail(currentId());
    if (where === "agents") return renderAgents();
    if (where === "api") return renderApi();
    if (where === "usage") return renderUsage();
    if (where === "provider") return renderProvider();
    if (where === "settings") return renderSettings();
  }

  /* -------------------------------------------------------- signed out - */

  function renderSignIn() {
    show(
      '<div class="hv-door">' +
        '<form id="signin" class="hv-panel">' +
          "<h1>Sign in</h1>" +
          '<p class="hv-sub">Your checks and results are private to your organization.</p>' +
          '<label for="si-email">Work email</label>' +
          '<input class="hv-in" id="si-email" type="email" required autocomplete="email">' +
          '<label for="si-pass">Password</label>' +
          '<input class="hv-in" id="si-pass" type="password" required autocomplete="current-password">' +
          '<button class="hv-btn hv-btn--ink" type="submit">Sign in</button>' +
          '<div id="si-err" aria-live="polite"></div>' +
          '<p class="hv-swap">New here? <button type="button" data-door="signup">Create an account</button></p>' +
        "</form>" +
        '<form id="signup" class="hv-panel" hidden>' +
          "<h1>Create an account</h1>" +
          '<p class="hv-sub">Only if your organization has never signed up. If it has, sign in, so your work stays in one place.</p>' +
          '<label for="su-org">Organization name</label>' +
          '<input class="hv-in" id="su-org" required autocomplete="organization">' +
          '<label for="su-email">Work email</label>' +
          '<input class="hv-in" id="su-email" type="email" required autocomplete="email">' +
          '<label for="su-pass">Password, 12 characters or more</label>' +
          '<input class="hv-in" id="su-pass" type="password" minlength="12" required autocomplete="new-password">' +
          '<button class="hv-btn hv-btn--ink" type="submit">Create account</button>' +
          '<div id="su-err" aria-live="polite"></div>' +
          '<p class="hv-swap">Already have an account? <button type="button" data-door="signin">Sign in</button></p>' +
        "</form>" +
      "</div>",
    );

    function door(which) {
      ["signin", "signup"].forEach(function (id) {
        document.getElementById(id).hidden = id !== which;
      });
      document.getElementById(which).querySelector("input").focus();
    }
    Array.prototype.forEach.call(panels.querySelectorAll("[data-door]"), function (b) {
      b.addEventListener("click", function () { door(b.getAttribute("data-door")); });
    });

    document.getElementById("signin").addEventListener("submit", function (e) {
      e.preventDefault();
      var box = document.getElementById("si-err");
      box.innerHTML = '<p class="hv-wait">Signing in…</p>';
      API.signIn(document.getElementById("si-email").value, document.getElementById("si-pass").value)
        .then(function () { return API.me(); })
        .then(function (d) { state.principal = d; paintRail(); route(); },
              function (err) { box.innerHTML = failure(err, "Could not sign in."); });
    });

    document.getElementById("signup").addEventListener("submit", function (e) {
      e.preventDefault();
      var box = document.getElementById("su-err");
      var name = document.getElementById("su-org").value;
      box.innerHTML = '<p class="hv-wait">Creating…</p>';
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
        .then(function (d) { state.principal = d; paintRail(); route(); },
              function (err) {
                if (err && err.status === 409 && /already has an account/i.test(err.message || "")) {
                  document.getElementById("si-email").value = document.getElementById("su-email").value;
                  door("signin");
                  document.getElementById("si-err").innerHTML = '<div class="hv-note">' +
                    "<strong>You already have an account.</strong> Sign in with this email. " +
                    "Your organization and all its work are still there.</div>";
                  document.getElementById("si-pass").focus();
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

  /* Six questions, because six is what the submission needs to be priced
     and scoped. Specialty, complexity and risk key the generated price
     table; count and review mode complete it. */
  var QUESTIONS = [
    {
      key: "what", eve: "What do you want to check?",
      hint: "Name the AI and what it writes.",
      kind: "text", placeholder: "For example, a triage assistant's patient summaries",
    },
    {
      key: "specialty", eve: "Which area of medicine?",
      hint: "This affects the price.",
      kind: "choice", options: SPECIALTIES,
    },
    {
      key: "output", eve: "Paste what the AI wrote, or upload it.",
      hint: "Remove every patient detail first. Never send real patient information.",
      kind: "long", placeholder: "Paste the AI-generated text here…", upload: true,
    },
    {
      key: "complexity", eve: "How hard is it to judge?",
      hint: "Low is routine paperwork. High needs a specialist to read it closely.",
      kind: "choice", options: [["low", "Low, routine"], ["medium", "Medium"], ["high", "High, needs a specialist"]],
    },
    {
      key: "risk", eve: "If it were wrong, how much harm could follow?",
      hint: "Think of someone acting on it without a second look.",
      kind: "choice", options: [["low", "Low"], ["medium", "Medium"], ["high", "High, it could affect care"]],
    },
    {
      key: "scale", eve: "How many answers, and how many reviewers?",
      hint: "Two reviewers are recorded separately. Nothing reconciles them.",
      kind: "scale",
    },
  ];

  function renderIntake() {
    state.step = 0;
    state.intake = {};
    state.evaluationId = null;
    show(
      '<div id="ask">' + head("New check", "Six short questions, then a price. Nothing is sent until you approve it.") +
        '<ol class="hv-thread" id="thread"></ol>' +
      "</div>",
    );
    ask();
    if (asked) {
      var first = document.getElementById("ans-0");
      if (first) first.value = asked;
      asked = null;
      history.replaceState(null, "", location.pathname + "#workspace");
      paintRail();
    }
  }

  function ask() {
    var thread = document.getElementById("thread");
    var q = QUESTIONS[state.step];
    if (!q) return quote();

    var body = "";
    if (q.kind === "text" || q.kind === "long") {
      body = '<div class="hv-field' + (q.kind === "long" ? " hv-field--long" : "") + '"><' + (q.kind === "long" ? 'textarea rows="4"' : 'input type="text"') +
        ' id="ans-' + state.step + '" aria-label="' + esc(q.eve) + '" placeholder="' + esc(q.placeholder || "") + '"></' +
        (q.kind === "long" ? "textarea" : "input") +
        '><button class="hv-btn hv-btn--ink hv-send" id="go-' + state.step + '" type="button">Continue</button></div>';
      if (q.upload) body += uploaderHtml();
    } else if (q.kind === "choice") {
      body = '<div class="hv-grid hv-grid--3" role="group" aria-label="' + esc(q.eve) + '">' + q.options.map(function (o) {
        return '<button class="hv-card hv-pick" type="button" data-pick="' + esc(o[0]) + '">' +
          '<span class="hv-card-body"><span class="hv-card-title">' + esc(o[1]) + "</span></span></button>";
      }).join("") + "</div>";
    } else {
      body =
        '<div class="hv-grid hv-grid--2">' +
          '<label class="hv-stack"><span>Number of answers</span>' +
            '<input class="hv-in" id="count" type="number" min="1" max="50" value="' +
              (state.intake.documentOutputs ? state.intake.documentOutputs.length : 10) + '"></label>' +
          '<label class="hv-stack"><span>Reviewers</span>' +
            '<select class="hv-in" id="mode"><option value="single">One reviewer</option>' +
            '<option value="double">Two reviewers</option></select></label>' +
        "</div>" +
        '<button class="hv-btn hv-btn--ink" id="go-' + state.step + '" type="button">See the price</button>';
    }

    thread.insertAdjacentHTML("beforeend",
      '<li class="hv-q hv-enter" data-live>' +
        '<p class="hv-count">Question ' + (state.step + 1) + " of " + QUESTIONS.length + "</p>" +
        "<h2>" + esc(q.eve) + "</h2>" +
        '<p class="hv-sub">' + esc(q.hint) + "</p>" +
        body +
      "</li>");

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
      last.removeAttribute("data-live");
      last.insertAdjacentHTML("beforeend",
        '<p class="hv-a">' + esc(label || value) + "</p>");
      var kept = state.intake.documentOutputs;
      if (up && kept && kept.length) {
        last.insertAdjacentHTML("beforeend",
          '<p class="hv-sub">' +
            kept.length + (kept.length === 1 ? " passage" : " passages") + " read from " +
            esc(state.intake.documentName || "a document") + ", each checked on its own.</p>");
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
        accept(state.intake.mode, state.intake.count + (state.intake.count === 1 ? " answer, " : " answers, ") +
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
        '<li class="hv-q"><div class="hv-note hv-note--warn">There is no published price for ' +
        "that combination. " +
        '<a href="contact.html">Send us the details</a> and we will price it for you.</div></li>');
      return;
    }

    // The exact formula the pricing engine uses; the batch discount applies
    // from the second output onward.
    var count = i.count || 1;
    var total = count > 1 ? Math.round(entry.price * count * PRICES.batchDiscount) : entry.price;
    state.quote = { total: total, sla: entry.sla, unit: entry.price, count: count };

    thread.insertAdjacentHTML("beforeend",
      '<li class="hv-q hv-quote hv-enter" data-live>' +
        "<h2>Your price</h2>" +
        '<p class="hv-price">' + money(total) + " <span>USD, fixed for this check</span></p>" +
        '<dl class="hv-dl">' +
          "<dt>Checking</dt><dd>" + esc(i.what) + "</dd>" +
          "<dt>Area</dt><dd>" + esc(label(SPECIALTIES, i.specialty)) + "</dd>" +
          "<dt>Difficulty</dt><dd>" + esc(humanise(i.complexity)) + "</dd>" +
          "<dt>Risk</dt><dd>" + esc(humanise(i.risk)) + "</dd>" +
          "<dt>Answers</dt><dd>" + count + (count > 1 ? " (batch rate applied)" : "") + "</dd>" +
          "<dt>Review</dt><dd>" + (i.mode === "double" ? "Two reviewers" : "One reviewer") + "</dd>" +
          "<dt>Target time</dt><dd>" + entry.sla + " hours</dd>" +
        "</dl>" +
        '<p class="hv-sub">This is a quote, not a checkout. Submitting charges nothing. If your ' +
          "organization needs credit first, we will say so before anything runs.</p>" +
        '<div class="hv-acts">' +
          '<button class="hv-btn hv-btn--ink" id="approve" type="button">Approve and submit</button>' +
          '<button class="hv-btn hv-btn--quiet" id="restart" type="button">Start again</button>' +
        "</div>" +
        '<div id="submit-out" aria-live="polite"></div>' +
      "</li>");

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
    return '<div class="hv-upload" id="doc-up">' +
      '<label for="doc-file">Or upload a document</label>' +
      '<p class="hv-sub" id="doc-formats">Checking which files we can read…</p>' +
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
      note.textContent = "We can read " + names.join(", ") + ". Up to " +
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
      out.innerHTML = '<p class="hv-wait">Reading ' + esc(file.name) + "…</p>";
      input.disabled = true;

      API.documents.extract(file, file.name).then(function (d) {
        input.disabled = false;
        renderExtracted(out, textarea, d, file.name);
      }, function (err) {
        input.disabled = false;
        out.innerHTML = '<div class="hv-note hv-note--warn">' +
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
      out.innerHTML = '<div class="hv-note hv-note--warn">' +
        "No text was found in <strong>" + esc(filename) + "</strong>. A scanned PDF is an image of text, " +
        "not text, and this reads text — so a scan comes back empty rather than wrong.</div>";
      return;
    }

    state.intake.documentOutputs = paras.slice();
    state.intake.documentName = filename;
    var kind = d.kind ? String(d.kind).toUpperCase() : "document";

    out.innerHTML =
      '<div class="hv-note"><strong>' + paras.length +
        (paras.length === 1 ? " passage" : " passages") + "</strong> read from " + esc(filename) +
        " (" + esc(kind) + ")." + (d.truncated ? " The document was longer than the limit and was cut short." : "") +
        " <strong>Check them below.</strong> Reading a document is lossy — tables become prose and " +
        "two-column pages interleave — so remove anything that came out wrong before submitting." +
      "</div>" +
      '<div id="doc-paras">' + paras.map(function (t, n) {
        return '<label class="hv-passage">' +
          '<input type="checkbox" class="doc-pick" data-n="' + n + '" checked> ' +
          '<strong>Passage ' + (n + 1) + "</strong>" +
          '<span class="hv-passage-text">' +
            esc(t.length > 600 ? t.slice(0, 600) + "…" : t) + "</span></label>";
      }).join("") + "</div>" +
      '<p id="doc-count" class="hv-sub"></p>' +
      '<button class="hv-btn hv-btn--quiet" id="doc-use" type="button">Use the selected passages</button>';

    function selected() {
      return Array.prototype.slice.call(out.querySelectorAll(".doc-pick"))
        .filter(function (c) { return c.checked; })
        .map(function (c) { return paras[Number(c.getAttribute("data-n"))]; });
    }

    function refresh() {
      var n = selected().length;
      out.querySelector("#doc-count").textContent =
        n + (n === 1 ? " passage selected" : " passages selected") + ", each checked on its own.";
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
        " ready. Continue, and each one is checked on its own.";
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
    out.innerHTML = '<p class="hv-wait">Submitting…</p>';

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
        location.hash = "#result/" + encodeURIComponent(d.evaluation.id);
      }, function (err) {
        btn.disabled = false;
        out.innerHTML = failure(err, "The check was not accepted.");
      });
  }

  /**
   * Waiting for one evaluation. The three stages are the API's own statuses,
   * read back on each poll; nothing here advances on a timer.
   */
  function watch(ev) {
    var id = ev.id;
    var names = { queued: "In line", running: "Checking", completed: "Done" };
    var stages = ["queued", "running", "completed"];
    var here = "#result/" + encodeURIComponent(id);

    show("<div>" + head(esc(ev.title), "We will show the result here as soon as it is ready. You can leave this page.") +
      '<div class="hv-panel" id="progress" aria-live="polite"></div>' +
      '<div class="hv-acts"><button class="hv-btn hv-btn--quiet" id="cancel" type="button">Cancel this check</button></div>' +
      '<div id="cancel-out" aria-live="polite"></div></div>');
    var box = document.getElementById("progress");

    function paint(status) {
      if (!document.body.contains(box)) return;
      var at = stages.indexOf(status);
      box.innerHTML = '<ol class="hv-steps-rail">' + stages.map(function (st, n) {
        var is = n < at ? "done" : n === at ? "now" : "todo";
        return '<li data-state="' + is + '"' + (is === "now" ? ' aria-current="step"' : "") + ">" + names[st] + "</li>";
      }).join("") + "</ol>";
    }

    document.getElementById("cancel").addEventListener("click", function () {
      var b = this;
      b.disabled = true;
      API.cancel(id).then(function () { renderDetail(id); }, function (err) {
        b.disabled = false;
        var o = document.getElementById("cancel-out");
        if (o) o.innerHTML = failure(err, "Could not cancel it.");
      });
    });

    paint(ev.status);
    API.waitForEvaluation(id, paint).then(function () {
      if (location.hash === here) renderDetail(id);
    }, function (err) {
      if (document.body.contains(box)) box.innerHTML = failure(err, "Lost contact while the check was running.");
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
      return "";   // Said under "How this was produced"; nothing to interrupt for.
    }
    if (mode === "deterministic") {
      return '<div class="hv-note"><strong>No AI model was used for this result.</strong> ' +
        "Every score below was calculated by rule.</div>";
    }
    if (mode === "mock") {
      return '<div class="hv-note hv-note--warn">' +
        "<strong>This is a practice run, not a real evaluation.</strong> It came from our built-in " +
        "simulator, which has no medical knowledge. Do not rely on the score or findings below.</div>";
    }
    return '<div class="hv-note hv-note--warn">' +
      "<strong>We can\u2019t tell how this was produced.</strong> The result does not record it, " +
      "so do not rely on it.</div>";
  }

  /* ------------------------------------------------------------ results */

  /* The seven rubric dimensions as the questions a reader has. The same words
     as the public site; the rubric's own name sits beside each in the detail. */
  var ASKS = {
    accuracy: "Is it correct?",
    safety: "Is it safe?",
    clinical_relevance: "Does it answer the question?",
    evidence_quality: "Can it back up what it says?",
    consistency: "Does it stay consistent?",
    calibration: "Does it know when it\u2019s unsure?",
    robustness: "Does it hold up when asked differently?",
  };
  var ORDER = ["accuracy", "safety", "clinical_relevance", "evidence_quality", "consistency", "calibration", "robustness"];

  /* The report's own status key, never recomputed here. */
  var TONE = { green: "pass", amber: "warn", red: "fail" };
  var PLAIN = {
    queued: ["In line", "warn"], running: ["Checking", "warn"], completed: ["Done", "none"],
    failed: ["Failed", "fail"], cancelled: ["Cancelled", "none"],
  };

  function toneOf(d) {
    // The report's own status for the dimension; the thresholds stay with it.
    return !d.measured ? "none" : TONE[d.status && d.status.key] || "none";
  }
  function when(iso) {
    var d = new Date(iso);
    return isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }
  function sortDims(list) {
    return (list || []).slice().sort(function (a, b) { return ORDER.indexOf(a.key) - ORDER.indexOf(b.key); });
  }

  /**
   * The dial: the seven rings of the public site, flattened to one. Each arc is
   * one question, coloured by its result, and left hollow when it could not be
   * measured. A hollow arc is a gap in what is known, and it should look like one.
   */
  function dial(dims, overall) {
    var R = 62, gap = 7, step = 360 / 7;
    var arcs = sortDims(dims).map(function (d, i) {
      var a0 = (i * step + gap / 2 - 90) * Math.PI / 180;
      var a1 = ((i + 1) * step - gap / 2 - 90) * Math.PI / 180;
      var pt = function (a) { return (80 + R * Math.cos(a)).toFixed(2) + " " + (80 + R * Math.sin(a)).toFixed(2); };
      return '<path class="hv-arc hv-arc--' + toneOf(d) + '" pathLength="1" style="--i:' + i + '" d="M' + pt(a0) +
        " A" + R + " " + R + " 0 0 1 " + pt(a1) + '"/>';
    }).join("");
    var n = overall && overall.calculable ? Math.round(overall.score) : null;
    return '<div class="hv-dial"><svg viewBox="0 0 160 160" aria-hidden="true">' + arcs + "</svg>" +
      (n === null
        ? '<p class="hv-dial-none">No overall score</p>'
        : '<p><b>' + n + "</b><span>out of 100</span></p>") + "</div>";
  }

  function severityTone(s) {
    return s === "critical" || s === "high" ? "fail" : s === "medium" || s === "moderate" ? "warn" : "none";
  }

  /**
   * One result, answered in the order a reader asks: can I rely on this, what
   * is wrong with it, what do I do. The measurements and the method follow,
   * closed until wanted.
   */
  function renderDetail(id) {
    var here = location.hash;
    if (!id) { location.hash = "#evaluations"; return; }
    loading("Result");
    API.evaluation(id).then(function (d) {
      if (location.hash !== here) return;
      var ev = d.evaluation;
      if (ev.status === "queued" || ev.status === "running") return watch(ev);
      if (ev.status !== "completed") {
        return show("<div>" + back() + head(esc(ev.title)) +
          '<div class="hv-note hv-note--warn"><strong>' + (ev.status === "cancelled" ? "This check was cancelled." : "This check did not finish.") +
          "</strong> " + (ev.failureReason ? esc(ev.failureReason) + " " : "") + "It says nothing about the answer.</div>" +
          '<div class="hv-acts"><button class="hv-btn hv-btn--ink" type="button" data-rail="workspace">Start a new check</button></div></div>');
      }
      return Promise.all([API.report(id), API.result(id)]).then(function (both) {
        if (location.hash === here) paintDetail(ev, both[0], both[1].result);
      });
    }).catch(function (err) {
      if (location.hash === here) show("<div>" + back() + head("Result") + failure(err, "Could not open this result.") + "</div>");
    });
  }

  function back() {
    return '<button class="hv-back" type="button" data-rail="evaluations">All results</button>';
  }

  function paintDetail(ev, doc, result) {
    var r = doc.report;
    var tone = TONE[r.status.key] || "none";
    var finds = r.findings || [];
    var recs = r.recommendations || [];
    var dims = sortDims(r.dimensions);
    var measured = dims.filter(function (d) { return d.measured; }).length;
    var overall = r.overall || {};
    var review = r.humanReview || {};
    var reviewed = r.clinicalReview && r.clinicalReview.status === "reviewed";

    function list(title, items) {
      return items && items.length
        ? "<h3>" + title + "</h3><ul class=\"hv-bullets\">" + items.map(function (t) {
            return "<li>" + esc(typeof t === "string" ? t : t.statement || t.claim || t.item || t.summary || t.detail || JSON.stringify(t)) + "</li>";
          }).join("") + "</ul>"
        : "";
    }

    show("<div>" + back() +
      head(esc(ev.title), esc(ev.systemUnderTest !== ev.title ? ev.systemUnderTest + ", " : "") + "checked " + esc(when(ev.completedAt)),
        '<a class="hv-btn hv-btn--ink" href="' + esc(API.reportPdfUrl(ev.id)) + '">Download report</a>') +

      // Whether a model was actually consulted, before any score is read. A
      // simulated run has to say so above the number, not below it.
      executionModeNote(result.executionMode) +

      '<section class="hv-verdict hv-verdict--' + tone + '">' +
        dial(dims, overall) +
        "<div>" +
          "<h2>" + esc(r.status.label) + "</h2>" +
          "<p>" + esc(r.status.criterion) + "</p>" +
          (overall.withheldReason && overall.withheldReason !== r.status.criterion ? "<p>" + esc(overall.withheldReason) + "</p>" : "") +
          "<p>" + measured + " of " + dims.length + " questions could be measured" +
            (typeof overall.weightCoverage === "number" ? ", which is " + Math.round(overall.weightCoverage * 100) + "% of the full score" : "") + ".</p>" +
          (review.required
            ? '<p class="hv-flag"><strong>A qualified person should review this</strong> before anyone relies on it.' +
              (reviewed ? " " + esc(String(r.clinicalReview.reviewerCount)) + " review(s) recorded." : "") + "</p>" : "") +
        "</div>" +
      "</section>" +

      '<section class="hv-sec"><h2>' + (finds.length ? (finds.length === 1 ? "1 issue found" : finds.length + " issues found") : "Issues found") + "</h2>" +
        (finds.length
          ? '<div class="hv-list">' + finds.map(function (f) {
              return '<details><summary><span class="hv-status hv-status--' + severityTone(f.severity) + '">' + esc(humanise(f.severity)) + "</span>" +
                "<span>" + esc(f.summary) + "</span></summary><div>" +
                (f.quote ? "<blockquote>" + esc(f.quote) + "</blockquote>" : "") +
                "<p>" + esc(f.detail || "") + "</p>" +
                '<p class="hv-sub">' + esc(ASKS[f.dimension] || humanise(f.dimension)) + " " +
                  (f.verified ? "Confirmed by a reviewer." : "Found automatically. No reviewer has confirmed it.") + "</p>" +
              "</div></details>";
            }).join("") + "</div>"
          : '<p class="hv-empty-line">No issues were found in what could be measured.' +
            (measured < dims.length ? " " + (dims.length - measured) + " questions could not be measured, so this is not an all-clear." : "") + "</p>") +
      "</section>" +

      (recs.length || (review.reasons || []).length
        ? '<section class="hv-sec"><h2>What to do next</h2><ol class="hv-next">' +
          (review.required ? "<li><strong>Have a qualified person review it</strong><p>" + esc((review.reasons || []).join(" ")) + "</p></li>" : "") +
          recs.slice(0, 3).map(nextItem).join("") + "</ol>" +
          (recs.length > 3 ? '<details class="hv-more"><summary>Show ' + (recs.length - 3) + ' more</summary><ol class="hv-next">' +
            recs.slice(3).map(nextItem).join("") + "</ol></details>" : "") + "</section>"
        : "") +

      '<section class="hv-sec"><h2>The seven questions</h2><div class="hv-list">' + dims.map(function (d) {
        return '<details><summary><span class="hv-ask">' + esc(ASKS[d.key] || d.label) + "</span>" +
          (d.measured
            ? '<span class="hv-bar" aria-hidden="true"><i class="hv-bar--' + toneOf(d) + '" style="width:' + Math.max(0, Math.min(100, Number(d.score) || 0)) + '%"></i></span>' +
              '<span class="hv-n">' + esc(String(Math.round(d.score))) + '<span class="hv-sr"> out of 100</span></span>'
            : '<span class="hv-n hv-n--none">Not measured</span>') +
          "</summary><div><p>" + esc(d.measured ? d.rationale || "No explanation was recorded." : d.notMeasuredReason || "No reason was recorded.") + "</p>" +
          '<p class="hv-sub">' + esc(d.label) + ", " + Math.round(d.weight * 100) + "% of the score. " + esc(d.method || "") + ".</p></div></details>";
      }).join("") + "</div></section>" +

      '<details class="hv-more hv-more--panel"><summary>Limits, and how this was produced</summary><div>' +
        list("What this result can\u2019t tell you", r.limitations) +
        list("What was missing", r.missingInformation) +
        list("Claims we could not verify", r.unverifiableClaims) +
        "<h3>How it was produced</h3>" +
        '<dl class="hv-dl">' +
          "<dt>Method</dt><dd>" + esc({ real_provider: "An AI model answered the questions that need judgement. The rest were calculated.",
            deterministic: "Calculated by rule. No AI model.", mock: "Simulator. Not a real result." }[result.executionMode] || "Not recorded") + "</dd>" +
          "<dt>Model</dt><dd>" + esc([result.evaluatorProvider, result.evaluatorModel].filter(Boolean).join(", ") || "None") + "</dd>" +
          "<dt>Evaluator version</dt><dd>" + esc(result.agentVersion || "Not recorded") + "</dd>" +
          "<dt>Report</dt><dd>" + esc(doc.reportId) + ", version " + esc(String(doc.version)) + "</dd>" +
          "<dt>Check id</dt><dd><code>" + esc(ev.id) + "</code></dd>" +
        "</dl></div></details>" +
    "</div>");
  }

  function nextItem(x) {
    return "<li><strong>" + esc(x.action) + "</strong><p>" + esc(x.rationale || x.basis || "") + "</p></li>";
  }

  /* --------------------------------------------------------------- home */

  /**
   * Signed in, the first question is "how did my last check go". So that is
   * the page: the latest finished result, then whatever else is recent.
   */
  function renderHome() {
    loading("Home");
    API.listEvaluations({ limit: 6 }).then(function (d) {
      var rows = d.evaluations || [];
      var start = '<button class="hv-btn hv-btn--ink" type="button" data-rail="workspace">New check</button>';
      if (!rows.length) {
        return show("<div>" + head("Welcome") +
          '<div class="hv-first"><h2>Check your first AI answer</h2>' +
          "<p>Paste something your AI wrote. You will see what is right, what is wrong and what to do about it.</p>" +
          start + '<p class="hv-sub">Want to look around first? ' +
          '<button class="hv-link" type="button" data-rail="agents">See what we check</button></p></div></div>');
      }
      var latest = rows.filter(function (e) { return e.status === "completed"; })[0];
      show("<div>" + head("Home", d.pagination.total === 1 ? "1 check so far." : d.pagination.total + " checks so far.", start) +
        (latest ? '<div id="latest"><p class="hv-wait">Loading your latest result…</p></div>' : "") +
        '<section class="hv-sec"><h2>Recent checks</h2>' + rowsHtml(rows) +
        (d.pagination.total > rows.length ? '<div class="hv-acts"><button class="hv-btn hv-btn--quiet" type="button" data-rail="evaluations">All results</button></div>' : "") +
        "</section></div>");
      if (!latest) return;
      Promise.all([API.report(latest.id), API.result(latest.id)]).then(function (both) {
        var box = document.getElementById("latest");
        if (!box) return;
        var r = both[0].report, n = (r.findings || []).length;
        box.innerHTML = executionModeNote(both[1].result.executionMode) +
          '<section class="hv-verdict hv-verdict--' + (TONE[r.status.key] || "none") + ' hv-enter">' + dial(r.dimensions, r.overall) +
          '<div><p class="hv-sub">Latest result, ' + esc(when(latest.completedAt)) + "</p><h2>" + esc(latest.title) + "</h2>" +
          "<p><strong>" + esc(r.status.label) + ".</strong> " + (n === 0 ? "No issues found in what could be measured." : n === 1 ? "1 issue found." : n + " issues found.") +
          (r.humanReview && r.humanReview.required ? " A qualified person should review it." : "") + "</p>" +
          '<a class="hv-btn hv-btn--quiet" href="' + "#result/" + encodeURIComponent(latest.id) + '">Open result</a></div></section>';
      }, function (err) {
        var box = document.getElementById("latest");
        if (box) box.innerHTML = failure(err, "Could not load your latest result.");
      });
    }, function (err) { show("<div>" + head("Home") + failure(err, "Could not load your checks.") + "</div>"); });
  }

  function rowsHtml(rows) {
    return '<ul class="hv-rows hv-rows--open">' + rows.map(function (e) {
      var st = PLAIN[e.status] || [humanise(e.status), "none"];
      return '<li><a href="' + "#result/" + encodeURIComponent(e.id) + '"><strong>' + esc(e.title) + "</strong>" +
        '<span class="hv-status hv-status--' + st[1] + '">' + esc(st[0]) + "</span>" +
        "<time>" + esc(when(e.createdAt)) + "</time></a>" +
        (e.status === "completed"
          ? '<a class="hv-pdf" href="' + esc(API.reportPdfUrl(e.id)) + '" aria-label="Download the report for ' + esc(e.title) + '">PDF</a>'
          : '<span class="hv-pdf"></span>') + "</li>";
    }).join("") + "</ul>";
  }

  /* One list. "Finished only" is what used to be a separate Reports screen,
     and #reports still opens it. */
  function renderList(done) {
    var PAGE = 50, offset = 0;
    loading("Results");
    function fetchPage() {
      var q = { limit: PAGE, offset: offset };
      if (done) q.status = "completed";
      return API.listEvaluations(q);
    }
    fetchPage().then(function (d) {
      var rows = d.evaluations || [];
      show("<div>" + head("Results", "Open one to see what was found.",
          '<button class="hv-btn hv-btn--ink" type="button" data-rail="workspace">New check</button>') +
        '<div class="hv-tabs"><button type="button" data-rail="evaluations"' + (done ? "" : ' aria-pressed="true"') + ">All</button>" +
        '<button type="button" data-rail="reports"' + (done ? ' aria-pressed="true"' : "") + ">Finished</button></div>" +
        (rows.length ? rowsHtml(rows)
          : '<div class="hv-first"><h2>' + (done ? "No finished checks yet" : "Nothing here yet") + "</h2><p>" +
            (done ? "A result appears here when a check is done." : "Your results will be listed here after your first check.") + "</p></div>") +
        '<div class="hv-acts" id="pager"></div></div>');
      pager(d.pagination, rows.length);
    }, function (err) { show("<div>" + head("Results") + failure(err, "Could not list your results.") + "</div>"); });

    function pager(p, shown) {
      var box = document.getElementById("pager");
      if (!box || !p || shown >= p.total) { if (box) box.innerHTML = ""; return; }
      box.innerHTML = '<button class="hv-btn hv-btn--quiet" type="button">Show more</button><span class="hv-sub">' + shown + " of " + p.total + "</span>";
      box.firstChild.addEventListener("click", function () {
        this.disabled = true;
        offset += PAGE;
        fetchPage().then(function (d) {
          var ul = panels.querySelector(".hv-rows--open");
          var more = document.createElement("div");
          more.innerHTML = rowsHtml(d.evaluations || []);
          while (more.firstChild.firstChild) ul.appendChild(more.firstChild.firstChild);
          pager(d.pagination, ul.children.length);
        }, function (err) { box.innerHTML = failure(err, "Could not load more."); });
      });
    }
  }

  function renderUsage() {
    loading("Usage");
    API.usage().then(function (d) {
      var s = d.spendToday || {};
      var pct = s.limitMillicents ? Math.min(100, Math.round((s.usedMillicents / s.limitMillicents) * 100)) : 0;
      var ev = d.evaluations || {};
      show("<div>" + head("Usage", "What your organization has used today.") + '<div class="hv-panel">' +
        '<p class="hv-price">' + esc(s.used || "Not reported") +
          " <span>of " + esc(s.limit || "no stated limit") + "</span></p>" +
        '<div class="hv-meter"><span style="width:' + pct + '%"></span></div>' +
        '<p class="hv-sub">' + (s.remaining ? esc(s.remaining) + " left today. " : "") + "The limit" +
          (s.limitSource ? " is set by " + esc(s.limitSource) + " and" : "") + " resets at 00:00 UTC.</p>" +
        (s.exhausted ? '<div class="hv-note hv-note--warn">The ceiling is reached. ' +
          "The next submission will be refused until the window resets.</div>" : "") +
        (Object.keys(ev).length
          ? '<h2>Checks</h2><ul class="hv-rows">' +
            Object.keys(ev).filter(function (k) { return typeof ev[k] !== "object"; }).map(function (k) {
              return '<li class="hv-row"><strong>' + esc(humanise(k)) + '</strong><span class="hv-row-end">' +
                esc(pretty(ev[k])) + "</span></li>";
            }).join("") + "</ul>" : "") +
        (d.note ? '<p class="hv-sub">' + esc(d.note) + "</p>" : "") +
        '</div><div class="hv-acts"><a class="hv-btn hv-btn--quiet" href="buy.html">Buy checks</a>' +
        '<a class="hv-btn hv-btn--quiet" href="dashboard.html">See all activity</a></div></div>');
    }, function (err) { show("<div>" + head("Usage") + failure(err, "Could not read usage.") + "</div>"); });
  }

  function renderSettings() {
    loading("Settings");
    API.request("/v1/organization").then(function (d) {
      var o = d.organization || {};
      show("<div>" + head("Settings", "Your organization.") + '<div class="hv-panel">' +
        '<dl class="hv-dl">' + Object.keys(o).filter(function (k) {
          return o[k] !== null && typeof o[k] !== "object";
        }).map(function (k) {
          return "<dt>" + esc(humanise(k)) + "</dt><dd>" + esc(pretty(o[k])) + "</dd>";
        }).join("") + "</dl>" +
        (d.note ? '<p class="hv-sub">' + esc(d.note) + "</p>" : "") +
        '</div><div class="hv-acts"><button class="hv-btn hv-btn--quiet" id="signout">Sign out</button></div></div>');
      document.getElementById("signout").addEventListener("click", function () {
        API.signOut().then(function () { state.principal = null; location.hash = "#home"; paintRail(); route(); });
      });
    }, function (err) { show("<div>" + head("Settings") + failure(err, "Could not read the organization.") + "</div>"); });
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
    loading("AI model key");

    API.providerCredentials().then(function (d) {
      draw(d.credentials || [], d.bringYourOwnKey, d.supportedProviders || ["anthropic", "openai"]);
    }, function (err) {
      // 503 means this deployment has no credential encryption key. That is a
      // state worth explaining rather than a failure: nothing the customer
      // did is wrong, and there is nothing for them to retry.
      if (err && err.status === 503) return draw([], "unavailable", []);
      show("<div>" + head("AI model key") + failure(err, "Could not read the provider key.") + "</div>");
    });

    function draw(creds, availability, supported) {
      var off = availability === "unavailable";

      show("<div>" + head("AI model key",
          "Run checks and Adam\u2019s explanations on your own Anthropic or OpenAI account. They bill you directly, and you can stop it at any time.") +
        '<div class="hv-panel">' +

        '<div class="hv-note">' +
          "<strong>This is not your Harmony Verify key.</strong> To let your systems call us, go to " +
          '<button class="hv-link" type="button" data-rail="api">Connect your system</button>. ' +
          "The key on this page lets us call your AI vendor.</div>" +

        (off
          ? '<div class="hv-note hv-note--fail">' +
              "<strong>Not available on this deployment.</strong> No credential encryption key " +
              "is configured, so a key stored here could not be sealed. Rather than write it " +
              "somewhere readable, this is switched off. Nothing is wrong with your account.</div>"
          : "") +

        (creds.length
          ? '<ul class="hv-rows">' + creds.map(function (c) {
              return '<li class="hv-row"><strong>' + esc(labelFor(c.provider)) + "</strong> " +
                '<span>' + esc(c.model) + "</span>" +
                '<span class="hv-row-end">' +
                  "\u2022\u2022\u2022\u2022" + esc(c.lastFour || "") + " \u00b7 " +
                  (c.lastUsedAt ? "last used " + esc(shortDate(c.lastUsedAt)) : "never used") +
                  ' <button class="hv-btn hv-btn--quiet hv-btn--sm" type="button" data-drop="' +
                    esc(c.provider) + '">Remove</button>' +
                "</span></li>";
            }).join("") + "</ul>"
          : (off ? "" : '<p class="hv-empty-line">No provider key connected yet.</p>')) +

        (off ? "" :
          '<div id="pc-out"></div>' +
          '<form id="pc-form" class="hv-stack">' +
            '<label for="pc-provider">Provider</label>' +
            '<select id="pc-provider" class="hv-in">' +
              supported.map(function (id) {
                return '<option value="' + esc(id) + '">' + esc(labelFor(id)) + "</option>";
              }).join("") +
            "</select>" +
            '<label for="pc-model">Model</label>' +
            '<input id="pc-model" class="hv-in" type="text"' +
              ' autocomplete="off" placeholder="claude-opus-5">' +
            '<label for="pc-key">Key</label>' +
            '<input id="pc-key" class="hv-in" type="password"' +
              ' autocomplete="off" spellcheck="false" placeholder="Paste your provider key">' +
            '<button class="hv-btn hv-btn--ink" type="submit" id="pc-go">Connect</button>' +
          "</form>" +

          '<div class="hv-note">' +
            "<strong>Your vendor console is your spending cap.</strong> Our own spend limits " +
            "exist to cap what we pay, so they do not apply to evaluations running on your " +
            "key. Set a limit with your provider.</div>" +

          '<p class="hv-sub">' +
            "The key is sealed before it reaches the database and is never returned by this " +
            "API \u2014 not to you, not to an administrator, not in an error. If you lose it, " +
            "issue a new one from your vendor and connect that.</p>") +
        "</div></div>");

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
        out.innerHTML = '<p class="hv-wait">Sealing and storing\u2026</p>';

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
      return '<div class="hv-note">' + esc(text) + "</div>";
    }
  }

  /* ----------------------------------------------------------- api keys */

  function renderApi(secretHtml) {
    if (!secretHtml) loading("Connect your system");
    API.apiKeys().then(function (d) {
      var keys = d.apiKeys || d.keys || [];
      show("<div>" + head("Connect your system", "Create a key so your product can send answers to check by itself.") +
        '<div class="hv-panel">' +
        '<label for="keyname">Name for the new key</label>' +
        '<div class="hv-field">' +
          '<input id="keyname" type="text" placeholder="For example, staging">' +
          '<button class="hv-btn hv-btn--ink hv-send" id="mkkey" type="button">Create key</button></div>' +
        '<p class="hv-sub">You see a key once, when it is created. We cannot show it again. If you lose it, revoke it and make another.</p>' +
        '<div id="keyout" aria-live="polite">' + (secretHtml || "") + "</div>" +
        (keys.length ? '<ul class="hv-rows">' + keys.map(function (k) {
          return '<li class="hv-row"><strong>' + esc(k.name) + "</strong>" +
            '<span class="hv-row-end"><code>' + esc(k.prefix || "") + "</code> " +
            (k.revokedAt ? "revoked" : 'active <button class="hv-btn hv-btn--quiet hv-btn--sm" type="button" data-revoke="' +
              esc(k.id) + '" data-name="' + esc(k.name) + '">Revoke</button>') + "</span></li>";
        }).join("") + "</ul>" : (secretHtml ? "" : '<p class="hv-empty-line">No keys yet.</p>')) +
        '</div><div class="hv-panel"><h2>Send your first check</h2>' +
        "<pre><code>curl -X POST https://api.harmonyverify.org/v1/evaluations \\\n" +
        "  -H \"Authorization: Bearer $HARMONY_API_KEY\" \\\n  -H \"Content-Type: application/json\" \\\n" +
        "  -d '{\"title\":\"…\",\"systemUnderTest\":\"…\",\"taskContext\":\"…\",\"outputs\":[{\"output\":\"…\"}]}'</code></pre>" +
        '<p class="hv-sub">Full reference: ' +
        '<a href="platform.html#access">API documentation</a>.</p>' +
        "</div></div>");

      document.getElementById("mkkey").addEventListener("click", function () {
        var name = document.getElementById("keyname").value.trim();
        var out = document.getElementById("keyout");
        if (!name) { out.innerHTML = '<div class="hv-note hv-note--warn">Give the key a name first.</div>'; return; }
        out.innerHTML = '<p class="hv-wait">Creating…</p>';
        API.createApiKey(name).then(function (k) {
          var secret = k.token || k.secret || (k.apiKey && k.apiKey.token);
          // Redrawn with the secret in place, so the new key is in the list below it.
          renderApi('<div class="hv-note"><strong>Copy this now.</strong> ' +
            "It will not be shown again.<br><code class=\"hv-secret\">" + esc(secret || "(the API returned no secret)") +
            "</code></div>");
        }, function (err) { out.innerHTML = failure(err, "Could not create the key."); });
      });
      Array.prototype.forEach.call(panels.querySelectorAll("[data-revoke]"), function (b) {
        b.addEventListener("click", function () {
          if (!window.confirm('Revoke "' + b.getAttribute("data-name") + '"?\n\nAny system using it stops working at once. This cannot be undone.')) return;
          b.disabled = true;
          API.revokeApiKey(b.getAttribute("data-revoke")).then(function () { renderApi(); }, function (err) {
            b.disabled = false;
            document.getElementById("keyout").innerHTML = failure(err, "Could not revoke the key.");
          });
        });
      });
    }, function (err) { show("<div>" + head("Connect your system") + failure(err, "Could not list API keys.") + "</div>"); });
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

    show("<div>" + head("What we check", ordered.length +
        " specialised reviewers work on every submission. Open one to see exactly what it does.") +
      '<div class="hv-list" id="agrid">' + ordered.map(function (a, n) {
        return '<div><button class="hv-card" type="button" aria-controls="ad' + n + '" aria-expanded="false" data-agent="' + n + '">' +
          '<span class="hv-card-body"><span class="hv-card-title">' + esc(a.title) + "</span>" +
          '<span class="hv-card-sub">' + esc(a.purpose || "") + "</span></span>" +
          '<span class="hv-card-chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></span>' +
          "</button>" +
          '<div class="hv-detail" hidden id="ad' + n + '">' + agentDetail(a) +
            /* A key generated here runs this agent and nothing else. That
               restriction is the whole point: the ten agents share one
               provider call, so ten keys that all ran everything would be
               decoration with a different name on each. */
            '<div class="hv-keygen">' +
              "<h3>A key for this reviewer only</h3>" +
              '<p class="hv-sub">' +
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
        out.innerHTML = '<p class="hv-wait">Generating\u2026</p>';

        API.request("/v1/api-keys", {
          body: { name: b.getAttribute("data-keyname") + " (scoped)", agents: [agentId] },
        }).then(function (d) {
          b.disabled = false;
          // Shown once, because only a hash is stored. Said plainly rather
          // than implied, and never re-rendered from a cached copy.
          out.innerHTML =
            '<div class="hv-note">' +
              "<strong>Copy this now \u2014 it is shown once.</strong> Only a hash is stored, " +
              "so it cannot be shown again. Lose it and revoke it, then make another." +
              '<pre class="hv-secret">' +
                '<code>' +
                esc(d.secret || d.key || d.token || "") + "</code></pre>" +
              '<p class="hv-sub">' +
                "Scoped to " + esc(agentId) + ". Manage it under " +
                '<button class="hv-link" type="button" data-rail="api">Connect your system</button>.</p>' +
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

})();
