import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import plugin from "./server";

const exec = promisify(execFile);

const OLD_ID = "20261130T100000Z-aaaaaa";
const NEW_ID = "20261130T110000Z-bbbbbb";

type LogsReply = {
  count: number;
  ttlHours: number;
  latest: { id: string; exitCode: number | null; bytes: number | null; lines: number | null } | null;
  logs: { id: string }[];
};

const created: string[] = [];

async function host() {
  const dataDir = await mkdtemp(join(tmpdir(), "spill-server-"));
  created.push(dataDir);
  const { bb, harness } = createFakePluginHost({ pluginId: "spill", dataDir });
  await plugin(bb);
  return { bb, harness, dataDir };
}

async function writeLog(dataDir: string, threadId: string, id: string, ageHours: number): Promise<void> {
  const dir = join(dataDir, "thread-storage", threadId, "spill");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${id}.log`), "line\n");
  await writeFile(
    join(dir, `${id}.meta`),
    "started_at=2026-11-30T10:00:00Z\nexit_code=2\nbytes=5\nlines=1\nfinished_at=2026-11-30T10:00:09Z\n",
  );
  const when = new Date(Date.now() - ageHours * 3600 * 1000);
  await utimes(join(dir, `${id}.log`), when, when);
  await utimes(join(dir, `${id}.meta`), when, when);
}

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("logs rpc", () => {
  it("reports this thread's logs, newest last, with the configured TTL", async () => {
    const { harness, dataDir } = await host();
    await writeLog(dataDir, "thr_two", OLD_ID, 1);
    await writeLog(dataDir, "thr_two", NEW_ID, 0);

    const reply = (await harness.behavior.callRpc("logs", { threadId: "thr_two" })) as LogsReply;

    expect(reply.count).toBe(2);
    expect(reply.ttlHours).toBe(6);
    expect(reply.latest).toMatchObject({ id: NEW_ID, exitCode: 2, lines: 1 });
    expect(reply.logs.map((entry) => entry.id)).toEqual([OLD_ID, NEW_ID]);
    await harness.dispose();
  });

  it("never shows another thread's logs", async () => {
    const { harness, dataDir } = await host();
    await writeLog(dataDir, "thr_other", NEW_ID, 0);

    const reply = (await harness.behavior.callRpc("logs", { threadId: "thr_mine" })) as LogsReply;

    expect(reply).toMatchObject({ count: 0, latest: null, logs: [] });
    await harness.dispose();
  });

  it("fails closed on a malformed thread id", async () => {
    const { harness } = await host();
    await expect(harness.behavior.callRpc("logs", { threadId: "thr_ok/../../etc" })).rejects.toThrow(
      /invalid thread id/,
    );
    await harness.dispose();
  });

  it("ignores a symlinked or non-regular log directory entry", async () => {
    const { harness, dataDir } = await host();
    const dir = join(dataDir, "thread-storage", "thr_links", "spill");
    await mkdir(dir, { recursive: true });
    const outside = await mkdtemp(join(tmpdir(), "spill-outside-"));
    created.push(outside);
    await writeFile(join(outside, "secret.txt"), "do not read\n");
    await symlink(join(outside, "secret.txt"), join(dir, `${NEW_ID}.log`));
    await exec("mkfifo", [join(dir, `${OLD_ID}.meta`)]);

    const reply = (await harness.behavior.callRpc("logs", { threadId: "thr_links" })) as LogsReply;

    // Neither the symlink nor the FIFO is read; the row stays empty.
    expect(reply.count).toBe(0);
    await harness.dispose();
  });
});

describe("realtime", () => {
  it("announces a thread after its turn goes idle", async () => {
    const { harness } = await host();

    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr_idle" }),
      lastAssistantText: "done",
    });

    expect(harness.inspection.realtimeSignals).toContainEqual({
      channel: "spill-changed",
      payload: { threadId: "thr_idle" },
    });
    await harness.dispose();
  });
});

describe("sweep service", () => {
  it("removes expired logs on startup, announces them, and stops cleanly", async () => {
    const { harness, dataDir } = await host();
    await writeLog(dataDir, "thr_sweep", OLD_ID, 12);
    await writeLog(dataDir, "thr_fresh", NEW_ID, 0);

    const service = harness.behavior.runService("sweep");
    await new Promise((resolve) => setTimeout(resolve, 50));
    service.controller.abort();
    await service.done;

    expect(await readdir(join(dataDir, "thread-storage", "thr_sweep", "spill"))).toEqual([]);
    expect(await readdir(join(dataDir, "thread-storage", "thr_fresh", "spill"))).toHaveLength(2);
    expect(harness.inspection.realtimeSignals).toContainEqual({
      channel: "spill-changed",
      payload: { threadId: "thr_sweep" },
    });
    await harness.dispose();
  });

  it("never follows a symlinked spill directory out of thread storage", async () => {
    const { harness, dataDir } = await host();
    const outside = await mkdtemp(join(tmpdir(), "spill-outside-"));
    created.push(outside);
    await writeFile(join(outside, `${OLD_ID}.log`), "victim\n");
    const old = new Date(Date.now() - 30 * 3600 * 1000);
    await utimes(join(outside, `${OLD_ID}.log`), old, old);
    const threadDir = join(dataDir, "thread-storage", "thr_link");
    await mkdir(threadDir, { recursive: true });
    await symlink(outside, join(threadDir, "spill"));

    const service = harness.behavior.runService("sweep");
    await new Promise((resolve) => setTimeout(resolve, 50));
    service.controller.abort();
    await service.done;

    expect(await readdir(outside)).toEqual([`${OLD_ID}.log`]);
    await harness.dispose();
  });
});
