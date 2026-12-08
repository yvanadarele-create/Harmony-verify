/* The evaluation workspace.
 *
 * Eve is an intake interface, not a second evaluation engine. She asks the
 * questions the existing submission actually needs — specialty, complexity,
 * risk, how many outputs, one or two reviewers — and then prices the result
 * from the table generated out of packages/pricing-engine. Nothing here
 * invents a price, a score, or a finding, and nothing here claims an
 * evaluation has run: the last step hands over to the existing request form.
 *
 * Agent cards and their rubrics come from assets/js/agents-data.js, which is
 * generated from the running registry. No agent or rubric is written here.
 */
(function () {
  "use strict";

  var DATA = window.HarmonyAgents;
  var PRICES = window.HarmonyPrices;
  if (!DATA) return;

  var money = function (cents) {
    return "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  };

  /* --- The ten agents ---------------------------------------------------- */

  var grid = document.getElementById("agent-grid");
  var sheet = document.getElementById("agent-sheet");
  var sheetBody = document.getElementById("sheet-body");

  function card(a) {
    var el = document.createElement("button");
    el.className = "agent-card" + (a.rubric ? "" : " agent-card--coord");
    el.type = "button";
    el.setAttribute("data-id", a.id);
    el.innerHTML =
      '<span class="agent-card-top">' +
      '<span class="agent-card-name">' + a.title.replace(/ Agent$/, "") + "</span>" +
      (a.mandatory ? '<span class="agent-card-req">Required</span>' : "") +
      "</span>" +
      '<span class="agent-card-why">' + a.purpose + "</span>" +
      '<span class="agent-card-foot">' +
      '<span class="agent-card-state">' + (a.condition || a.status) + "</span>" +
      '<span class="agent-card-go" aria-hidden="true">→</span>' +
      "</span>";
    el.addEventListener("click", function () { openAgent(a); });
    return el;
  }

  function row(label, value) {
    return value ? '<div class="sheet-row"><dt>' + label + "</dt><dd>" + value + "</dd></div>" : "";
  }

  function openAgent(a) {
    var r = a.rubric;
    var html =
      '<p class="sheet-kicker">' + (r ? "Scoring agent" : "Coordination agent") + "</p>" +
      '<h2 id="sheet-title">' + a.title + "</h2>" +
      '<p class="sheet-lede">' + a.purpose + "</p>" +
      '<dl class="sheet-rows">';

    html += row("What it evaluates", a.scope);

    if (r) {
      html += row("Weight in the overall score", (r.weight * 100).toFixed(0) + "% of the rubric");
      html += row("How it is scored", r.method === "computed"
        ? "Computed arithmetically, with no model involved."
        : "A model judges it against the rubric definition below.");
      html += row("Definition in force", r.definition);
      html += row("How this is evaluated", r.howEvaluated);
      html += row("Evidence required before a finding", r.evidenceRequirement);
      html += "</dl>";

      html += '<p class="sheet-kicker sheet-kicker--mid">Score anchors</p><ul class="anchors">';
      r.anchors.forEach(function (x) {
        html += '<li><b>' + x.at + "</b><span>" + x.means + "</span></li>";
      });
      html += "</ul><dl class='sheet-rows'>";
    } else {
      html += row("Scoring responsibility", "None. This agent owns no rubric dimension and is not given one.");
    }

    html += row("What it may read", a.reads.map(function (k) { return "<code>" + k + "</code>"; }).join(" · "));
    if (a.dependsOn.length) {
      html += row("Runs after", a.dependsOn.length + " agent(s): " + a.dependsOn.join(", "));
    }
    html += row("Reaches a human when", a.escalatesWhen.join("<br>"));
    html += row("Status", a.condition ? a.status + " — " + a.condition : a.status);
    html += row("Through the API",
      "Not called directly. One call to <code>POST /v1/evaluations</code> runs the panel; " +
      "<code>GET /v1/evaluations/:id/trace</code> shows what this agent decided.");
    html += "</dl>";

    sheetBody.innerHTML = html;
    if (typeof sheet.showModal === "function") sheet.showModal();
    else sheet.setAttribute("open", "");
  }

  /* Registry order is the plan order, which is right for the engine and wrong
     for a reader: it opens on Calibration, which carries 5% of the rubric.
     Shown by what they are answerable for — the two required ones, then the
     rest of the scoring agents by weight, then coordination. */
  var ordered = DATA.agents.slice().sort(function (x, y) {
    if (x.mandatory !== y.mandatory) return x.mandatory ? -1 : 1;
    if (!!x.rubric !== !!y.rubric) return x.rubric ? -1 : 1;
    if (x.rubric && y.rubric && x.rubric.weight !== y.rubric.weight) return y.rubric.weight - x.rubric.weight;
    return x.title.localeCompare(y.title);
  });

  if (grid) ordered.forEach(function (a) { grid.appendChild(card(a)); });

  if (sheet) {
    sheet.querySelector(".sheet-x").addEventListener("click", function () { sheet.close(); });
    sheet.addEventListener("click", function (e) { if (e.target === sheet) sheet.close(); });
  }

  /* --- Eve's intake ------------------------------------------------------
     Five questions, because five is what the submission needs to be priced
     and scoped. Each answer is a real field: specialty, complexity and risk
     key the generated price table; count and review mode complete it. */

  var SPECIALTIES = [
    ["general-medicine", "General medicine"], ["oncology", "Oncology"],
    ["cardiology", "Cardiology"], ["radiology", "Radiology"],
    ["psychiatry", "Psychiatry"], ["paediatrics", "Paediatrics"],
  ];
  var STEPS = [
    { key: "specialty", q: "Which clinical area is this?", opts: SPECIALTIES },
    { key: "complexity", q: "How complex are the cases?", opts: [
      ["low", "Routine"], ["medium", "Mixed"], ["high", "Complex or unusual"]] },
    { key: "risk", q: "What happens if an output is wrong?", opts: [
      ["low", "Minor inconvenience"], ["medium", "Material clinical impact"], ["high", "Serious patient harm"]] },
    { key: "count", q: "How many outputs?", opts: [
      ["1", "Just one"], ["10", "About ten"], ["50", "About fifty"], ["200", "Two hundred or more"]] },
    { key: "mode", q: "One reviewer, or two independent ones?", opts: [
      ["single", "One reviewer"], ["double", "Two, independently"]] },
  ];

  var answers = {};
  var step = 0;
  var brief = "";
  var panel = document.getElementById("flow");
  var form = document.getElementById("ask-form");
  var input = document.getElementById("ask-input");

  function say(who, text) {
    return '<div class="turn turn--' + who + '"><p>' + text + "</p></div>";
  }

  function render() {
    if (!panel) return;
    panel.hidden = false;

    var html = say("you", brief);
    Object.keys(answers).forEach(function (k) {
      var s = STEPS.filter(function (x) { return x.key === k; })[0];
      var label = s.opts.filter(function (o) { return o[0] === answers[k]; })[0];
      html += say("eve", s.q) + say("you", label ? label[1] : answers[k]);
    });

    if (step < STEPS.length) {
      var s2 = STEPS[step];
      html += say("eve", s2.q);
      html += '<div class="opts">';
      s2.opts.forEach(function (o) {
        html += '<button class="opt" type="button" data-v="' + o[0] + '">' + o[1] + "</button>";
      });
      html += "</div>";
    } else {
      html += quote();
    }

    panel.innerHTML = html;
    panel.querySelectorAll(".opt").forEach(function (b) {
      b.addEventListener("click", function () {
        answers[STEPS[step].key] = b.getAttribute("data-v");
        step += 1;
        render();
        panel.scrollIntoView({ behavior: "smooth", block: "end" });
      });
    });
    var restart = panel.querySelector("[data-restart]");
    if (restart) restart.addEventListener("click", function () { answers = {}; step = 0; render(); });
  }

  function quote() {
    var key = answers.specialty + "|" + answers.complexity + "|" + answers.risk + "|" + answers.mode;
    var entry = PRICES && PRICES.perReview ? PRICES.perReview[key] : null;
    if (!entry) {
      return say("eve",
        "I do not have a published price for that combination, so I am not going to guess one. " +
        '<a href="contact.html">Send us the details</a> and we will price it properly.');
    }
    var count = parseInt(answers.count, 10) || 1;
    var total = count > 1 ? Math.round(entry.price * count * PRICES.batchDiscount) : entry.price;

    var runs = DATA.agents.filter(function (a) {
      if (a.id === "consistency" && count < 2) return false;
      if (a.id === "calibration") return false;
      return true;
    });

    var notes = [];
    if (count < 2) notes.push("Consistency needs two or more outputs, so it will not run.");
    notes.push("Calibration runs only if you supply outcome labels with your submission.");

    return (
      say("eve", "Here is the scope and the price. Both come from the published pricing engine, not an estimate.") +
      '<div class="quote">' +
        '<div class="quote-grid">' +
          '<div><span>Evaluation</span><b>' + count + " output" + (count > 1 ? "s" : "") + ", " +
            STEPS[0].opts.filter(function (o) { return o[0] === answers.specialty; })[0][1].toLowerCase() + "</b></div>" +
          '<div><span>Review</span><b>' + (answers.mode === "double" ? "Two independent reviewers" : "One reviewer") + "</b></div>" +
          '<div><span>Agents that would run</span><b>' + runs.length + " of " + DATA.agents.length + "</b></div>" +
          '<div><span>Target turnaround</span><b>' + entry.sla + " hours</b></div>" +
        "</div>" +
        '<p class="quote-total"><span>Total</span><b>' + money(total) + "</b><em>USD" +
          (count > 1 ? " · includes the volume discount" : "") + "</em></p>" +
        '<ul class="quote-notes"><li>' + notes.join("</li><li>") + "</li></ul>" +
        '<div class="quote-actions">' +
          '<a class="btn btn--gold" href="request-verification.html">Request this evaluation</a>' +
          '<button class="btn btn--plain" type="button" data-restart>Start over</button>' +
        "</div>" +
        '<p class="quote-warn"><b>Payment is not yet wired up.</b> Online payment for customer ' +
          "evaluations is not built, so this quote is not a checkout. Requesting the evaluation " +
          "opens a conversation with us and nothing is charged.</p>" +
      "</div>"
    );
  }

  if (form) {
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var v = (input.value || "").trim();
      if (!v) { input.focus(); return; }
      brief = v.replace(/</g, "&lt;");
      answers = {}; step = 0;
      render();
      panel.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  document.querySelectorAll("#ask-chips [data-seed]").forEach(function (b) {
    b.addEventListener("click", function () {
      input.value = b.getAttribute("data-seed");
      form.dispatchEvent(new Event("submit"));
    });
  });
})();
