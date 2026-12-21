import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const exec = promisify(execFile);
const SPILL = join(dirname(fileURLToPath(import.meta.url)), "bin", "spill");

let root = "";
let spillDir = "";

async function spill(args: string[], env: Record<string, string | undefined> = {}): Promise<{
  stdout: string;
  code: number;
}> {
  try {
    const { stdout } = await exec("sh", [SPILL, ...args], {
      env: { ...process.env, BB_THREAD_STORAGE: root, ...env },
      maxBuffer: 4 * 1024 * 1024,
    });
    return { stdout, code: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; code?: number };
    return { stdout: failure.stdout ?? "", code: failure.code ?? 1 };
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "spill-wrapper-"));
  spillDir = join(root, "spill");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("spill run", () => {
  it("keeps a 200k-line build log on disk and prints a bounded tail", async () => {
    const { stdout, code } = await spill([
      "run",
      "--",
      "sh",
      "-c",
      "seq 1 200000; echo boom >&2; exit 3",
    ]);

    expect(code).toBe(3);
    // The whole point: the model sees a few hundred bytes, not 1.3 MB.
    expect(Buffer.byteLength(stdout)).toBeLessThan(2048);
    expect(stdout).toContain("exit=3");
    expect(stdout).toContain("lines=200001");
    expect(stdout).toMatch(/--- tail ---\n/);
    expect(stdout).toContain("200000");
    expect(stdout).toContain("boom");

    const files = await readdir(spillDir);
    const logName = files.find((name) => name.endsWith(".log"));
    expect(logName).toBeDefined();
    const logPath = join(spillDir, logName as string);
    const body = await readFile(logPath, "utf8");
    expect(body.split("\n").length - 1).toBe(200001);
    expect(body).toContain("\nboom\n");
    // Logs are private to the user.
    expect((await stat(logPath)).mode & 0o777).toBe(0o600);
  });

  it("preserves argv quoting instead of re-parsing it as a shell", async () => {
    const { stdout, code } = await spill(["run", "--", "printf", "[%s]\\n", "a b  c"]);
    expect(code).toBe(0);
    expect(stdout).toContain("[a b  c]");
  });

  it("keeps every line when nothing needed cutting", async () => {
    const { stdout } = await spill(["run", "--", "printf", "one\\ntwo\\nthree\\n"]);
    const tail = stdout.split("--- tail ---\n")[1];
    expect(tail).toBe("one\ntwo\nthree\n");
  });

  it("clamps --tail-lines to the hard maximum", async () => {
    const { stdout } = await spill(["run", "--tail-lines", "100000", "--", "seq", "1", "5000"]);
    const tailLines = stdout.split("--- tail ---\n")[1].trimEnd().split("\n");
    expect(tailLines.length).toBe(400);
  });

  it("bounds even a single huge line without losing its final error text", async () => {
    const { stdout, code } = await spill(["run", "--", "sh", "-c", "printf '%0100000d STILL HERE' 7; exit 4"]);
    expect(code).toBe(4);
    const tail = stdout.split("--- tail ---\n")[1];
    expect(Buffer.byteLength(tail)).toBe(4096);
    expect(tail.endsWith(" STILL HERE")).toBe(true);
  });

  it("writes no argv or cwd into the sidecar", async () => {
    await spill(["run", "--", "sh", "-c", "echo token=SECRET-VALUE"]);
    const files = await readdir(spillDir);
    const meta = files.find((name) => name.endsWith(".meta"));
    const text = await readFile(join(spillDir, meta as string), "utf8");
    expect(text).toContain("exit_code=0");
    expect(text).not.toContain("SECRET-VALUE");
    expect(text).not.toContain(process.cwd());
  });

  it("refuses to run outside a BB thread instead of losing the output", async () => {
    const marker = join(root, "should-not-exist");
    const { code } = await spill(["run", "--", "touch", marker], { BB_THREAD_STORAGE: undefined });
    expect(code).toBe(2);
    await expect(stat(marker)).rejects.toThrow();
  });
});

describe("spill ls / show / path / rm", () => {
  it("lists, shows, and deletes logs", async () => {
    const run = await spill(["run", "--", "seq", "1", "50"]);
    const id = /id=(\S+)/.exec(run.stdout)?.[1];
    expect(id).toBeDefined();

    expect((await spill(["ls"])).stdout).toContain(id as string);
    const shown = await spill(["show", id as string, "--tail-lines", "3"]);
    expect(shown.stdout).toContain("50");
    expect((await spill(["path", id as string])).stdout.trim()).toBe(join(spillDir, `${id}.log`));

    const removed = await spill(["rm", id as string]);
    expect(removed.stdout).toContain(`removed ${id}`);
    // The acceptance check: nothing is left on disk after the delete.
    expect(await readdir(spillDir)).toEqual([]);
    expect((await spill(["ls"])).stdout).toContain("no spill logs");
  });

  it("deletes every log of the thread with rm --all", async () => {
    await spill(["run", "--", "echo", "one"]);
    await spill(["run", "--", "echo", "two"]);
    expect((await readdir(spillDir)).length).toBe(4);
    await spill(["rm", "--all"]);
    expect(await readdir(spillDir)).toEqual([]);
  });

  it("rejects log ids that could escape the thread directory", async () => {
    const { code } = await spill(["rm", "../../secret"]);
    expect(code).toBe(2);
  });
});

describe("spill prune", () => {
  it("removes logs past the TTL and keeps fresh ones", async () => {
    const fresh = await spill(["run", "--", "echo", "fresh"]);
    const freshId = /id=(\S+)/.exec(fresh.stdout)?.[1] as string;

    const oldId = "20261130T100000Z-abcdef";
    await writeFile(join(spillDir, `${oldId}.log`), "old\n");
    await writeFile(join(spillDir, `${oldId}.meta`), "exit_code=0\n");
    const old = new Date(Date.now() - 10 * 3600 * 1000);
    await utimes(join(spillDir, `${oldId}.log`), old, old);
    await utimes(join(spillDir, `${oldId}.meta`), old, old);
    await mkdir(spillDir, { recursive: true });

    const pruned = await spill(["prune", "--ttl-hours", "1"]);
    expect(pruned.stdout).toContain("pruned 1 log(s)");

    const left = await readdir(spillDir);
    expect(left.sort()).toEqual([`${freshId}.log`, `${freshId}.meta`]);
  });

});
