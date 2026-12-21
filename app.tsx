/**
 * One row under the thread header: this thread's spill logs, and a link that
 * opens the newest one in BB's own file preview. Nothing here can read or
 * delete another thread's logs — the row only asks about its own thread, and
 * the file target is that thread's storage.
 */
import { useCallback, useEffect, useState } from "react";
import { definePluginApp, experimental_FileLink, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract, SpillLogWire } from "./contract";
import { formatBytes } from "./logic";

type SpillRowProps = { threadId: string };

type Snapshot = { count: number; latest: SpillLogWire | null };

const FileLink = experimental_FileLink;

function SpillRow({ threadId }: SpillRowProps) {
  const rpc = useRpc<typeof rpcContract>();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  // Our own channel: the plugin announces a thread whose logs may have changed
  // (turn finished, TTL sweep removed something).
  useRealtime("spill-changed", (event) => {
    if (event && typeof event === "object" && "threadId" in event && event.threadId === threadId) {
      refresh();
    }
  });

  useEffect(() => {
    let disposed = false;
    rpc.call("logs", { threadId }).then(
      (result) => {
        if (!disposed) setSnapshot({ count: result.count, latest: result.latest });
      },
      () => {
        if (!disposed) setSnapshot(null);
      },
    );
    return () => {
      disposed = true;
    };
  }, [rpc, threadId, revision]);

  if (snapshot === null || snapshot.count === 0 || snapshot.latest === null) return null;
  const { count, latest } = snapshot;
  const logs = count === 1 ? "1 log" : `${count} logs`;

  return (
    <div className="flex w-full items-center gap-2 border-b border-border/60 bg-muted/30 px-3 py-1 text-xs text-muted-foreground">
      <span className="font-medium">Spill</span>
      <FileLink
        className="underline-offset-2 hover:text-foreground hover:underline"
        target={{ kind: "thread-storage", threadId, path: `spill/${latest.id}.log` }}
      >
        {logs} · exit {latest.exitCode ?? "?"} · {formatBytes(latest.bytes)} — open latest
      </FileLink>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadHeaderRow({ id: "spill", order: 40, component: SpillRow });
});
