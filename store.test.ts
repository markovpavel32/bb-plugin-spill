import { mkdir, mkdtemp, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listThreadLogs, sweepThreadStorage, threadSpillDir } from "./store";

const ID_OLD = "20261130T100000Z-aaaaaa";
const ID_NEW = "20261130T110000Z-bbbbbb";

const created: string[] = [];

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "spill-store-"));
  created.push(dir);
  return dir;
}

async function writeLog(dir: string, id: string, ageHours: number): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${id}.log`), "out\n");
  await writeFile(
    join(dir, `${id}.meta`),
    `started_at=2026-11-30T10:00:00Z\nexit_code=1\nbytes=4\nlines=1\nfinished_at=2026-11-30T10:00:05Z\n`,
  );
  const when = new Date(Date.now() - ageHours * 3600 * 1000);
  await utimes(join(dir, `${id}.log`), when, when);
  await utimes(join(dir, `${id}.meta`), when, when);
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("threadSpillDir", () => {
  it("joins only validated thread ids", () => {
    expect(threadSpillDir("/data/thread-storage", "thr_abc")).toBe("/data/thread-storage/thr_abc/spill");
    expect(() => threadSpillDir("/data/thread-storage", "../../etc")).toThrow(/invalid thread id/);
  });
});

describe("listThreadLogs", () => {
  it("returns logs oldest first and ignores foreign files", async () => {
    const root = await scratch();
    const dir = join(root, "thr_one", "spill");
    await writeLog(dir, ID_NEW, 0);
    await writeLog(dir, ID_OLD, 2);
    await writeFile(join(dir, "notes.txt"), "ignore me");
    await writeFile(join(dir, "20261130T120000Z-cccccc.meta"), "exit_code=0\n");

    const logs = await listThreadLogs(dir);
    expect(logs.map((entry) => entry.id)).toEqual([ID_OLD, ID_NEW]);
    expect(logs[1]).toMatchObject({ exitCode: 1, bytes: 4, lines: 1 });
    expect(logs[0].ageMs).toBeGreaterThan(logs[1].ageMs);
  });

  it("returns an empty list for a thread that never spilled", async () => {
    expect(await listThreadLogs(join(await scratch(), "thr_none", "spill"))).toEqual([]);
  });
});

describe("sweepThreadStorage", () => {
  it("removes only expired logs and their sidecars", async () => {
    const root = await scratch();
    const oldDir = join(root, "thr_old", "spill");
    const freshDir = join(root, "thr_fresh", "spill");
    await writeLog(oldDir, ID_OLD, 10);
    await writeLog(freshDir, ID_NEW, 0);

    const result = await sweepThreadStorage(root, 6);

    expect(result.removed).toBe(2); // the old .log and its .meta
    expect(await readdir(oldDir)).toEqual([]);
    expect((await readdir(freshDir)).sort()).toEqual([`${ID_NEW}.log`, `${ID_NEW}.meta`]);
    expect((await stat(join(freshDir, `${ID_NEW}.log`))).size).toBe(4);
  });

  it("is a no-op when thread storage does not exist", async () => {
    expect(await sweepThreadStorage(join(await scratch(), "missing"), 6)).toEqual({
      scanned: 0,
      removed: 0,
      threadIds: [],
    });
  });
});
