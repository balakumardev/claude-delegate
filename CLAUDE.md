# CLAUDE.md

Guidance for Claude Code (and humans) working in this repository.

## What this is

`claude-delegate` is a Claude Code **mod**: a hooks module that registers four tools (`delegate_start`, `delegate_send`, `delegate_result`, `delegate_cancel`), a `/delegations` command and a live pane. It starts other agent CLIs (Claude Code on any host, Codex, Antigravity, OpenCode, Grok) as detached background jobs and shows them. The same repository is also a **Codex plugin**: a zero-dependency MCP server (`codex/server.mjs`) serving the same four tools from the same adapters, parsers and launcher. Jobs can be messaged while they run (steering, questions to the parent, named teammates, persistent idle agents): see the "Messaging" section below. Read `README.md` for the user-facing description.

The mod API is early access and may change between Claude Code releases. Developed against Claude Code 2.1.336.

## Layout

```
.claude-plugin/plugin.json        manifest (name `delegate`, state contract in types/)
.claude-plugin/marketplace.json   makes this repo installable as a marketplace
hooks/hooks.json                  { "modules": ["./register.tsx"] }
hooks/register.tsx                tools, poller, pane, command, notify
hooks/adapters.ts                 adapter merge, argv templates, team preamble, tool-description text
hooks/team.ts                     messaging helpers shared with the Codex server: names, targets, send reports, wake-up text
hooks/parsers.ts                  one parser per CLI output format
scripts/delegate.py               detached launcher: start | supervise | cancel | alive | send | roster; the supervisor's stdin pump
scripts/mailbox.py                the `teammate` MCP server handed to each agent (stdlib only)
config/adapters.json              shipped adapters (data, not code)
examples/adapters.json            template for a user's own adapters
types/index.d.ts                  the `$.state` contract (Job, JobStatus)
tests/pane.test.tsx               render test, runs under `claude plugin test`
tests/test_launcher.py            launcher and mailbox against tests/fixtures/fake_agent.py (python3 -m unittest)
tests/team.test.mjs               messaging helpers, argv for live input and the mailbox
tests/steer.test.mjs              codex/server.mjs -> launcher -> fake agent, no model

.codex-plugin/plugin.json         Codex manifest (read before .claude-plugin/)
.agents/plugins/marketplace.json  Codex marketplace file
codex/server.mjs                  stdio MCP server: the four tools for Codex
codex/jobs.mjs                    job folders -> status, progress, answer (imports hooks/*.ts)
codex/watch.mjs                   live job table for a second terminal
codex/mcp.json                    the plugin's MCP config, with the bootstrap (not named .mcp.json, see below)
codex/hooks.json                  `{ "hooks": {} }`, only so Codex ignores hooks/hooks.json
tests/codex-mcp.test.mjs          the bootstrap, run with `node --test`
tests/guidance.test.mjs           session kind and the advice text, run with `node --test`
```

There is no `bin/` folder on purpose: the plugin directory refuses one. Scripts live in `scripts/`.

## Commands

```
claude plugin validate .      # must print "Validation passed"
claude plugin test .          # pane render test on four surfaces
claude --plugin-dir .         # load this folder as the mod in a session
node --test tests/*.test.mjs  # name files or a glob: a bare directory fails
python3 -m unittest tests/test_launcher.py   # also run it once with /usr/bin/python3 (3.9): Codex's trimmed PATH can resolve python3 to it
```

Type-check with `tsc` against the API types Claude Code writes. `.claude-plugin/types/` and `tsconfig.json` are generated and git-ignored; do not commit them. In a headless run, point a scratch tsconfig outside the repo at the types file, with these options: `target es2023`, `lib es2023`, `types []`, `module esnext`, `moduleResolution bundler`, `strict`, `noUncheckedIndexedAccess`, `noEmit`, `skipLibCheck`, `jsx react`, `jsxFactory h`, `jsxFragmentFactory Fragment`, and `include` naming the types file plus `hooks` and `types`. Always set `noEmit`: a bare `tsc` run here writes `.js` files next to the sources.

## How it works, in one pass

1. `session.start` loads `config/adapters.json`, merges `~/.config/delegate/adapters.json` over it, drops adapters whose program is not installed, and registers the tools. The `delegate_start` description and its `agent` enum are built from that list, so the model sees exactly what is available. If `DELEGATE_DEPTH` is set in the environment, it registers nothing (no recursion).
2. `delegate_start` builds argv from the adapter template, writes a spec as JSON on stdin to `scripts/delegate.py start`, and returns a job id at once.
3. The launcher forks a supervisor in its own session (for a live adapter it keeps the child's stdin open and feeds it, see "Messaging"). The supervisor removes every environment variable matching the strip prefixes, adds the adapter's `env`, reads `envFromFile` token files, starts the CLI, writes `pid`, waits, and writes `exit`.
4. A `$.clock.every(1500)` poller reads new bytes of each running job's `out.log`, feeds whole lines to `parseLine(kind, line)`, and updates `$.state` (`delegate.jobs`, last 60). The pane, status line, toast and wake-up prompt are all driven from that.

Codex side: `codex/server.mjs` does the same work without a state atom. It writes `meta.json` next to the launcher's `spec.json`, and every `delegate_result` re-reads the job folder (`viewJob` in `jobs.mjs`: `exit`, `cancelled`, `pid` and a parse of `out.log` with the same `parseLine`). Jobs live in `~/.local/state/delegate/jobs`. Nothing wakes Codex when a job ends, so the model polls with `delegate_result` (wait capped at 120 s, inside the 135 s a call was measured to survive).

Job state lives on disk (`<plugin data dir>/jobs/<id>/`), so a mod reload does not kill jobs. Do not switch to `$.process.spawn` for the child: it dies with the module, and it cannot unset variables.

## Rules for changes

- **Adapters are data.** A new CLI is a new entry in `config/adapters.json` plus, if needed, a parser. Do not special-case an agent in `register.tsx`.
- **Parsers come from real output.** Capture the CLI's actual streaming output with a tiny real run and read the field paths from it. Never write a parser from the CLI's docs alone. A chunk is not a line: parse whole lines only.
- **Never put a secret anywhere the mod writes.** Tokens are read from files at launch (`envFromFile`). They must not appear in `spec.json`, `$.state`, logs, the README or tests. Check key-value files with `grep -q` or `cut -d= -f1`, not by printing values.
- **No account-specific defaults in shipped config.** A model id one account accepts can be rejected by another, so `config/adapters.json` sets none for `codex`, `agy` or `grok`. Personal values belong in the user's own adapters file. No hostnames, paths, usernames or tokens of any real person in this repo.
- **Be honest about read mode.** Each adapter's `readOnly` must say what the CLI really enforces (`enforced`, `tools`, `advisory`, `none`), and the README table must match. A mode that cannot be held is refused, not faked.
- **The launcher is standard-library Python 3** with no dependencies. Keep it that way.
- **The Codex files stay plain JavaScript** (`.mjs`, no build, no dependencies) and need Node 22.18 or newer, because they import `hooks/adapters.ts` and `hooks/parsers.ts` directly. Keep those two files free of imports that Node's type stripping cannot run (no enums, no parameter properties, `import type` for types).
- **Never name the Codex MCP config `.mcp.json`.** Claude Code would load a root one and register every tool twice, and a global gitignore can silently drop that name (a git-sourced install then points at a missing file). It is `codex/mcp.json`.
- **Session advice is opt-in.** `guidanceFor` and `sessionKind` (in `hooks/adapters.ts`, pure, tested by `tests/guidance.test.mjs`) produce nothing until the person declares a `tier`. Do not ship tiers or advice text for a named agent in `config/adapters.json`, and keep the default text free of personal names. Only the session kind is kept; never store `ANTHROPIC_BASE_URL`.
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
- **Codex gives an MCP server a trimmed environment** (about nine variables: no `DELEGATE_*`, no `CODEX_*`). A variable only arrives if the plugin's config lists it under `env_vars`: `DELEGATE_DEPTH` and `CODEX_HOME`. The nested-agent guard therefore also looks for the launcher (`delegate.py supervise <existing job folder>`) among the server's parent processes; the folder check matters, because a shell whose command line merely mentions the launcher must not hide the tools.
- **Codex 0.170 does not expand `${PLUGIN_ROOT}` in this plugin type**, and a relative `cwd` would move the server out of the user's session directory (the default `cwd` of delegated jobs). `codex/mcp.json` therefore runs a `node -e` bootstrap that finds `plugins/cache/claude-delegate/delegate/<newest>/codex/server.mjs` under `CODEX_HOME` (default `~/.codex`) and imports it. The MCP messages carry no session directory, so do not set `cwd`.
- Codex copies the plugin into a cache. For a git marketplace, `codex plugin marketplace upgrade claude-delegate` brings in a new commit and replaces the cached copy, but only if the version in `.codex-plugin/plugin.json` changed: bump it (and `.claude-plugin/plugin.json`) with every release. A local-folder marketplace needs `codex plugin remove` then `add`. A local-folder marketplace is copied as is, including untracked files, so a missing-from-git file only shows up on a git install.
- Codex reads `hooks/hooks.json` from a plugin root by default and warns about the Claude mod's format; `"hooks": "./codex/hooks.json"` in `.codex-plugin/plugin.json` stops that.
- A Codex MCP tool needs approval unless it carries `readOnlyHint`; headless (`codex exec`) an unapproved call fails with "requires approval, but approval policy is never". A `-c mcp_servers.delegate...` override breaks config loading for a plugin server; use `[plugins."delegate@claude-delegate".mcp_servers.delegate]` in `config.toml`. Do not ship that approval as a default: a write-mode job runs outside the parent's sandbox.
- `codex plugin ...` commands have hung once: wrap them in `timeout 60`. Test installs in a throwaway `CODEX_HOME` (copy `auth.json` in, never print it, delete the folder afterwards); `plugin marketplace add`/`add` make no model call.
- The advice reaches the model through a `prompt.compose` hook gated on `e.tools` containing `delegate_start`. It is a session-scoped section of the system prompt, which the engine rebuilds after a compaction (the compaction itself was not tested). An Explore subagent started from an official session reported no such paragraph, so subagents did not get it. A `SessionStart` hook in the user's settings would do the same, but then the plugin needs a second manual install step and the two double up if both exist.
- The delegated agent's output is another model's text. `delegate_result` labels it as data. Keep that label.

## Messaging (steering, questions to the parent, teammates, persistent agents)

State is files in the job folder (see the docstring of `scripts/delegate.py`): `inbox.jsonl` (to the agent), `outbox.jsonl` (from it), `inbox.live` / `inbox.read` / `inbox.hold` (delivery cursors), `idle`, `closed`. Everything goes through the launcher, so the Claude mod and the Codex server share one implementation: `delegate.py send` resolves a target and appends under a flock; the supervisor's pump feeds a live CLI; `scripts/mailbox.py` is the agent's side.

- **Adapters are still data.** `live` + `liveArgs` (stdin takes more user turns) and `mailboxArgs` (how the CLI gets the `teammate` MCP server) are adapter fields. Do not special-case an agent in `register.tsx` or `server.mjs`. `buildArgv` only adds the preamble for an adapter that has `mailboxArgs`.
- **The prompt is written by the supervisor, not by shell redirection, for a live adapter.** `spec.live` gives the child a pipe; `stdin.txt` still holds the prompt text for the record.
- **Never count `result` events to decide a live agent is done.** Claude Code folds a line that arrives during a turn into that turn: one `result` for two lines (measured, num_turns 4, one result). The pump gives every line a `uuid`, waits for the CLI's `isReplay` echo of each, and closes stdin (or marks `idle`) only when everything written was read, a `result` came after the last read, and that result says `queued_turn_count` 0.
- **The last result decides success.** An interrupt ends the cut-off turn with `subtype: error_during_execution`, `is_error: true`, empty `result`, and the next turn can succeed. `isError` is therefore set from each result, not sticky (`advance` in register.tsx and `readOut` in codex/jobs.mjs).
- **A mailbox tool that waits must hold delivery.** `send_message`/`check_inbox` with `wait_seconds` write `inbox.hold`; the pump skips delivery while it is fresh (under 60 s) and treats `inbox.read` as delivered. Without the hold the pump typed the reply into stdin first and the waiting tool timed out after its full wait. The tool marks messages read before it releases the hold.
- **A line the CLI never replays is given up on `ackSeconds` (30) after the later of the last output and the last write**, never after the last output alone: after a long idle that gave up on a fresh line at once and wrote `idle` with the old turn. A late replay of a given-up line still sets `dirty` (it is work), and `dirty` removes `idle`.
- **Only the parent speaks as the parent.** `format_incoming` (the one renderer, used by the pump and by the mailbox tools) gives a peer's text a teammate header and defangs any line in it that looks like a message header. The preamble tells agents the same. `deliver` refuses a job whose spec says `mailbox: false` and that has no live input.
- **The wake-up prompt carries no agent text** (a prompt is read as the person's own turn): `messageWake` says who and how many; the words come through `delegate_result`, labelled as data. Use `unreadFrom` (not `slice(-n)`, which returns everything for 0).
- **`poll` is one shared promise, and it writes back only the fields it changed** (`applyMove`, with `unread` as a delta): another call may reset `unread` or add a note while the poll awaits the disk. Anything that must see state after an action (an interrupt-restart) calls `pollFresh`.
- **Clear `idle` before writing `inbox.live`.** A host that sends and then immediately reads must not see a stale idle job.
- **stream-json input keeps the process alive until stdin closes**, and a background Bash task (`run_in_background`) keeps `claude -p` alive after that, with a second `result` when the task finishes: the same as plain `-p` before this change. Do not reap it; the last result is the one reported.
- **MCP server for `codex`**: `-c mcp_servers.teammate.command/args/default_tools_approval_mode="approve"` works for `codex exec` and `exec resume`. Without the approval mode a headless call fails with "requires approval". The server runs outside Codex's sandbox, so a read-only job can still write its mailbox.
- **`{python}` in an argv element** is replaced by the supervisor with its own `sys.executable`, so the MCP server starts with the same interpreter whatever PATH the agent sees.
- **A name means the live job.** `findJob` and `send` prefer a running/idle job over a finished one with the same name; ids always win. A name is free again once its job ends.
- **Non-live interrupt = cancel, then `startJob` with `resume`**, which gives a new job id, keeps the name, and notes the old job. It needs a session id from the CLI's output.
- **Codex live steering is not built.** `codex app-server` has `turn/steer {threadId, expectedTurnId, input}` and `turn/interrupt`, checked with a throwaway client; `codex exec` has no input channel. It would be a second live dialect hosted by the supervisor (JSON-RPC over stdio) plus its own parser kind.

## Testing a change

Unit-level checks are `validate` and `test`. They do not run an agent. For any change to the launcher, an adapter, a parser or the tools, run real jobs and look at the results:

1. A read-mode job asked to write a file: the file must not appear (except `opencode`, which is advisory).
2. A write-mode job asked to create a file: it appears.
3. Resume: a follow-up that asks for something only the first prompt said.
4. Cancel a job whose agent started a background `sleep`: no `sleep` survives.
5. From a parent whose environment has `ANTHROPIC_BASE_URL` and a token set to something else, delegate to the `claude` adapter and check the child's init event: the model must be a Claude model and the token must not be the parent's.
6. A bad model id: the job ends `failed` with the CLI's error text, not `done`.

For the Codex side, run the same through the installed plugin from a `codex exec -s read-only` parent in a throwaway `CODEX_HOME` with the approval block: delegate to `claude` and to a router-backed Claude Code adapter, a read-mode write attempt, and a delegated `codex` that must list no delegate tools (with a no-guard control that does list them). Cancel, resume and the other adapters go through the scripted-client path, which exercises the same server code.

7. Messaging (any change to the pump, the mailbox, `delegate_send` or the argv of a live adapter): steer a real `claude` job during a long Bash call and check it ends by itself; a persistent job answers twice from its own context; an interrupt; `send_message` with `wait_seconds` returns the reply inside the tool result (check the job's wall time against the wait, not just the answer); a `codex` job asking the parent through the MCP server; a codex `interrupt` (cancel then resume). `tests/test_launcher.py` and `tests/steer.test.mjs` use a fake agent and do not replace these.

Say which of these you ran. A check that predates the change proves nothing. The interactive pieces (pane, status line, toast, wake-up) can only be seen in a live terminal session; if you did not watch them, say so.

## Style

TypeScript with strict settings, no `any`. Short functions, early returns. Comments say why, not what. Keep `README.md` and this file in step with behaviour: they state what was and was not tested, and that must stay true.
