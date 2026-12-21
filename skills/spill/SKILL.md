---
name: spill
description: Run build/test commands whose output is huge (npm test, cargo build, go test, tsc, pytest) so the full log goes to disk and only a bounded tail reaches you. Use for noisy verification commands; plain short commands can use the normal shell.
---

# Spill: long build/test output without eating context

`spill` is a shell wrapper that you call from your normal shell. It runs a
command, writes the complete stdout+stderr to a log file in this thread's
storage, and prints only an exit code, sizes, and a bounded tail.

Because it runs as an ordinary shell command, it inherits this shell's sandbox
and approval rules. It is not a new way around them.

## Run something

```sh
spill run -- npm test
spill run --tail-lines 120 -- go test ./...
spill run -- sh -c 'npm run build 2>&1 | grep -E "error|warning"'
```

- Arguments after `--` are executed directly (no shell re-parsing). Use
  `sh -c '...'` only when you need pipes or redirection.
- The command's own exit code becomes `spill`'s exit code.
- Output you get back looks like:

```
[spill] exit=1 bytes=1288900 lines=200001 id=20261130T195715Z-574c6d
[spill] log=.../thread-storage/<thread>/spill/20261130T195715Z-574c6d.log
[spill] tail=last 60 of 200001 lines; more: spill show <id> --tail-lines 400
--- tail ---
...
```

Hard caps: never more than 400 lines or 4096 bytes of tail. Never send the full
log back through the model's shell tool.

## Read more or clean up

```sh
spill ls                                  # this thread's logs, exit codes, sizes
spill show <id> --tail-lines 200          # another bounded look at one log
spill path <id>                           # absolute path, for: bb thread open <path>
spill rm <id>                             # delete one log when you are done with it
spill rm --all                            # delete this thread's logs
spill prune --ttl-hours 6                 # delete this thread's expired logs
```

Delete logs as soon as you no longer need them. If you shared a log for the
user to inspect, keep it until they finish. The plugin checks for expired logs
(6 hours by default) every 15 minutes; this is only a backstop.

## Notes

- Logs are per thread (`$BB_THREAD_STORAGE/spill`). There is no cross-thread
  view and no way to read another thread's logs.
- The user can open the newest log from the Spill row under the thread header,
  or with `bb thread open <path>`.
- A `.meta` sidecar stores only exit code, sizes, and timestamps — never the
  command line, so tokens in arguments are not written down.
