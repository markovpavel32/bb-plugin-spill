# Spill

Run a noisy build/test command without pouring its output into the model's
context.

A build that prints 200k lines normally lands in the transcript, burns context,
and forces the agent to re-read fragments of it. Spill keeps the whole log on
disk, and hands the model an exit code plus a bounded tail.

```sh
spill run -- npm test
# [spill] exit=1 bytes=1288900 lines=200001 id=20261130T195715Z-574c6d
# [spill] log=.../thread-storage/thr_x/spill/20261130T195715Z-574c6d.log
# [spill] tail=last 60 of 200001 lines; more: spill show <id> --tail-lines 400
# --- tail ---
# ...
```

## Shape

| Piece | What it does |
| --- | --- |
| `bin/spill` (POSIX sh) | runs the command, writes the full log, prints a bounded tail, lists/shows/deletes logs |
| `server.ts` | `logs` RPC for the header row, `spill-changed` realtime nudge, TTL sweep service |
| `app.tsx` | one row under the thread header: log count + `FileLink` to the newest log |
| `skills/spill/SKILL.md` | how agents use it |

Logs live in `$BB_THREAD_STORAGE/spill/<id>.log`, so they are per thread by
construction and open in BB's own file preview (thread-storage file target).

## Deliberate non-goals

- **No command-running tool and no plugin CLI for running commands.** A plugin
  would run the command on the server with its own permissions, silently
  bypassing the provider's shell approvals and sandbox. `bin/spill` is a shell
  wrapper: it inherits exactly the calling shell's rules.
- **No log contents over RPC.** The row shows counts, exit code and size; the
  log itself is opened by BB's preview.
- **No cross-thread browsing.** Every read path is one thread id, validated
  with `^thr_[A-Za-z0-9_]+$`. The CLI never accepts a path.
- **No argv in metadata.** The `.meta` sidecar keeps exit code, byte/line
  counts and timestamps only — a build command can carry a token.
- **No symlink/FIFO following.** Thread storage is user-writable, so both the
  sweep and the row use `lstat` and require regular files.

## Limits

- Tail: 60 lines by default, up to 400 lines and never more than 4096 B.
- TTL: 6 hours by default (`bb plugin config spill set ttlHours N`, 1–168).
  The plugin sweeps this server's thread storage on load and every 15 minutes.
  Use `spill rm <id>` as soon as the log is no longer needed.
- Server-side listing reads `<dataDir>/thread-storage`; a thread whose shell
  runs on another host shows no row here instead of mixing two file systems.

## Install

```sh
git clone https://github.com/markovpavel32/bb-plugin-spill.git
cd bb-plugin-spill
npm install
bb plugin build
bb plugin install .          # then: bb plugin enable spill
```

Or install the published release directly:

```sh
bb plugin install git:https://github.com/markovpavel32/bb-plugin-spill.git
```

Put the wrapper on `PATH` (or call it by path):

```sh
ln -sf "$PWD/bin/spill" ~/.local/bin/spill
```

## Verify

```sh
npm run typecheck
npm test          # logic, store, RPC/sweep, and the wrapper end to end
bb plugin build
```

The wrapper test suite covers the acceptance path: a 200k-line command keeps
its full log on disk, the model sees under 2 KB, `spill rm` leaves nothing
behind, and `prune` removes only expired logs.

Manual check inside a BB thread:

```sh
spill run -- sh -c 'seq 1 200000; exit 3'   # bounded tail, log id
spill ls                                    # metadata only
spill path <id>                             # absolute path
bb thread open <path>                       # opens in BB's file preview
spill rm <id> && spill ls                   # "no spill logs in this thread"
```
