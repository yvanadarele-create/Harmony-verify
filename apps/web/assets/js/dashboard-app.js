/**
 * The operations dashboard.
 *
 * Renders /v1/dashboard for the signed-in organisation. Three rules govern
 * every line of it, and they are why the page looks the way it does:
 *
 * 1. **A missing figure is never drawn as a zero.** The API returns null when
 *    nothing was measured, and null renders as "not measured", in muted type,
 *    with the reason beside it. Nothing was spent and nothing was measured are
 *    different statements; a 0 in a tile collapses them.
 *
 * 2. **Every number says how it was produced.** A score from a simulated
 *    provider and a score computed by arithmetic look identical as numbers, so
 *    each carries its execution mode as a visible tag. The one is a check that
 *    the pipeline runs; the other is a measurement.
 *
 * 3. **The caveats are the content.** `notMeasured` is rendered in full, at
 *    the top, before any figure, and is never folded away. A dashboard that buries what it cannot tell
 *    you under what it can is worse than no dashboard, because it is
 *    convincing.
 *
 * Nothing here invents a customer, an evaluation, a cost or a result. With an
 * empty account every panel says so.
 */
(function () {
  "use strict";

  var api = window.HarmonyAPI;
  var root = document.getElementById("dash");
  var conn = document.getElementById("conn");
  if (!api || !root) return;

  var DAYS = 30;

  /* ---------------------------------------------------------- helpers --- */

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  /** A number, or the reason there isn't one. Never a zero standing in for null. */
  function figure(value, opts) {
    opts = opts || {};
    var wrap = el("div", "dash-fig");
    if (value === null || value === undefined) {
      wrap.appendChild(el("span", "dash-fig__none", opts.nullLabel || "not measured"));
      if (opts.nullWhy) wrap.appendChild(el("span", "dash-fig__why", opts.nullWhy));
      return wrap;
    }
    var shown = opts.format ? opts.format(value) : String(value);
    wrap.appendChild(el("span", "dash-fig__n", shown));
    if (opts.unit) wrap.appendChild(el("span", "dash-fig__unit", opts.unit));
    return wrap;
  }

  function tile(label, node, note) {
    var t = el("div", "dash-tile");
    t.appendChild(el("p", "dash-tile__k", label));
    t.appendChild(node);
    if (note) t.appendChild(el("p", "dash-tile__note", note));
    return t;
  }

  function modeTag(mode) {
    var labels = {
      mock: "simulated",
      deterministic: "computed",
      real_provider: "live provider",
    };
    var tag = el("span", "dash-mode dash-mode--" + (mode || "none"), labels[mode] || "no mode");
    tag.title =
      mode === "deterministic"
        ? "Arithmetic on data supplied with the submission. Reproducible by hand; no model judgment."
        : mode === "mock"
          ? "Produced by a simulated provider. Shows the pipeline runs; measures nothing about clinical performance."
          : mode === "real_provider"
            ? "Produced by a billable call to a model provider."
            : "Nothing produced this, so there is no mode to report.";
    return tag;
  }

  function section(title, blurb) {
    var s = el("section", "dash-sec");
    s.appendChild(el("h2", "dash-sec__h", title));
    if (blurb) s.appendChild(el("p", "dash-sec__p", blurb));
    return s;
  }

  function millicentsToPounds(m) {
    // 1 cent = 10 millicents. Shown in pounds to two places, which is what the
    // pricing engine quotes in.
    return "£" + (m / 1000).toFixed(2);
  }

  function pct(n) {
    return (n * 100).toFixed(1) + "%";
  }

  /* --------------------------------------------------------- rendering --- */

  function renderCaveats(d) {
    var s = section(
      "What these figures cannot tell you",
      "Read this first. Each line is something that was not measured, not a zero.",
    );
    s.classList.add("dash-sec--caveats");
    var list = el("ul", "dash-caveats");
    if (!d.notMeasured || d.notMeasured.length === 0) {
      list.appendChild(el("li", "dash-caveats__ok", "Every figure on this page was measured."));
    } else {
      d.notMeasured.forEach(function (line) {
        list.appendChild(el("li", null, line));
      });
    }
    s.appendChild(list);

    var live = el("p", "dash-live");
    live.appendChild(el("span", "dash-live__k", "Checks run by a live AI model:"));
    live.appendChild(el("span", "dash-live__v", d.liveProviderEvaluation || "unknown"));
    s.appendChild(live);
    return s;
  }

  function renderOverview(o) {
    var s = section("Checks", "The last " + DAYS + " days.");
    var g = el("div", "dash-grid");
    g.appendChild(tile("Submitted", figure(o.total)));
    g.appendChild(tile("Completed", figure(o.completed)));
    g.appendChild(tile("Failed", figure(o.failed)));
    g.appendChild(
      tile(
        "Median duration",
        figure(o.averageDurationMs, {
          format: function (ms) {
            return ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(1) + " s";
          },
          nullWhy: "No evaluation has completed in this window.",
        }),
      ),
    );
    s.appendChild(g);

    var modes = o.byExecutionMode || {};
    var mg = el("div", "dash-modes");
    ["real_provider", "deterministic", "mock"].forEach(function (m) {
      var row = el("div", "dash-modes__row");
      row.appendChild(modeTag(m));
      row.appendChild(el("span", "dash-modes__n", modes[m] === undefined ? "0" : String(modes[m])));
      mg.appendChild(row);
    });
    s.appendChild(el("p", "dash-sec__p", "How those checks were produced:"));
    s.appendChild(mg);
    return s;
  }

  function renderQuality(q) {
    var s = section(
      "The seven questions",
      "How often each one was scored. \u201cSimulated\u201d means our built-in simulator produced it: " +
        "that shows the system runs, not that the AI performs well.",
    );

    var byMode = q.dimensionsByExecutionMode || {};
    var names = Object.keys(q.dimensionsMeasured || {}).sort();
    if (names.length === 0) {
      s.appendChild(el("p", "dash-empty", "No dimension has been scored in this window."));
    } else {
      var table = el("table", "dash-table");
      var thead = el("thead");
      var hr = el("tr");
      ["Question", "Times scored", "How produced"].forEach(function (h) {
        hr.appendChild(el("th", null, h));
      });
      thead.appendChild(hr);
      table.appendChild(thead);
      var tb = el("tbody");
      names.forEach(function (name) {
        var tr = el("tr");
        tr.appendChild(el("td", "dash-table__d dash-table__d--dim", name.replace(/_/g, " ")));
        tr.appendChild(el("td", null, String(q.dimensionsMeasured[name])));
        var modes = el("td");
        var m = byMode[name] || {};
        ["real_provider", "deterministic", "mock"].forEach(function (k) {
          if (!m[k]) return;
          var chip = modeTag(k);
          chip.textContent = chip.textContent + " ×" + m[k];
          modes.appendChild(chip);
        });
        if (!modes.childNodes.length) modes.appendChild(el("span", "dash-fig__none", "not recorded"));
        tr.appendChild(modes);
        tb.appendChild(tr);
      });
      table.appendChild(tb);
      var scroll = el("div", "dash-scroll");
      scroll.appendChild(table);
      s.appendChild(scroll);
    }

    if (q.dimensionsNeverMeasured && q.dimensionsNeverMeasured.length) {
      var n = el("p", "dash-note");
      n.textContent =
        "Never scored in this window: " + q.dimensionsNeverMeasured.join(", ") + ".";
      s.appendChild(n);
    }

    var g = el("div", "dash-grid");
    g.appendChild(tile("Findings raised", figure(q.findingsTotal)));
    g.appendChild(
      tile(
        "Sent for human review",
        figure(q.escalationRate, {
          format: pct,
          nullWhy: "No evaluation has been scored, so a rate over an empty set is undefined.",
        }),
        q.evaluationsRequiringReview + " of " + q.evaluationsScored + " checks needed a person",
      ),
    );
    s.appendChild(g);
    return s;
  }

  function renderCost(c) {
    var s = section(
      "Model cost",
      "The orchestrator composes every model-judgment agent into one provider call, so a " +
        "per-agent figure is a share of one bill, not a separate measurement. Each row says " +
        "which it is.",
    );
    var g = el("div", "dash-grid");
    g.appendChild(
      tile(
        "Total provider cost",
        figure(c.totalCostMillicents, {
          format: millicentsToPounds,
          nullWhy: "No evaluation has run on a billable provider. This is not £0 spent.",
        }),
      ),
    );
    g.appendChild(
      tile(
        "Average per costed evaluation",
        figure(c.averageCostPerCostedEvaluationMillicents, {
          format: millicentsToPounds,
          nullWhy: "An average over no costed evaluation is undefined, not £0.",
        }),
        c.costedEvaluations + " of " + c.evaluations + " evaluations carried a cost",
      ),
    );
    g.appendChild(tile("Agent executions recorded", figure(c.agentExecutions)));
    g.appendChild(
      tile(
        "Executions retried",
        figure(c.retriedExecutions),
        "A retry is billed by the provider whether or not its answer was used.",
      ),
    );
    g.appendChild(tile("Executions failed", figure(c.failedExecutions)));
    s.appendChild(g);
    if (c.note) s.appendChild(el("p", "dash-note", c.note));
    return s;
  }

  function renderAgents(a) {
    var s = section(
      "Agents",
      a.registered + " agents are registered. Cost shown per agent is an attribution of the " +
        "shared call, by the share of the composed prompt each contributed.",
    );
    var rows = a.perAgent || [];
    if (!rows.length) {
      s.appendChild(el("p", "dash-empty", "No agent has run in this window."));
      return s;
    }
    var table = el("table", "dash-table");
    var thead = el("thead");
    var hr = el("tr");
    ["Agent", "Runs", "Attributed cost", "Basis", "Modes"].forEach(function (h) {
      hr.appendChild(el("th", null, h));
    });
    thead.appendChild(hr);
    table.appendChild(thead);
    var tb = el("tbody");
    rows.forEach(function (r) {
      var tr = el("tr");
      tr.appendChild(el("td", "dash-table__d dash-table__d--id", r.agentId));
      tr.appendChild(el("td", null, String(r.executions)));
      var cost = el("td");
      cost.appendChild(
        figure(r.totalCostMillicents, {
          format: millicentsToPounds,
          nullLabel: "—",
          nullWhy: null,
        }),
      );
      tr.appendChild(cost);
      tr.appendChild(el("td", "dash-table__m", r.costBases || "—"));
      tr.appendChild(el("td", "dash-table__m", r.executionModes || "—"));
      tb.appendChild(tr);
    });
    table.appendChild(tb);
    var scroll = el("div", "dash-scroll");
    scroll.appendChild(table);
    s.appendChild(scroll);
    s.appendChild(
      el(
        "p",
        "dash-note",
        "A dash means no cost was attributed: the agent is deterministic, was skipped, or ran " +
          "on a simulated provider. It does not mean the agent was free.",
      ),
    );
    return s;
  }

  function renderExperts(e) {
    var s = section("Expert validation", e.note || "Reviews assigned to verified clinical reviewers.");
    var g = el("div", "dash-grid");
    g.appendChild(tile("Assignments", figure(e.assignments)));
    g.appendChild(tile("Completed", figure(e.completedReviews)));
    g.appendChild(tile("Pending", figure(e.pendingReviews)));
    g.appendChild(
      tile(
        "Inter-reviewer agreement",
        figure(e.interReviewerAgreement, {
          format: pct,
          nullWhy:
            "Agreement needs two reviewers to have judged the same thing. None has.",
        }),
      ),
    );
    g.appendChild(
      tile(
        "Reviewers",
        figure(e.reviewers, {
          nullLabel: "not available here",
          nullWhy:
            "The experts table is closed to the application role so that one customer cannot " +
            "enumerate the review network. Deliberate, not a missing feature.",
        }),
      ),
    );
    s.appendChild(g);
    return s;
  }

  function renderHealth(h) {
    var s = section(
      "System",
      "Queue state and what the stored results say actually ran. Providers and models are read " +
        "from the result rows, not from configuration: configuration says what was intended.",
    );

    var g = el("div", "dash-grid");
    var db = el("div", "dash-fig");
    db.appendChild(
      el(
        "span",
        h.database === "ok" ? "dash-fig__n" : "dash-fig__none",
        h.database === "ok" ? "reachable" : "unreachable",
      ),
    );
    g.appendChild(tile("Database", db));

    // jobs is a map of state to count, and a state with no jobs is genuinely
    // zero — the queue was read and held none — so these are not nulls.
    var jobs = h.jobs || {};
    Object.keys(jobs)
      .sort()
      // 'dead' gets its own tile below, with the explanation it needs.
      .filter(function (state) { return state !== "dead"; })
      .forEach(function (state) {
        g.appendChild(tile("Jobs " + state, figure(jobs[state])));
      });
    g.appendChild(
      tile(
        "Dead jobs",
        figure(h.deadJobs),
        "Exhausted every retry. These need a person.",
      ),
    );
    s.appendChild(g);

    var seen = el("div", "dash-seen");
    [
      ["Providers seen in results", h.providersSeenInResults],
      ["Models seen in results", h.modelsSeenInResults],
    ].forEach(function (pair) {
      var row = el("div", "dash-seen__row");
      row.appendChild(el("span", "dash-tile__k", pair[0]));
      var list = el("span", "dash-seen__v");
      if (!pair[1] || !pair[1].length) {
        list.appendChild(el("span", "dash-fig__none", "none recorded"));
      } else {
        list.textContent = pair[1].join(", ");
      }
      row.appendChild(list);
      seen.appendChild(row);
    });
    s.appendChild(seen);
    return s;
  }

  /* ------------------------------------------------------------- load --- */

  function fail(message, detail) {
    root.textContent = "";
    var box = el("div", "dash-error");
    box.appendChild(el("h2", null, message));
    if (detail) box.appendChild(el("p", null, detail));
    root.appendChild(box);
  }

  function load() {
    root.textContent = "";
    root.appendChild(el("p", "dash-loading", "Loading…"));

    api
      .dashboard(DAYS)
      .then(function (res) {
        var d = res && res.data ? res.data : res;
        if (!d) {
          fail("The dashboard returned nothing.", "The request succeeded but carried no data.");
          return;
        }
        root.textContent = "";
        root.appendChild(renderCaveats(d));
        if (d.overview) root.appendChild(renderOverview(d.overview));
        if (d.quality) root.appendChild(renderQuality(d.quality));
        // The operator's half: the same sections as always, one step down.
        var more = el("details", "dash-more");
        more.appendChild(el("summary", null, "Costs, reviewers and system detail"));
        if (d.cost) more.appendChild(renderCost(d.cost));
        if (d.agents) more.appendChild(renderAgents(d.agents));
        if (d.experts) more.appendChild(renderExperts(d.experts));
        if (d.health) more.appendChild(renderHealth(d.health));
        root.appendChild(more);
      })
      .catch(function (err) {
        if (err && (err.status === 401 || err.code === "unauthenticated")) {
          document.body.setAttribute("data-signed", "out");
          fail("Sign in to see your activity.", "It shows your own organization's checks.");
          var go = el("a", "hv-btn hv-btn--ink", "Sign in");
          go.href = "workspace.html";
          root.firstChild.appendChild(go);
          return;
        }
        fail(
          "Your activity could not be loaded.",
          (err && err.message) || "The request failed and gave no reason.",
        );
      });
  }

  // The connection line is written only from a real readiness response, so it
  // never claims "connected" on hope.
  api
    .ready()
    .then(function () {
      if (conn) { conn.textContent = "Connected"; conn.setAttribute("data-state", "ok"); }
      load();
    })
    .catch(function (err) {
      if (conn) { conn.textContent = "Can\u2019t reach the service."; conn.setAttribute("data-state", "down"); }
      fail(
        "We can\u2019t reach the service.",
        (err && err.message) || "No readiness response came back.",
      );
    });
})();
