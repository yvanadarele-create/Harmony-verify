import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanAnswers, initialState, renderScript, reportLabel } from "../site/assets/js/lib.js";

const vision = {
  title: "x",
  fields: [
    { key: "who", kind: "text", label: "Qui", minSentences: 2 },
    { key: "meOrOthers", kind: "confirm", label: "Moi" },
    { key: "knowledge", kind: "list", label: "Savoirs", minItems: 3 },
    { key: "projects", kind: "records", label: "Projets", minItems: 2, rules: [],
      fields: [{ key: "name", kind: "text", label: "Nom" }, { key: "honesty", kind: "score", label: "H" }, { key: "chosen", kind: "bool", label: "C" }] },
  ],
};

test("the script cannot inject markup", () => {
  const html = renderScript('### Titre\nBonjour <script>alert(1)</script> **fort**\n\n> **[À COMPLÉTER]**');
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("<h3>Titre</h3>"));
  assert.ok(html.includes("<strong>fort</strong>"));
  assert.ok(html.includes("<blockquote>"));
});

test("empty answers are left out, empty lines and entries dropped, scores are numbers", () => {
  const state = {
    who: "  ", meOrOthers: true,
    knowledge: ["a", "", "b"],
    projects: [{ name: "P", honesty: "3", chosen: true }, { chosen: false }, {}],
  };
  assert.deepEqual(cleanAnswers(vision, state), {
    meOrOthers: true,
    knowledge: ["a", "b"],
    projects: [{ name: "P", honesty: 3, chosen: true }],
  });
});

test("an unticked commitment is sent as false, so the server reports it", () => {
  assert.deepEqual(cleanAnswers(vision, {}), { meOrOthers: false });
});

test("the form starts from saved answers, padded to the minimum", () => {
  const s = initialState(vision, { knowledge: ["a"], projects: [{ name: "P", honesty: 2 }] });
  assert.deepEqual(s.knowledge, ["a", "", ""]);
  assert.equal(s.projects.length, 2);
  assert.equal(initialState(vision, { projects: [{ honesty: 2 }] }).projects[0].honesty, 2);
});

test("a report line on a sub-field is labelled with its field", () => {
  assert.equal(reportLabel(vision, "projects.honesty"), "Projets");
  assert.equal(reportLabel(vision, "who"), "Qui");
});

import { objectiveHtml } from "../site/assets/js/lib.js";
test("the objective loses its opening and renders its italics safely", () => {
  assert.equal(objectiveHtml("by the end, the learner can tell *a* from <b>"), "The learner can tell <em>a</em> from &lt;b&gt;");
  assert.equal(objectiveHtml("à la fin, la personne sait"), "La personne sait");
});

test("--- separators are not shown", () => {
  assert.ok(!renderScript("Fin.\n\n---\n").includes("---"));
});
