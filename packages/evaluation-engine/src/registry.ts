import { NotFoundError, ValidationError } from "@harmony/shared";
import type { ReferenceMaterial, Rubric } from "./types.js";

/**
 * Where rubrics and reference materials come from.
 *
 * An interface rather than a table so the expert intelligence layer can later back
 * it with versioned, expert-approved records in the database without the engine
 * changing. The in-memory implementation is what this milestone ships with.
 */
export interface ResourceRegistry {
  listRubrics(): Rubric[];
  /** Latest non-retired version when `version` is omitted. */
  getRubric(id: string, version?: number): Rubric;
  getReference(id: string): ReferenceMaterial;
}

export class InMemoryRegistry implements ResourceRegistry {
  private readonly rubrics: Rubric[];
  private readonly references = new Map<string, ReferenceMaterial>();

  constructor(rubrics: Rubric[], references: ReferenceMaterial[]) {
    for (const r of references) this.references.set(r.id, r);
    for (const r of rubrics) assertWellFormedRubric(r, this.references);
    this.rubrics = [...rubrics];
  }

  listRubrics(): Rubric[] {
    return this.rubrics.filter((r) => r.status !== "retired");
  }

  getRubric(id: string, version?: number): Rubric {
    const candidates = this.rubrics.filter((r) => r.id === id);
    if (version !== undefined) {
      const exact = candidates.find((r) => r.version === version);
      if (!exact) throw new NotFoundError(`Rubric ${id} v${version}`);
      if (exact.status === "retired") throw new ValidationError(`Rubric ${id} v${version} is retired`);
      return exact;
    }
    const latest = candidates
      .filter((r) => r.status !== "retired")
      .sort((a, b) => b.version - a.version)[0];
    if (!latest) throw new NotFoundError(`Rubric ${id}`);
    return latest;
  }

  getReference(id: string): ReferenceMaterial {
    const ref = this.references.get(id);
    if (!ref) throw new NotFoundError(`Reference material ${id}`);
    return ref;
  }
}

/** A malformed rubric is a deployment error, so it fails at startup, not mid-request. */
export function assertWellFormedRubric(r: Rubric, refs: Map<string, ReferenceMaterial>): void {
  const where = `Rubric ${r.id} v${r.version}`;
  if (r.criteria.length === 0) throw new Error(`${where} has no criteria`);
  const ids = new Set<string>();
  for (const c of r.criteria) {
    if (ids.has(c.id)) throw new Error(`${where} repeats criterion ${c.id}`);
    ids.add(c.id);
    if (!(c.weight > 0)) throw new Error(`${where} criterion ${c.id} needs a positive weight`);
  }
  if (r.passThreshold < 0 || r.passThreshold > 100) throw new Error(`${where} passThreshold out of range`);
  if (r.status === "approved" && !r.approval) throw new Error(`${where} is approved but records no approver`);
  for (const id of r.referenceIds) {
    if (!refs.has(id)) throw new Error(`${where} names unknown reference ${id}`);
  }
}
