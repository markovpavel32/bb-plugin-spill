/**
 * Pure helpers shared by the backend and the header row. No I/O here, so the
 * bounded-surface rules (ids, sizes, TTL) are testable without a harness.
 */

/** `<UTC stamp>-<hex>`: the file name the shell wrapper writes. */
export const LOG_ID_PATTERN = /^\d{8}T\d{6}Z-[0-9a-f]{6}$/;
/** BB thread ids; also the only path segment we ever join into a log dir. */
export const THREAD_ID_PATTERN = /^thr_[A-Za-z0-9_]+$/;

export type SpillLog = {
  id: string;
  exitCode: number | null;
  bytes: number | null;
  lines: number | null;
  finishedAt: string | null;
  ageMs: number;
};

export type SpillSummary = {
  count: number;
  latest: SpillLog | null;
};

export function isLogId(value: string): boolean {
  return LOG_ID_PATTERN.test(value);
}

export function isThreadId(value: string): boolean {
  return THREAD_ID_PATTERN.test(value);
}

function numberOrNull(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * The wrapper's `.meta` sidecar: `key=value` lines. It deliberately holds no
 * argv and no cwd (a build command can carry a token), so it is safe to read
 * back and show in the UI.
 */
export function parseMeta(text: string): Omit<SpillLog, "id" | "ageMs"> {
  const fields = new Map<string, string>();
  for (const line of text.split("\n")) {
    const at = line.indexOf("=");
    if (at <= 0) continue;
    fields.set(line.slice(0, at), line.slice(at + 1));
  }
  return {
    exitCode: numberOrNull(fields.get("exit_code")),
    bytes: numberOrNull(fields.get("bytes")),
    lines: numberOrNull(fields.get("lines")),
    finishedAt: fields.get("finished_at") ?? null,
  };
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "?";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isExpired(modifiedMs: number, nowMs: number, ttlHours: number): boolean {
  return nowMs - modifiedMs > ttlHours * 60 * 60 * 1000;
}

export function summarize(logs: readonly SpillLog[]): SpillSummary {
  return { count: logs.length, latest: logs.length > 0 ? logs[logs.length - 1] : null };
}
