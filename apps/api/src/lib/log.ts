/**
 * Structured logging to stdout, one JSON object per line.
 *
 * Healthcare-adjacent service: the redaction list is not decoration. Anything
 * whose key looks like a credential or like clinical material is replaced
 * before it is written, so a careless `log.info("x", { body })` cannot leak.
 */

export type Level = "debug" | "info" | "warn" | "error";

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SENSITIVE =
  /^(password|passwordhash|passwordsalt|token|tokenhash|secret|apikey|api_key|authorization|cookie|key|output|content|prompt|patient|phi)$/i;

/** Replaces sensitive values and truncates anything long enough to hide one. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[deep]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value.length > 300 ? `${value.slice(0, 300)}…[truncated]` : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE.test(k.replace(/[-_]/g, "")) ? "[redacted]" : redact(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(bound: Record<string, unknown>): Logger;
}

export function createLogger(
  minLevel: Level = (process.env["LOG_LEVEL"] as Level) || "info",
  bound: Record<string, unknown> = {},
  sink: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): Logger {
  const write = (level: Level, msg: string, fields?: Record<string, unknown>) => {
    if (ORDER[level] < (ORDER[minLevel] ?? 20)) return;
    const entry = {
      t: new Date().toISOString(),
      level,
      msg,
      ...(redact(bound) as Record<string, unknown>),
      ...(fields ? (redact(fields) as Record<string, unknown>) : {}),
    };
    sink(JSON.stringify(entry));
  };
  return {
    debug: (m, f) => write("debug", m, f),
    info: (m, f) => write("info", m, f),
    warn: (m, f) => write("warn", m, f),
    error: (m, f) => write("error", m, f),
    child: (extra) => createLogger(minLevel, { ...bound, ...extra }, sink),
  };
}

/** Discards everything. Used by tests so the suite stays readable. */
export const silentLogger: Logger = createLogger("error", {}, () => {});
