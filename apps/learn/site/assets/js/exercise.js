import { t } from "./i18n.js";
import { cleanAnswers, initialState } from "./lib.js";

/**
 * The exercise form, built from the assignment the API sends. The form keeps
 * its own state object; inputs write into it, and saving sends
 * cleanAnswers(state). Whether the work is complete is the server's answer,
 * never the form's.
 */

let uid = 0;
const id = (p) => `${p}-${++uid}`;

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, "");
    else n.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined) n.append(c);
  return n;
}

function hints(f) {
  const h = [];
  if (f.minSentences) h.push(t("atLeastSentences", f.minSentences));
  else if (f.minChars) h.push(t("atLeastChars", f.minChars));
  if (f.mustContainNumber) h.push(t("needsNumber"));
  if (f.minItems) h.push(t("atLeastItems", f.minItems));
  // The labels of optional fields already say so.
  for (const r of f.rules ?? []) h.push(/[.!?]$/.test(r) ? r : `${r}.`);
  return h.join(" ");
}

/** One scalar input. `get`/`set` read and write its place in the state. */
function scalarInput(f, get, set, compact) {
  const fid = id(f.key);
  const hint = hints(f);
  const hid = hint ? `${fid}-hint` : undefined;
  const hintEl = hint ? el("p", { class: "hint", id: hid }, hint) : null;

  if (f.kind === "text") {
    const multi = !compact || (f.minSentences ?? 0) > 0;
    const input = el(multi ? "textarea" : "input", {
      id: fid, name: fid, rows: multi ? (compact ? 2 : 4) : undefined, type: multi ? undefined : "text",
      "aria-describedby": hid, maxlength: "5000",
      oninput: (e) => set(e.target.value),
    });
    input.value = get() ?? "";
    return el("div", { class: "field" }, el("label", { for: fid }, f.label), hintEl, input);
  }

  if (f.kind === "bool" || f.kind === "confirm") {
    const input = el("input", { id: fid, type: "checkbox", "aria-describedby": hid, onchange: (e) => set(e.target.checked) });
    input.checked = get() === true;
    return el("div", { class: `field check${f.kind === "confirm" ? " commit" : ""}` }, input, el("label", { for: fid }, f.label), hintEl);
  }

  // choice and score: a group of radio buttons.
  const options = f.kind === "score"
    ? ["1", "2", "3"].map((v) => ({ value: v, label: v }))
    : f.options;
  const group = el("fieldset", { class: `field choices${f.kind === "score" ? " score" : ""}`, "aria-describedby": hid },
    el("legend", {}, f.label), hintEl);
  const row = el("div", { class: "options" });
  for (const o of options) {
    const oid = id(`${f.key}-${o.value}`);
    const r = el("input", { type: "radio", id: oid, name: fid, value: o.value, onchange: () => set(o.value) });
    r.checked = String(get() ?? "") === String(o.value);
    row.append(el("span", { class: "option" }, r, el("label", { for: oid }, o.label)));
  }
  group.append(row);
  return group;
}

function listInput(f, state) {
  const fid = id(f.key);
  const wrap = el("fieldset", { class: "field list" }, el("legend", {}, f.label), el("p", { class: "hint" }, hints(f)));
  const ol = el("ol", {});
  const draw = () => {
    ol.replaceChildren(...state[f.key].map((v, i) => {
      const input = el("input", {
        type: "text", value: v, maxlength: "5000", "aria-label": `${f.label} ${i + 1}`, id: `${fid}-${i}`,
        oninput: (e) => { state[f.key][i] = e.target.value; },
      });
      input.value = v;
      return el("li", {}, input);
    }));
  };
  draw();
  const add = el("button", { type: "button", class: "quiet", onclick: () => {
    state[f.key].push("");
    draw();
    ol.lastElementChild?.querySelector("input")?.focus();
  } }, t("addRow"));
  wrap.append(ol, add);
  return wrap;
}

function recordsInput(f, state) {
  const wrap = el("fieldset", { class: "field records" }, el("legend", {}, f.label), el("p", { class: "hint" }, hints(f)));
  const list = el("ol", { class: "entries" });
  const draw = () => {
    list.replaceChildren(...state[f.key].map((rec, i) => {
      const box = el("li", { class: "entry" }, el("p", { class: "entry-no" }, t("entry", i + 1)));
      for (const s of f.fields) {
        box.append(scalarInput(s, () => rec[s.key], (v) => { rec[s.key] = v; }, true));
      }
      if (state[f.key].length > 1) {
        box.append(el("button", { type: "button", class: "quiet remove", onclick: () => {
          state[f.key].splice(i, 1);
          draw();
        } }, `${t("removeEntry")} (${t("entry", i + 1)})`));
      }
      return box;
    }));
  };
  draw();
  wrap.append(list, el("button", { type: "button", class: "quiet", onclick: () => {
    state[f.key].push({});
    draw();
    list.lastElementChild?.querySelector("input, textarea")?.focus();
  } }, t("addEntry")));
  return wrap;
}

/**
 * Builds the form. `onSave(answers)` returns the server's evaluation, which
 * the form shows. `canSave` false shows the form without a save button.
 */
export function buildExercise(assignment, saved, { canSave, onSave, renderResult }) {
  const state = initialState(assignment, saved);
  const form = el("form", { class: "exercise", novalidate: true });
  for (const f of assignment.fields) {
    if (f.kind === "list") form.append(listInput(f, state));
    else if (f.kind === "records") form.append(recordsInput(f, state));
    else form.append(scalarInput(f, () => state[f.key], (v) => { state[f.key] = v; }, false));
  }
  const status = el("div", { class: "result", role: "status", "aria-live": "polite" });
  if (canSave) {
    const button = el("button", { type: "submit", class: "primary" }, t("save"));
    form.append(el("div", { class: "actions" }, button), status);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      button.disabled = true;
      button.textContent = t("saving");
      try {
        const result = await onSave(cleanAnswers(assignment, state));
        status.replaceChildren(renderResult(result));
      } catch (err) {
        status.replaceChildren(renderResult(null, err));
      } finally {
        button.disabled = false;
        button.textContent = t("save");
      }
    });
  }
  return form;
}

export { el };
