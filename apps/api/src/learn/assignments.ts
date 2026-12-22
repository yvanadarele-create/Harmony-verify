/**
 * The six assignments, as data, and the checks that decide completion.
 *
 * A lesson is complete when its assignment is SUBMITTED and meets its checks —
 * never because a page was opened. The checks run here, on the server, against
 * what the learner actually sent; the browser never tells the server whether
 * the work passed.
 *
 * What a machine can check honestly is structure: that every part is filled
 * in, that there are enough items, that a number appears where a number is
 * required, that exactly one project is chosen. What it cannot check — whether
 * an answer is thoughtful, true or wise — it does not pretend to. Those parts
 * are left to the learner's own reflection (and later, to the mentor and to
 * peers), and the report says only what was checked.
 */

export type Locale = "fr" | "en";
type L = Record<Locale, string>;

export type ScalarField =
  | { key: string; kind: "text"; label: L; minSentences?: number; minChars?: number; mustContainNumber?: boolean; optional?: boolean }
  | { key: string; kind: "choice"; label: L; options: { value: string; label: L }[]; optional?: boolean }
  | { key: string; kind: "score"; label: L } // 1, 2 or 3
  | { key: string; kind: "bool"; label: L }
  /** Must be ticked. Used for a commitment the learner makes, like the honesty check. */
  | { key: string; kind: "confirm"; label: L };

export interface ListField {
  key: string;
  kind: "list";
  label: L;
  minItems: number;
  optional?: boolean;
}

export interface RecordsField {
  key: string;
  kind: "records";
  label: L;
  fields: ScalarField[];
  minItems: number;
  /** At least / exactly this many records with this bool field ticked. */
  ticked?: { field: string; min?: number; exactly?: number; label: L };
  /** A record with `when` ticked may not have `field` equal to `value`. */
  forbid?: { when: string; field: string; value: number; label: L };
}

export type Field = ScalarField | ListField | RecordsField;

export interface Assignment {
  lessonId: string;
  title: L;
  fields: Field[];
}

export interface CheckResult {
  field: string;
  ok: boolean;
  message: string;
}

export interface Evaluation {
  meetsCriteria: boolean;
  report: CheckResult[];
}

/* ----------------------------------------------------------- the specs -- */

const t = (fr: string, en: string): L => ({ fr, en });

export const ASSIGNMENTS: Record<string, Assignment> = {
  "dtc-01": {
    lessonId: "dtc-01",
    title: t("Ta vision personnelle (version 1)", "Your personal vision (version 1)"),
    fields: [
      { key: "who", kind: "text", minSentences: 2, label: t("Qui je veux devenir (une personne, pas un titre)", "Who I want to become (a person, not a title)") },
      { key: "work", kind: "text", minSentences: 2, label: t("Le genre de travail que je veux faire", "The kind of work I want to do") },
      { key: "problems", kind: "text", minSentences: 2, label: t("Les problèmes auxquels je veux contribuer", "The problems I want to contribute to") },
      { key: "skills", kind: "text", minSentences: 2, label: t("Les compétences qu'il me manque", "The skills I'm missing") },
      { key: "day", kind: "text", minSentences: 2, label: t("Une journée ordinaire dans cinq ans", "An ordinary day five years from now") },
      { key: "meOrOthers", kind: "confirm", label: t("J'ai examiné au moins une réponse avec la question « est-ce que c'est moi qui veux ça ? »", "I checked at least one answer with the question \"is this something I want?\"") },
      { key: "reflection", kind: "text", optional: true, label: t("Réflexion (facultatif)", "Reflection (optional)") },
    ],
  },

  "dtc-02": {
    lessonId: "dtc-02",
    title: t("Ton inventaire personnel", "Your personal inventory"),
    fields: [
      { key: "knowledge", kind: "list", minItems: 5, label: t("Connaissances : sujets que tu comprends", "Knowledge: topics you understand") },
      {
        key: "skills", kind: "records", minItems: 3, label: t("Compétences, chacune avec une preuve", "Skills, each with proof"),
        fields: [
          { key: "skill", kind: "text", label: t("Compétence", "Skill") },
          { key: "proof", kind: "text", label: t("Preuve : ce que tu as fait, pour qui, quand", "Proof: what you did, for whom, when") },
        ],
      },
      {
        key: "experiences", kind: "records", minItems: 3, label: t("Expériences", "Experiences"),
        fields: [
          { key: "experience", kind: "text", label: t("Expérience", "Experience") },
          { key: "learned", kind: "text", label: t("Ce qu'elle t'a appris", "What it taught you") },
        ],
      },
      { key: "interests", kind: "list", minItems: 3, label: t("Intérêts", "Interests") },
      {
        key: "gaps", kind: "records", minItems: 3, label: t("Lacunes par rapport à ta vision", "Gaps for your vision"),
        fields: [
          { key: "gap", kind: "text", label: t("Compétence qui manque", "Missing skill") },
          { key: "action", kind: "text", label: t("La plus petite action cette semaine", "The smallest action this week") },
        ],
      },
      { key: "linkedToVision", kind: "confirm", label: t("Mes lacunes partent de la vision écrite en vidéo 1", "My gaps come from the vision I wrote in video 1") },
    ],
  },

  "dtc-03": {
    lessonId: "dtc-03",
    title: t("Ton journal de cinq problèmes", "Your five-problem journal"),
    fields: [
      {
        key: "problems", kind: "records", minItems: 5, label: t("Problèmes observés", "Observed problems"),
        fields: [
          { key: "problem", kind: "text", label: t("Le problème, en une phrase, sans solution", "The problem, in one sentence, no solution") },
          { key: "who", kind: "text", label: t("Qui le vit, précisément", "Who experiences it, precisely") },
          {
            key: "frequency", kind: "choice", label: t("Fréquence", "How often"),
            options: [
              { value: "daily", label: t("Chaque jour", "Daily") },
              { value: "weekly", label: t("Chaque semaine", "Weekly") },
              { value: "monthly", label: t("Chaque mois", "Monthly") },
              { value: "rare", label: t("Rarement", "Rarely") },
            ],
          },
          { key: "workaround", kind: "text", label: t("Ce que les gens font aujourd'hui, et ce que ça coûte", "What people do today, and what it costs") },
          {
            key: "source", kind: "choice", label: t("Comment tu l'as observé", "How you observed it"),
            options: [
              { value: "seen", label: t("Vu moi-même", "Saw it myself") },
              { value: "told", label: t("Raconté par quelqu'un", "Someone told me") },
              { value: "lived", label: t("Vécu personnellement", "Lived it") },
            ],
          },
          { key: "why", kind: "text", label: t("Symptôme ou cause : au moins un « pourquoi »", "Symptom or cause: at least one \"why\"") },
          { key: "conversation", kind: "bool", label: t("Appuyé par une conversation avec une personne concernée", "Backed by a conversation with someone affected") },
        ],
        ticked: { field: "conversation", min: 2, label: t("Au moins deux problèmes appuyés par une conversation", "At least two problems backed by a conversation") },
      },
      { key: "noSolutions", kind: "confirm", label: t("Je n'ai proposé aucune solution dans ce journal", "I proposed no solutions in this journal") },
    ],
  },

  "dtc-04": {
    lessonId: "dtc-04",
    title: t("Ta page solution", "Your solution page"),
    fields: [
      { key: "problem", kind: "text", minSentences: 1, label: t("Le problème choisi, et pourquoi", "The problem you chose, and why") },
      { key: "customer", kind: "text", minSentences: 2, label: t("Le client précis", "The specific customer") },
      { key: "value", kind: "text", minChars: 20, label: t("La proposition de valeur, en une phrase", "The value proposition, in one sentence") },
      { key: "delivery", kind: "text", minSentences: 1, label: t("La livraison", "Delivery") },
      { key: "payment", kind: "text", minSentences: 1, label: t("Le paiement : qui, combien, quand, comment", "Payment: who, how much, when, how") },
      { key: "unitCost", kind: "text", mustContainNumber: true, label: t("Coût estimé d'une unité", "Estimated cost of one unit") },
      {
        key: "assumptions", kind: "records", minItems: 5, label: t("Hypothèses", "Assumptions"),
        fields: [
          { key: "assumption", kind: "text", label: t("Hypothèse", "Assumption") },
          { key: "riskiest", kind: "bool", label: t("La plus risquée", "The riskiest") },
        ],
        ticked: { field: "riskiest", exactly: 1, label: t("Exactement une hypothèse marquée comme la plus risquée", "Exactly one assumption marked as the riskiest") },
      },
      { key: "riskiestWhy", kind: "text", minSentences: 1, label: t("Pourquoi c'est la plus risquée", "Why it is the riskiest") },
    ],
  },

  "dtc-05": {
    lessonId: "dtc-05",
    title: t("Ton filtre de projet", "Your project filter"),
    fields: [
      {
        key: "projects", kind: "records", minItems: 2, label: t("Tes projets et idées", "Your projects and ideas"),
        fields: [
          { key: "name", kind: "text", label: t("Projet", "Project") },
          { key: "value", kind: "score", label: t("Valeur réelle (1–3)", "Real value (1–3)") },
          { key: "direction", kind: "score", label: t("Lien avec ta direction (1–3)", "Link to your direction (1–3)") },
          { key: "edge", kind: "score", label: t("Avantage personnel (1–3)", "Personal edge (1–3)") },
          { key: "durability", kind: "score", label: t("Durabilité (1–3)", "Durability (1–3)") },
          { key: "honesty", kind: "score", label: t("Honnêteté (1–3)", "Honesty (1–3)") },
          { key: "chosen", kind: "bool", label: t("Projet choisi", "Chosen project") },
        ],
        ticked: { field: "chosen", exactly: 1, label: t("Exactement un projet choisi", "Exactly one project chosen") },
        forbid: { when: "chosen", field: "honesty", value: 1, label: t("Un projet noté 1 en honnêteté ne peut pas être choisi", "A project scored 1 on honesty cannot be chosen") },
      },
      { key: "justification", kind: "text", minSentences: 3, label: t("Pourquoi celui-là, et ce que tu mets de côté", "Why this one, and what you're setting aside") },
      { key: "referencesEarlierWork", kind: "confirm", label: t("Ma justification s'appuie sur ma vision (vidéo 1) et mon inventaire (vidéo 2)", "My justification draws on my vision (video 1) and inventory (video 2)") },
      { key: "later", kind: "text", optional: true, label: t("Liste « plus tard », avec une date", "\"Later\" list, with a date") },
    ],
  },

  "dtc-06": {
    lessonId: "dtc-06",
    title: t("Ton plan de test sur 14 jours", "Your 14-day test plan"),
    fields: [
      { key: "assumption", kind: "text", minSentences: 1, label: t("Hypothèse testée", "Assumption tested") },
      { key: "test", kind: "text", minSentences: 1, label: t("Le test : quoi, avec qui, combien de fois, pendant combien de temps", "The test: what, with whom, how many times, for how long") },
      { key: "criterion", kind: "text", mustContainNumber: true, label: t("Critère de réussite chiffré, écrit avant de commencer", "Numeric success criterion, written before starting") },
      { key: "budget", kind: "text", minSentences: 1, label: t("Ce que tu dépenses au maximum, et ce que tu ne feras pas", "The most you'll spend, and what you won't do") },
      { key: "honesty", kind: "confirm", label: t("Mon test ne prétend pas qu'un produit existe s'il n'existe pas, et ne fait payer personne pour quelque chose que je ne livrerai pas", "My test doesn't pretend a product exists when it doesn't, and takes no payment for anything I won't deliver") },
      { key: "result", kind: "text", mustContainNumber: true, label: t("Résultat chiffré, comparé au critère", "Numeric result, compared with the criterion") },
      { key: "feedback", kind: "list", minItems: 5, label: t("Retours, avec les mots des personnes", "Feedback, in people's own words") },
      {
        key: "decision", kind: "choice", label: t("Décision", "Decision"),
        options: [
          { value: "continue", label: t("Continuer", "Continue") },
          { value: "adjust", label: t("Ajuster", "Adjust") },
          { value: "stop", label: t("Arrêter", "Stop") },
        ],
      },
      { key: "decisionWhy", kind: "text", minSentences: 1, label: t("Pourquoi cette décision", "Why this decision") },
    ],
  },
};

/* ------------------------------------------------------------- limits -- */

export const MAX_TEXT = 5000;
export const MAX_ITEMS = 50;

/** Thrown for a malformed submission — wrong types, unknown fields, oversize.
 *  An answer that is merely incomplete is NOT this: it is saved, and the
 *  report says what is missing. */
export class InvalidAnswers extends Error {}

/* ----------------------------------------------------------- checking -- */

/** Sentences with at least two words. Deliberately forgiving: it exists to
 *  catch a one-word answer, not to grade prose. */
export function countSentences(text: string): number {
  return text
    .split(/[.!?…]+(?:\s+|$)|\n+/u)
    .map((s) => s.trim())
    .filter((s) => s.split(/\s+/u).filter(Boolean).length >= 2).length;
}

const msg = {
  missing: t("à remplir", "needs filling in"),
  fewSentences: (n: number) => t(`au moins ${n} phrase(s)`, `at least ${n} sentence(s)`),
  fewChars: (n: number) => t(`au moins ${n} caractères`, `at least ${n} characters`),
  number: t("doit contenir un nombre en chiffres (par exemple 30)", "must contain a number in digits (for example 30)"),
  confirm: t("à cocher", "needs ticking"),
  fewItems: (n: number) => t(`au moins ${n} élément(s)`, `at least ${n} item(s)`),
  incompleteItem: (i: number) => t(`l'élément ${i} est incomplet`, `item ${i} is incomplete`),
  ok: t("ok", "ok"),
};

function isFilledText(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

/** Validates the SHAPE of a submission and throws InvalidAnswers if a value
 *  has the wrong type or is unknown. Returns a normalised copy. */
export function normaliseAnswers(a: Assignment, raw: unknown): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new InvalidAnswers("answers must be an object");
  const input = raw as Record<string, unknown>;
  const known = new Set(a.fields.map((f) => f.key));
  for (const k of Object.keys(input)) if (!known.has(k)) throw new InvalidAnswers(`unknown field: ${k}`);

  const out: Record<string, unknown> = {};
  for (const f of a.fields) {
    const v = input[f.key];
    if (v === undefined || v === null) continue;
    out[f.key] = f.kind === "list" ? normaliseList(f.key, v) : f.kind === "records" ? normaliseRecords(f, v) : normaliseScalar(f, v, f.key);
  }
  return out;
}

function normaliseScalar(f: ScalarField, v: unknown, path: string): unknown {
  switch (f.kind) {
    case "text":
      if (typeof v !== "string") throw new InvalidAnswers(`${path} must be text`);
      if (v.length > MAX_TEXT) throw new InvalidAnswers(`${path} is longer than ${MAX_TEXT} characters`);
      return v;
    case "choice":
      if (typeof v !== "string" || !f.options.some((o) => o.value === v)) throw new InvalidAnswers(`${path} is not one of the options`);
      return v;
    case "score":
      if (v !== 1 && v !== 2 && v !== 3) throw new InvalidAnswers(`${path} must be 1, 2 or 3`);
      return v;
    case "bool":
    case "confirm":
      if (typeof v !== "boolean") throw new InvalidAnswers(`${path} must be true or false`);
      return v;
  }
}

function normaliseList(path: string, v: unknown): string[] {
  if (!Array.isArray(v)) throw new InvalidAnswers(`${path} must be a list`);
  if (v.length > MAX_ITEMS) throw new InvalidAnswers(`${path} has more than ${MAX_ITEMS} items`);
  return v.map((item, i) => {
    if (typeof item !== "string") throw new InvalidAnswers(`${path}[${i}] must be text`);
    if (item.length > MAX_TEXT) throw new InvalidAnswers(`${path}[${i}] is too long`);
    return item;
  });
}

function normaliseRecords(f: RecordsField, v: unknown): Record<string, unknown>[] {
  if (!Array.isArray(v)) throw new InvalidAnswers(`${f.key} must be a list`);
  if (v.length > MAX_ITEMS) throw new InvalidAnswers(`${f.key} has more than ${MAX_ITEMS} items`);
  const keys = new Set(f.fields.map((s) => s.key));
  return v.map((rec, i) => {
    if (typeof rec !== "object" || rec === null || Array.isArray(rec)) throw new InvalidAnswers(`${f.key}[${i}] must be an object`);
    const r = rec as Record<string, unknown>;
    for (const k of Object.keys(r)) if (!keys.has(k)) throw new InvalidAnswers(`unknown field: ${f.key}[${i}].${k}`);
    const out: Record<string, unknown> = {};
    for (const s of f.fields) {
      const val = r[s.key];
      if (val === undefined || val === null) continue;
      out[s.key] = normaliseScalar(s, val, `${f.key}[${i}].${s.key}`);
    }
    return out;
  });
}

/** Runs the completion checks on normalised answers. Never throws. */
export function evaluate(a: Assignment, answers: Record<string, unknown>, locale: Locale): Evaluation {
  const report: CheckResult[] = [];
  const push = (field: string, ok: boolean, m: L) => report.push({ field, ok, message: m[locale] });

  for (const f of a.fields) {
    const v = answers[f.key];
    if (f.kind === "list") {
      const filled = Array.isArray(v) ? (v as string[]).filter(isFilledText).length : 0;
      if (f.optional && filled === 0) continue;
      push(f.key, filled >= f.minItems, filled >= f.minItems ? msg.ok : msg.fewItems(f.minItems));
      continue;
    }
    if (f.kind === "records") {
      const recs = Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
      // A record counts only when every one of its fields is filled in.
      const complete = recs.filter((r) => f.fields.every((s) => scalarFilled(s, r[s.key])));
      push(f.key, complete.length >= f.minItems, complete.length >= f.minItems ? msg.ok : msg.fewItems(f.minItems));
      const firstIncomplete = recs.findIndex((r) => !f.fields.every((s) => scalarFilled(s, r[s.key])));
      if (firstIncomplete >= 0 && recs.length > 0) push(`${f.key}[${firstIncomplete}]`, false, msg.incompleteItem(firstIncomplete + 1));
      if (f.ticked) {
        const n = complete.filter((r) => r[f.ticked!.field] === true).length;
        const ok = f.ticked.exactly !== undefined ? n === f.ticked.exactly : n >= (f.ticked.min ?? 1);
        push(`${f.key}.${f.ticked.field}`, ok, f.ticked.label);
      }
      if (f.forbid) {
        const bad = complete.some((r) => r[f.forbid!.when] === true && r[f.forbid!.field] === f.forbid!.value);
        push(`${f.key}.${f.forbid.field}`, !bad, f.forbid.label);
      }
      continue;
    }
    // Scalar.
    if (f.kind === "text") {
      const filled = isFilledText(v);
      if (f.optional && !filled) continue;
      if (!filled) { push(f.key, false, msg.missing); continue; }
      const text = v as string;
      if (f.minSentences && countSentences(text) < f.minSentences) { push(f.key, false, msg.fewSentences(f.minSentences)); continue; }
      if (f.minChars && text.trim().length < f.minChars) { push(f.key, false, msg.fewChars(f.minChars)); continue; }
      if (f.mustContainNumber && !/\d/u.test(text)) { push(f.key, false, msg.number); continue; }
      push(f.key, true, msg.ok);
    } else if (f.kind === "confirm") {
      push(f.key, v === true, v === true ? msg.ok : msg.confirm);
    } else if (f.kind === "choice") {
      if (f.optional && v === undefined) continue;
      push(f.key, typeof v === "string", typeof v === "string" ? msg.ok : msg.missing);
    } else if (f.kind === "score") {
      push(f.key, typeof v === "number", typeof v === "number" ? msg.ok : msg.missing);
    }
    // A plain bool on its own is information, not a check.
  }

  return { meetsCriteria: report.every((r) => r.ok), report };
}

function scalarFilled(s: ScalarField, v: unknown): boolean {
  switch (s.kind) {
    case "text": return s.optional === true || isFilledText(v);
    case "choice": return typeof v === "string";
    case "score": return typeof v === "number";
    case "bool": return true; // unticked is a valid answer
    case "confirm": return v === true;
  }
}

/** The assignment as the browser renders it: labels in one language. */
export function publicAssignment(a: Assignment, locale: Locale) {
  const scalar = (s: ScalarField) => ({
    key: s.key,
    kind: s.kind,
    label: s.label[locale],
    ...(s.kind === "choice" ? { options: s.options.map((o) => ({ value: o.value, label: o.label[locale] })) } : {}),
    ...("optional" in s && s.optional ? { optional: true } : {}),
    // The checks themselves, so the learner knows what is asked before
    // saving. These are the criteria, not answers: there is nothing to copy.
    ...(s.kind === "text" && s.minSentences ? { minSentences: s.minSentences } : {}),
    ...(s.kind === "text" && s.minChars ? { minChars: s.minChars } : {}),
    ...(s.kind === "text" && s.mustContainNumber ? { mustContainNumber: true } : {}),
  });
  return {
    title: a.title[locale],
    fields: a.fields.map((f) =>
      f.kind === "list"
        ? { key: f.key, kind: f.kind, label: f.label[locale], minItems: f.minItems }
        : f.kind === "records"
          ? {
              key: f.key, kind: f.kind, label: f.label[locale], minItems: f.minItems, fields: f.fields.map(scalar),
              rules: [f.ticked?.label[locale], f.forbid?.label[locale]].filter((r): r is string => Boolean(r)),
            }
          : scalar(f),
    ),
  };
}
