# CLAUDE.md

Guidance for Claude Code (and humans) working in this repository.

## What this is

`claude-delegate` is a Claude Code **mod**: a hooks module that registers three tools (`delegate_start`, `delegate_result`, `delegate_cancel`), a `/delegations` command and a live pane. It starts other agent CLIs (Claude Code on any host, Codex, Antigravity, OpenCode, Grok) as detached background jobs and shows them. Read `README.md` for the user-facing description.

The mod API is early access and may change between Claude Code releases. Developed against Claude Code 2.1.336.

## Layout

```
.claude-plugin/plugin.json        manifest (name `delegate`, state contract in types/)
.claude-plugin/marketplace.json   makes this repo installable as a marketplace
hooks/hooks.json                  { "modules": ["./register.tsx"] }
hooks/register.tsx                tools, poller, pane, command, notify
hooks/adapters.ts                 adapter merge, argv templates, tool-description text
hooks/parsers.ts                  one parser per CLI output format
scripts/delegate.py               detached launcher: start | supervise | cancel | alive
config/adapters.json              shipped adapters (data, not code)
examples/adapters.json            template for a user's own adapters
types/index.d.ts                  the `$.state` contract (Job, JobStatus)
tests/pane.test.tsx               render test, runs under `claude plugin test`
```

There is no `bin/` folder on purpose: the plugin directory refuses one. Scripts live in `scripts/`.

## Commands

```
claude plugin validate .      # must print "Validation passed"
claude plugin test .          # pane render test on four surfaces
claude --plugin-dir .         # load this folder as the mod in a session
```

Type-check with `tsc` against the API types Claude Code writes. `.claude-plugin/types/` and `tsconfig.json` are generated and git-ignored; do not commit them. In a headless run, point a scratch tsconfig outside the repo at the types file, with these options: `target es2023`, `lib es2023`, `types []`, `module esnext`, `moduleResolution bundler`, `strict`, `noUncheckedIndexedAccess`, `noEmit`, `skipLibCheck`, `jsx react`, `jsxFactory h`, `jsxFragmentFactory Fragment`, and `include` naming the types file plus `hooks` and `types`. Always set `noEmit`: a bare `tsc` run here writes `.js` files next to the sources.

## How it works, in one pass

1. `session.start` loads `config/adapters.json`, merges `~/.config/delegate/adapters.json` over it, drops adapters whose program is not installed, and registers the tools. The `delegate_start` description and its `agent` enum are built from that list, so the model sees exactly what is available. If `DELEGATE_DEPTH` is set in the environment, it registers nothing (no recursion).
2. `delegate_start` builds argv from the adapter template, writes a spec as JSON on stdin to `scripts/delegate.py start`, and returns a job id at once.
3. The launcher forks a supervisor in its own session. The supervisor removes every environment variable matching the strip prefixes, adds the adapter's `env`, reads `envFromFile` token files, starts the CLI, writes `pid`, waits, and writes `exit`.
4. A `$.clock.every(1500)` poller reads new bytes of each running job's `out.log`, feeds whole lines to `parseLine(kind, line)`, and updates `$.state` (`delegate.jobs`, last 60). The pane, status line, toast and wake-up prompt are all driven from that.

Job state lives on disk (`<plugin data dir>/jobs/<id>/`), so a mod reload does not kill jobs. Do not switch to `$.process.spawn` for the child: it dies with the module, and it cannot unset variables.

## Rules for changes

- **Adapters are data.** A new CLI is a new entry in `config/adapters.json` plus, if needed, a parser. Do not special-case an agent in `register.tsx`.
- **Parsers come from real output.** Capture the CLI's actual streaming output with a tiny real run and read the field paths from it. Never write a parser from the CLI's docs alone. A chunk is not a line: parse whole lines only.
- **Never put a secret anywhere the mod writes.** Tokens are read from files at launch (`envFromFile`). They must not appear in `spec.json`, `$.state`, logs, the README or tests. Check key-value files with `grep -q` or `cut -d= -f1`, not by printing values.
- **No account-specific defaults in shipped config.** A model id one account accepts can be rejected by another, so `config/adapters.json` sets none for `codex`, `agy` or `grok`. Personal values belong in the user's own adapters file. No hostnames, paths, usernames or tokens of any real person in this repo.
- **Be honest about read mode.** Each adapter's `readOnly` must say what the CLI really enforces (`enforced`, `tools`, `advisory`, `none`), and the README table must match. A mode that cannot be held is refused, not faked.
- **The launcher is standard-library Python 3** with no dependencies. Keep it that way.
- Bump the atom `shape` tag (`jobs-1` in `register.tsx`) whenever a `Job` field changes in a way old stored values cannot satisfy, and update `types/index.d.ts` in the same change.

## Traps found while building this

- A plugin tool's `tool.run` result must be a plain **string**. An object result fails the output-shape check and the call errors.
- A hook has a 10 second budget per dispatch. A `$` call in flight is not charged to it, but `$.clock.sleep` is. The `delegate_result` wait loop therefore sleeps with `$.process.run(['/bin/sleep', '1.5'])`, which is why a 100 second wait works.
- `$.process.run` and `$.process.spawn` take `env` as variables to set over the host's environment. They cannot unset any. That is why the launcher exists.
- Claude Code `--permission-mode plan` stalls a headless run waiting for approval. `--disallowedTools` alone lets the model reach other tools through subagents. Read mode uses `dontAsk` with an explicit allow-list.
- Codex: leave stdin closed (an open pipe hangs it); `exec resume` has no `-s` flag, so the sandbox is set with `-c sandbox_mode=...`; two jobs on one thread fail with "already has an active writer", which is why the mod refuses a resume of a running session.
- Antigravity (`agy`): its default mode and `--sandbox` both let a write through. Only `--mode plan` blocks, and plan mode tends to produce a plan file instead of answering, hence `readPreamble`.
- OpenCode: its plan agent is prompt-level only, so it is marked `advisory`. It also hangs on an open stdin pipe; the launcher gives children `/dev/null` unless `stdinPrompt` is set.
- Cancel must capture the process tree before signalling: killing only the process group leaves commands the agent started in the background running.
- The delegated agent's output is another model's text. `delegate_result` labels it as data. Keep that label.

## Testing a change

Unit-level checks are `validate` and `test`. They do not run an agent. For any change to the launcher, an adapter, a parser or the tools, run real jobs and look at the results:

1. A read-mode job asked to write a file: the file must not appear (except `opencode`, which is advisory).
2. A write-mode job asked to create a file: it appears.
3. Resume: a follow-up that asks for something only the first prompt said.
4. Cancel a job whose agent started a background `sleep`: no `sleep` survives.
5. From a parent whose environment has `ANTHROPIC_BASE_URL` and a token set to something else, delegate to the `claude` adapter and check the child's init event: the model must be a Claude model and the token must not be the parent's.
6. A bad model id: the job ends `failed` with the CLI's error text, not `done`.

Say which of these you ran. A check that predates the change proves nothing. The interactive pieces (pane, status line, toast, wake-up) can only be seen in a live terminal session; if you did not watch them, say so.

## Style

TypeScript with strict settings, no `any`. Short functions, early returns. Comments say why, not what. Keep `README.md` and this file in step with behaviour: they state what was and was not tested, and that must stay true.
