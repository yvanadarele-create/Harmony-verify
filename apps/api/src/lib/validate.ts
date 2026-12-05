/**
 * A small structural validator.
 *
 * Written rather than installed because the repository runs with no runtime
 * dependencies beyond the database driver, and because every rule we need is
 * here in 150 readable lines. It collects every problem rather than throwing
 * on the first, so a caller fixing a request sees the whole list at once.
 */

export interface Issue {
  path: string;
  message: string;
}

export class ValidationError extends Error {
  readonly issues: Issue[];
  constructor(issues: Issue[]) {
    super(`Validation failed: ${issues.map((i) => `${i.path} ${i.message}`).join("; ")}`);
    this.name = "ValidationError";
    this.issues = issues;
  }
}

export interface Ctx {
  issues: Issue[];
}

export type Check<T> = (value: unknown, path: string, ctx: Ctx) => T;

const fail = <T>(ctx: Ctx, path: string, message: string, fallback: T): T => {
  ctx.issues.push({ path, message });
  return fallback;
};

export function parse<T>(check: Check<T>, value: unknown): T {
  const ctx: Ctx = { issues: [] };
  const out = check(value, "$", ctx);
  if (ctx.issues.length > 0) throw new ValidationError(ctx.issues);
  return out;
}

export function tryParse<T>(check: Check<T>, value: unknown): { ok: true; value: T } | { ok: false; issues: Issue[] } {
  const ctx: Ctx = { issues: [] };
  const out = check(value, "$", ctx);
  return ctx.issues.length > 0 ? { ok: false, issues: ctx.issues } : { ok: true, value: out };
}

/* --- scalars ------------------------------------------------------------ */

export const str = (opts: { min?: number; max?: number; pattern?: RegExp; trim?: boolean } = {}): Check<string> =>
  (v, p, ctx) => {
    if (typeof v !== "string") return fail(ctx, p, "must be a string", "");
    const s = opts.trim === false ? v : v.trim();
    if (opts.min !== undefined && s.length < opts.min) return fail(ctx, p, `must be at least ${opts.min} characters`, s);
    if (opts.max !== undefined && s.length > opts.max) return fail(ctx, p, `must be at most ${opts.max} characters`, s);
    if (opts.pattern && !opts.pattern.test(s)) return fail(ctx, p, "is not in the expected format", s);
    return s;
  };

export const email = (): Check<string> => (v, p, ctx) => {
  const s = str({ max: 320 })(v, p, ctx);
  if (s !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return fail(ctx, p, "must be an email address", s);
  return s.toLowerCase();
};

export const num = (opts: { min?: number; max?: number; int?: boolean } = {}): Check<number> =>
  (v, p, ctx) => {
    const n = typeof v === "number" ? v : Number.NaN;
    if (!Number.isFinite(n)) return fail(ctx, p, "must be a number", 0);
    if (opts.int === true && !Number.isInteger(n)) return fail(ctx, p, "must be a whole number", n);
    if (opts.min !== undefined && n < opts.min) return fail(ctx, p, `must be at least ${opts.min}`, n);
    if (opts.max !== undefined && n > opts.max) return fail(ctx, p, `must be at most ${opts.max}`, n);
    return n;
  };

export const bool = (): Check<boolean> => (v, p, ctx) =>
  typeof v === "boolean" ? v : fail(ctx, p, "must be true or false", false);

export const uuid = (): Check<string> =>
  str({ pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i });

export const oneOf = <const T extends readonly string[]>(values: T): Check<T[number]> =>
  (v, p, ctx) => {
    if (typeof v === "string" && (values as readonly string[]).includes(v)) return v as T[number];
    return fail(ctx, p, `must be one of ${values.join(", ")}`, values[0] as T[number]);
  };

/* --- composites --------------------------------------------------------- */

export const nullable = <T>(inner: Check<T>): Check<T | null> =>
  (v, p, ctx) => (v === null || v === undefined ? null : inner(v, p, ctx));

export const withDefault = <T>(inner: Check<T>, fallback: T): Check<T> =>
  (v, p, ctx) => (v === undefined || v === null ? fallback : inner(v, p, ctx));

/**
 * Substitutes `fallback` when the inner check finds anything wrong, instead of
 * recording an issue.
 *
 * Use this ONLY for parsing output we did not write — a model reply, where one
 * malformed enum should degrade that field rather than discard a whole
 * evaluation. Never use it on a request body: a customer sending a bad value
 * needs to be told, not quietly corrected into something they did not ask for.
 */
export const orElse = <T>(inner: Check<T>, fallback: T): Check<T> =>
  (v, p, _ctx) => {
    const sub: Ctx = { issues: [] };
    const out = inner(v, p, sub);
    return sub.issues.length > 0 ? fallback : out;
  };

export const arr = <T>(inner: Check<T>, opts: { min?: number; max?: number } = {}): Check<T[]> =>
  (v, p, ctx) => {
    if (!Array.isArray(v)) return fail(ctx, p, "must be an array", []);
    if (opts.min !== undefined && v.length < opts.min) fail(ctx, p, `must have at least ${opts.min} entries`, null);
    if (opts.max !== undefined && v.length > opts.max) fail(ctx, p, `must have at most ${opts.max} entries`, null);
    return v.slice(0, opts.max ?? v.length).map((item, i) => inner(item, `${p}[${i}]`, ctx));
  };

type Shape = Record<string, Check<unknown>>;
type Infer<S extends Shape> = { [K in keyof S]: S[K] extends Check<infer T> ? T : never };

export const obj = <S extends Shape>(shape: S): Check<Infer<S>> =>
  (v, p, ctx) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      ctx.issues.push({ path: p, message: "must be an object" });
      // Still walk the shape so every missing field is reported in one pass.
      const empty = {} as Record<string, unknown>;
      for (const key of Object.keys(shape)) empty[key] = undefined;
      v = empty;
    }
    const src = v as Record<string, unknown>;
    const out = {} as Record<string, unknown>;
    for (const [key, check] of Object.entries(shape)) {
      out[key] = check(src[key], p === "$" ? key : `${p}.${key}`, ctx);
    }
    return out as Infer<S>;
  };
