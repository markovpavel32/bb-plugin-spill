## Keep the full log within reach

Run `spill run -- npm test` from a BB thread shell. Spill writes the complete output to that thread’s storage. The agent gets the exit code, log ID, size and the last 60 lines by default. The tail is capped at 4,096 bytes.

Open the newest log from the thread header. The screenshot shows the link above the conversation. The header reads server storage, so logs on a separate execution host may only be available from that host’s shell.

## Inspect and clean up

- `spill ls` lists logs for this thread.
- `spill show <id>` displays a bounded excerpt.
- `spill rm <id>` removes the log when you finish.

The default retention period is six hours. Full logs can contain sensitive output, so remove them when you no longer need them.

Requires BB 0.50+, Plugin SDK 0.6.157+ and the supplied POSIX shell wrapper on your PATH. Commands run under the calling shell’s permissions.
