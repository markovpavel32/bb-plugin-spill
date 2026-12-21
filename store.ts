/**
 * Disk side of Spill. Everything lives in the thread's own storage directory
 * (`<dataDir>/thread-storage/<threadId>/spill`), which the shell wrapper also
 * writes to, so the agent's logs are per-thread by construction and open in
 * BB's file preview through a `thread-storage` file target.
 *
 * Server-side reads only ever touch this server's own thread storage; a thread
 * whose shell runs on another host simply shows nothing here instead of mixing
 * two file systems.
 *
 * Hardening: a log directory or file that is a symlink is ignored, and only
 * regular files of a sane size are read. Thread storage is user-writable, so a
 * planted symlink or FIFO must never make the sweep follow it or block on it.
 */
import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { isExpired, isLogId, isThreadId, parseMeta, summarize, type SpillLog } from "./logic";

export const SPILL_SUBDIR = "spill";
/** A meta sidecar is a handful of short lines; anything bigger is not ours. */
const MAX_META_BYTES = 64 * 1024;

export function threadSpillDir(threadStorageRoot: string, threadId: string): string {
  if (!isThreadId(threadId)) throw new Error(`invalid thread id: ${threadId}`);
  return join(threadStorageRoot, threadId, SPILL_SUBDIR);
}

export function logPath(dir: string, id: string): string {
  if (!isLogId(id)) throw new Error(`invalid log id: ${id}`);
  return join(dir, `${id}.log`);
}

type LogEntry = { id: string; kind: "log" | "meta"; path: string; size: number; mtimeMs: number };

/**
 * Regular files of one spill dir, or [] when it is missing, not a directory,
 * or a symlink (`lstat`, never `stat`: following a planted link would let a
 * user-owned directory point the sweep at arbitrary files).
 */
async function spillEntries(dir: string): Promise<LogEntry[]> {
  const dirInfo = await lstat(dir).catch(() => null);
  if (dirInfo === null || !dirInfo.isDirectory()) return [];

  const names = await readdir(dir).catch(() => [] as string[]);
  const entries: LogEntry[] = [];
  for (const name of names) {
    const at = name.lastIndexOf(".");
    if (at <= 0) continue;
    const id = name.slice(0, at);
    const ext = name.slice(at + 1);
    if (!isLogId(id) || (ext !== "log" && ext !== "meta")) continue;
    const path = join(dir, name);
    const info = await lstat(path).catch(() => null);
    if (info === null || !info.isFile()) continue; // symlink, FIFO, directory
    entries.push({ id, kind: ext as "log" | "meta", path, size: info.size, mtimeMs: info.mtimeMs });
  }
  return entries;
}

/** Newest last. Unreadable or foreign files are skipped, never thrown. */
export async function listThreadLogs(dir: string, nowMs: number = Date.now()): Promise<SpillLog[]> {
  const entries = await spillEntries(dir);
  const logs = new Map<string, SpillLog>();
  // A log is the artifact; its sidecar only adds the exit code and counters.
  for (const entry of entries) {
    if (entry.kind !== "log") continue;
    logs.set(entry.id, {
      id: entry.id,
      exitCode: null,
      bytes: entry.size,
      lines: null,
      finishedAt: null,
      ageMs: nowMs - entry.mtimeMs,
    });
  }
  for (const entry of entries) {
    const existing = logs.get(entry.id);
    if (entry.kind !== "meta" || existing === undefined || entry.size > MAX_META_BYTES) continue;
    const text = await readFile(entry.path, "utf8").catch(() => "");
    logs.set(entry.id, { ...existing, ...parseMeta(text), bytes: existing.bytes });
  }
  return [...logs.values()].sort((left, right) => left.id.localeCompare(right.id));
}

export type SweepResult = { scanned: number; removed: number; threadIds: string[] };

/**
 * Delete this server's expired logs: every `<thread-storage>/<thread>/spill`
 * entry older than the TTL, plus the `.meta` sidecars left behind. Threads that
 * never wrote a log cost one failed readdir.
 */
export async function sweepThreadStorage(
  threadStorageRoot: string,
  ttlHours: number,
  nowMs: number = Date.now(),
): Promise<SweepResult> {
  const rootInfo = await lstat(threadStorageRoot).catch(() => null);
  if (rootInfo === null || !rootInfo.isDirectory()) return { scanned: 0, removed: 0, threadIds: [] };

  const threads = await readdir(threadStorageRoot).catch(() => [] as string[]);
  let scanned = 0;
  let removed = 0;
  const threadIds = new Set<string>();
  for (const threadId of threads) {
    if (!isThreadId(threadId)) continue;
    // A symlinked thread dir is not this server's thread storage.
    const threadInfo = await lstat(join(threadStorageRoot, threadId)).catch(() => null);
    if (threadInfo === null || !threadInfo.isDirectory()) continue;

    const entries = await spillEntries(join(threadStorageRoot, threadId, SPILL_SUBDIR));
    scanned += entries.length;
    for (const entry of entries) {
      if (!isExpired(entry.mtimeMs, nowMs, ttlHours)) continue;
      await rm(entry.path, { force: true }).catch(() => undefined);
      removed += 1;
      threadIds.add(threadId);
      // Removing the log invalidates its sidecar immediately.
      if (entry.kind === "log") {
        await rm(join(join(threadStorageRoot, threadId, SPILL_SUBDIR), `${entry.id}.meta`), {
          force: true,
        }).catch(() => undefined);
      }
    }
  }
  return { scanned, removed, threadIds: [...threadIds] };
}

export { summarize };
