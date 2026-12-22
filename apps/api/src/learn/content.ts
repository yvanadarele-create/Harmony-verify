import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Queryable } from "../db/pool.ts";
import { ASSIGNMENTS, type Locale } from "./assignments.ts";
import { SERIES_PRODUCT } from "./platform.ts";

/**
 * Lesson content comes from the production documents in
 * docs/direction-to-creation/videos — one file per video and language. The
 * import reads what a learner needs from each (title, central question,
 * objective, the spoken script) and leaves the production notes behind.
 *
 * One rule is enforced here rather than remembered: a lesson whose script
 * still contains a passage reserved for the founder's own story cannot be
 * published. The scripts mark those passages instead of inventing a story,
 * and a learner must never see a placeholder where a real experience belongs.
 */

export const FOUNDER_MARKER = /À COMPLÉTER PAR YVANA|TO BE COMPLETED BY YVANA/u;

export interface ParsedLesson {
  id: string;
  locale: Locale;
  series: string;
  stage: string;
  position: number;
  access: "free" | "paid";
  title: string;
  centralQuestion: string;
  objective: string;
  durationLabel: string | null;
  bodyMd: string;
  file: string;
}

export class ContentError extends Error {}

export function parseLessonFile(file: string, text: string): ParsedLesson {
  const src = text.replace(/\r\n/g, "\n");
  const fm = /^---\n([\s\S]*?)\n---\n/u.exec(src);
  if (!fm) throw new ContentError(`${file}: no front matter`);
  const meta: Record<string, string> = {};
  for (const line of (fm[1] as string).split("\n")) {
    const m = /^([a-z_]+):\s*(.*)$/u.exec(line);
    if (!m) continue;
    // Drop a trailing comment, then surrounding quotes.
    meta[m[1] as string] = (m[2] as string).replace(/\s+#.*$/u, "").trim().replace(/^"(.*)"$/u, "$1");
  }
  const need = (k: string): string => {
    const v = meta[k];
    if (!v) throw new ContentError(`${file}: front matter has no ${k}`);
    return v;
  };

  const locale = need("locale");
  if (locale !== "fr" && locale !== "en") throw new ContentError(`${file}: locale must be fr or en`);
  const access = need("access");
  if (access !== "free" && access !== "paid") throw new ContentError(`${file}: access must be free or paid`);
  const position = Number.parseInt(need("position"), 10);
  if (!Number.isInteger(position) || position < 1) throw new ContentError(`${file}: bad position`);

  const body = src.slice(fm[0].length);
  const titleLine = /^# (.+)$/mu.exec(body)?.[1] ?? "";
  const title = titleLine.includes("—") ? titleLine.split("—").slice(1).join("—").trim() : titleLine.trim();
  if (!title) throw new ContentError(`${file}: no title`);

  const field = (labels: string[]): string => {
    for (const label of labels) {
      const m = new RegExp(`^\\*\\*${label}\\s*:\\*\\*\\s*(.+)$`, "mu").exec(body);
      if (m) return (m[1] as string).trim();
    }
    throw new ContentError(`${file}: missing ${labels[0]}`);
  };
  const centralQuestion = field(locale === "fr" ? ["Question centrale"] : ["Central question"]);
  const objective = field(locale === "fr" ? ["Objectif d'apprentissage"] : ["Learning objective"]);

  const script = locale === "fr"
    ? section(body, /^## 3\. Script complet\b.*$/mu, /^## 4\./mu)
    : section(body, /^## Full script\b.*$/mu, /^## On-screen text/mu);
  if (!script) throw new ContentError(`${file}: no script section`);

  return {
    id: need("id"),
    locale,
    series: need("series"),
    stage: need("stage"),
    position,
    access,
    title,
    centralQuestion,
    objective,
    durationLabel: meta["duration_target"] ?? null,
    bodyMd: learnerScript(script),
    file,
  };
}

function section(body: string, start: RegExp, end: RegExp): string | null {
  const s = start.exec(body);
  if (!s) return null;
  const rest = body.slice(s.index + s[0].length);
  const e = end.exec(rest);
  return (e ? rest.slice(0, e.index) : rest).trim();
}

/**
 * The script as a learner reads it: delivery cues like "[pause]" and scene
 * timings removed, the words kept. Founder placeholders are KEPT, so the
 * publish check can see them; they are never shown, because a lesson that
 * still has one cannot be published.
 */
export function learnerScript(script: string): string {
  return script
    .split("\n")
    // Production asides at the top of the script ("*Indications…*").
    .filter((line) => !/^\*[^*].*\*$/u.test(line.trim()))
    // Delivery cues on a line of their own.
    .filter((line) => !/^\[[^\]]+\]$/u.test(line.trim()))
    // Scene timings: "### Scène 1 — Accroche (0:00 – 0:20)" → "### Accroche".
    .map((line) => line.replace(/^(###)\s+(?:Scène|Scene)\s+\d+\s+—\s+(.*?)(?:\s+\([\d:–\- ]+\))?\s*$/u, "$1 $2"))
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export async function readLessonDir(dir: string): Promise<ParsedLesson[]> {
  const files = (await readdir(dir)).filter((f) => /^\d{2}-.+\.(fr|en)\.md$/u.test(f)).sort();
  const out: ParsedLesson[] = [];
  for (const f of files) out.push(parseLessonFile(f, await readFile(join(dir, f), "utf8")));
  // The English adaptations share the French production timings and do not
  // repeat them; borrow the French label rather than show none.
  for (const l of out) {
    if (l.durationLabel === null) l.durationLabel = out.find((o) => o.id === l.id && o.durationLabel !== null)?.durationLabel ?? null;
  }
  return out;
}

export interface ImportOutcome {
  id: string;
  locale: Locale;
  action: "created" | "new-version" | "unchanged";
  version: number;
  founderPassagesPending: boolean;
}

/**
 * Writes lessons as the database owner. New lessons start as drafts; an
 * existing lesson keeps its status. Content that changed becomes a new
 * version — the old one stays, because submissions point at it.
 *
 * Refuses to put a founder placeholder into a lesson that is already
 * published: that would show it to learners.
 */
export async function importLessons(tx: Queryable, lessons: ParsedLesson[]): Promise<ImportOutcome[]> {
  await tx.query("SELECT set_config('harmony.content_author', 'on', true)");
  const outcomes: ImportOutcome[] = [];

  for (const l of lessons) {
    const assignment = ASSIGNMENTS[l.id];
    if (!assignment) throw new ContentError(`${l.file}: no assignment is defined for ${l.id}`);
    const pending = FOUNDER_MARKER.test(l.bodyMd);

    const existing = await tx.query<{ status: string; current_version: number }>(
      `SELECT status, current_version FROM learn_lessons WHERE id = $1 AND locale = $2`, [l.id, l.locale]);
    const prev = existing.rows[0];
    if (prev?.status === "published" && pending) {
      throw new ContentError(`${l.file}: ${l.id} is published, and this version still has a founder passage to complete`);
    }

    if (!prev) {
      await tx.query(
        `INSERT INTO learn_lessons (id, locale, series, stage, position, access, product, title,
                                    central_question, objective, duration_label)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [l.id, l.locale, l.series, l.stage, l.position, l.access, SERIES_PRODUCT, l.title,
         l.centralQuestion, l.objective, l.durationLabel]);
      await tx.query(
        `INSERT INTO learn_lesson_contents (lesson_id, locale, version, body_md, assignment)
         VALUES ($1, $2, 1, $3, $4)`, [l.id, l.locale, l.bodyMd, JSON.stringify(assignment)]);
      outcomes.push({ id: l.id, locale: l.locale, action: "created", version: 1, founderPassagesPending: pending });
      continue;
    }

    await tx.query(
      `UPDATE learn_lessons SET series = $3, stage = $4, position = $5, access = $6, title = $7,
              central_question = $8, objective = $9, duration_label = $10, updated_at = now()
        WHERE id = $1 AND locale = $2`,
      [l.id, l.locale, l.series, l.stage, l.position, l.access, l.title, l.centralQuestion, l.objective, l.durationLabel]);

    const latest = await tx.query<{ body_md: string; assignment: unknown }>(
      `SELECT body_md, assignment FROM learn_lesson_contents
        WHERE lesson_id = $1 AND locale = $2 AND version = $3`, [l.id, l.locale, prev.current_version]);
    const cur = latest.rows[0];
    const same = cur && cur.body_md === l.bodyMd && JSON.stringify(cur.assignment) === JSON.stringify(assignment);
    if (same) {
      outcomes.push({ id: l.id, locale: l.locale, action: "unchanged", version: prev.current_version, founderPassagesPending: pending });
      continue;
    }
    const next = prev.current_version + 1;
    await tx.query(
      `INSERT INTO learn_lesson_contents (lesson_id, locale, version, body_md, assignment)
       VALUES ($1, $2, $3, $4, $5)`, [l.id, l.locale, next, l.bodyMd, JSON.stringify(assignment)]);
    await tx.query(`UPDATE learn_lessons SET current_version = $3 WHERE id = $1 AND locale = $2`, [l.id, l.locale, next]);
    outcomes.push({ id: l.id, locale: l.locale, action: "new-version", version: next, founderPassagesPending: pending });
  }
  return outcomes;
}

/** Publishes a lesson in one language. Refuses while a founder passage is
 *  still marked in its current content. */
export async function publishLesson(tx: Queryable, id: string, locale: Locale): Promise<void> {
  await tx.query("SELECT set_config('harmony.content_author', 'on', true)");
  const { rows } = await tx.query<{ body_md: string }>(
    `SELECT c.body_md FROM learn_lessons l
       JOIN learn_lesson_contents c ON c.lesson_id = l.id AND c.locale = l.locale AND c.version = l.current_version
      WHERE l.id = $1 AND l.locale = $2`, [id, locale]);
  const row = rows[0];
  if (!row) throw new ContentError(`no lesson ${id} (${locale})`);
  if (FOUNDER_MARKER.test(row.body_md)) {
    throw new ContentError(
      `${id} (${locale}) still has a passage marked for the founder's own story. ` +
        `Fill it in with what really happened, or delete it, then import again.`);
  }
  await tx.query(
    `UPDATE learn_lessons SET status = 'published', published_at = coalesce(published_at, now()), updated_at = now()
      WHERE id = $1 AND locale = $2`, [id, locale]);
}
