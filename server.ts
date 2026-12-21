/**
 * Spill backend.
 *
 * The plugin deliberately registers no command runner and no agent tool: a
 * plugin-run command would bypass the provider's own shell approvals and
 * sandbox. Running is done by `bin/spill`, a plain shell wrapper the agent calls
 * through its existing shell, so it inherits exactly that shell's permissions.
 *
 * What is left for the plugin is the part a shell cannot do on its own:
 *   - a `logs` RPC for the thread header row (never log contents);
 *   - a `spill-changed` realtime nudge so that row refreshes after a turn and
 *     after housekeeping;
 *   - TTL housekeeping for logs of threads that never come back to clean up.
 */
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { rpcContract } from "./contract";
import { summarize } from "./logic";
import { listThreadLogs, sweepThreadStorage, threadSpillDir } from "./store";

const SWEEP_INTERVAL_MS = 15 * 60 * 1000;
const CHANGED = "spill-changed";

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    ttlHours: {
      type: "number",
      label: "Delete spill logs older than (hours)",
      experimental_schema: z.number().int().min(1).max(168),
      default: 6,
    },
  });

  function threadStorageRoot(): string {
    return join(bb.server.experimental_dataDir, "thread-storage");
  }

  bb.rpc.register(rpcContract, {
    async logs({ threadId }) {
      const { ttlHours } = await settings.get();
      const nowMs = Date.now();
      const logs = await listThreadLogs(threadSpillDir(threadStorageRoot(), threadId), nowMs);
      const { count, latest } = summarize(logs);
      return { count, ttlHours, latest, logs };
    },
  });

  function announce(threadIds: readonly string[]): void {
    for (const threadId of threadIds) bb.realtime.publish(CHANGED, { threadId });
  }

  async function sweep(reason: string): Promise<void> {
    const { ttlHours } = await settings.get();
    const result = await sweepThreadStorage(threadStorageRoot(), ttlHours);
    if (result.removed > 0) {
      bb.log.info(`swept ${result.removed} expired file(s) of ${result.scanned} (${reason})`);
      announce(result.threadIds);
    }
  }

  // The wrapper writes plain files, so a finished turn is the moment the row's
  // data can have changed without the plugin seeing it.
  bb.events.on("thread.idle", ({ thread }) => {
    bb.realtime.publish(CHANGED, { threadId: thread.id });
  });

  // Sweep on load, then every 15 minutes. Threads whose logs are already gone
  // cost one failed lstat, so this stays cheap on a busy server.
  bb.background.service("sweep", {
    async start(signal) {
      await sweep("startup").catch((error: unknown) => {
        bb.log.warn(`startup sweep failed: ${String(error)}`);
      });
      while (!signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, SWEEP_INTERVAL_MS);
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        if (signal.aborted) return;
        await sweep("interval").catch((error: unknown) => {
          bb.log.warn(`sweep failed: ${String(error)}`);
        });
      }
    },
  });

  bb.log.info("loaded");
}
