import { describe, expect, it } from "vitest";
import {
  formatBytes,
  isExpired,
  isLogId,
  isThreadId,
  parseMeta,
  summarize,
  type SpillLog,
} from "./logic";

const ID = "20261130T195000Z-ab12cd";

function log(overrides: Partial<SpillLog> = {}): SpillLog {
  return {
    id: ID,
    exitCode: 0,
    bytes: 10,
    lines: 2,
    finishedAt: "2026-11-30T19:50:01Z",
    ageMs: 0,
    ...overrides,
  };
}

describe("ids", () => {
  it("accepts the wrapper's log ids", () => {
    expect(isLogId(ID)).toBe(true);
    expect(isLogId("20261130T195000Z-000000")).toBe(true);
  });

  it("rejects anything else, including traversal", () => {
    for (const value of [
      "../etc/passwd",
      "20261130T195000Z-ABCDEF",
      "20261130T195000-ab12cd",
      "2026113T195000Z-ab12cd",
      "20261130T195000Z-ab12cd.log",
      "",
    ]) {
      expect(isLogId(value)).toBe(false);
    }
  });

  it("accepts BB thread ids and rejects path segments", () => {
    expect(isThreadId("thr_s5naxrpewb")).toBe(true);
    expect(isThreadId("../thr_x")).toBe(false);
    expect(isThreadId("thr_x/../../etc")).toBe(false);
  });
});

describe("parseMeta", () => {
  it("reads the sidecar and tolerates missing fields", () => {
    expect(
      parseMeta("started_at=2026-11-30T19:50:00Z\nexit_code=1\nbytes=1288900\nlines=200001\n"),
    ).toEqual({
      exitCode: 1,
      bytes: 1288900,
      lines: 200001,
      finishedAt: null,
    });
    expect(parseMeta("")).toEqual({ exitCode: null, bytes: null, lines: null, finishedAt: null });
    expect(parseMeta("exit_code=soon\nbytes=-1").exitCode).toBeNull();
  });

  it("keeps values that contain '=' intact", () => {
    expect(parseMeta("finished_at=2026-11-30T19:50:01Z").finishedAt).toBe("2026-11-30T19:50:01Z");
  });
});

describe("formatting and TTL", () => {
  it("formats sizes for the header row", () => {
    expect(formatBytes(null)).toBe("?");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.0 MB");
  });

  it("expires only past the TTL", () => {
    const now = Date.UTC(2026, 10, 30, 12, 0, 0);
    expect(isExpired(now - 6 * 3600 * 1000 + 1000, now, 6)).toBe(false);
    expect(isExpired(now - 6 * 3600 * 1000 - 1000, now, 6)).toBe(true);
  });
});

describe("summarize", () => {
  it("reports the newest log", () => {
    expect(summarize([])).toEqual({ count: 0, latest: null });
    const older = log({ id: "20261130T180000Z-aaaaaa" });
    const newer = log({ id: "20261130T190000Z-bbbbbb" });
    expect(summarize([older, newer])).toEqual({ count: 2, latest: newer });
  });
});
