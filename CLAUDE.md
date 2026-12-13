# CLAUDE.md

Guidance for Claude Code (and humans) working in this repository.

## What this is

`claude-delegate` is a Claude Code **mod**: a hooks module that registers three tools (`delegate_start`, `delegate_result`, `delegate_cancel`), a `/delegations` command and a live pane. It starts other agent CLIs (Claude Code on any host, Codex, Antigravity, OpenCode, Grok) as detached background jobs and shows them. The same repository is also a **Codex plugin**: a zero-dependency MCP server (`codex/server.mjs`) serving the same three tools from the same adapters, parsers and launcher. Read `README.md` for the user-facing description.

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

.codex-plugin/plugin.json         Codex manifest (read before .claude-plugin/)
.agents/plugins/marketplace.json  Codex marketplace file
codex/server.mjs                  stdio MCP server: the three tools for Codex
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
node --test tests/codex-mcp.test.mjs tests/guidance.test.mjs   # name the files: a bare directory fails
```

Type-check with `tsc` against the API types Claude Code writes. `.claude-plugin/types/` and `tsconfig.json` are generated and git-ignored; do not commit them. In a headless run, point a scratch tsconfig outside the repo at the types file, with these options: `target es2023`, `lib es2023`, `types []`, `module esnext`, `moduleResolution bundler`, `strict`, `noUncheckedIndexedAccess`, `noEmit`, `skipLibCheck`, `jsx react`, `jsxFactory h`, `jsxFragmentFactory Fragment`, and `include` naming the types file plus `hooks` and `types`. Always set `noEmit`: a bare `tsc` run here writes `.js` files next to the sources.

## How it works, in one pass

1. `session.start` loads `config/adapters.json`, merges `~/.config/delegate/adapters.json` over it, drops adapters whose program is not installed, and registers the tools. The `delegate_start` description and its `agent` enum are built from that list, so the model sees exactly what is available. If `DELEGATE_DEPTH` is set in the environment, it registers nothing (no recursion).
2. `delegate_start` builds argv from the adapter template, writes a spec as JSON on stdin to `scripts/delegate.py start`, and returns a job id at once.
3. The launcher forks a supervisor in its own session. The supervisor removes every environment variable matching the strip prefixes, adds the adapter's `env`, reads `envFromFile` token files, starts the CLI, writes `pid`, waits, and writes `exit`.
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

## Testing a change

Unit-level checks are `validate` and `test`. They do not run an agent. For any change to the launcher, an adapter, a parser or the tools, run real jobs and look at the results:

1. A read-mode job asked to write a file: the file must not appear (except `opencode`, which is advisory).
2. A write-mode job asked to create a file: it appears.
3. Resume: a follow-up that asks for something only the first prompt said.
4. Cancel a job whose agent started a background `sleep`: no `sleep` survives.
5. From a parent whose environment has `ANTHROPIC_BASE_URL` and a token set to something else, delegate to the `claude` adapter and check the child's init event: the model must be a Claude model and the token must not be the parent's.
6. A bad model id: the job ends `failed` with the CLI's error text, not `done`.

For the Codex side, run the same through the installed plugin from a `codex exec -s read-only` parent in a throwaway `CODEX_HOME` with the approval block: delegate to `claude` and to a router-backed Claude Code adapter, a read-mode write attempt, and a delegated `codex` that must list no delegate tools (with a no-guard control that does list them). Cancel, resume and the other adapters go through the scripted-client path, which exercises the same server code.

Say which of these you ran. A check that predates the change proves nothing. The interactive pieces (pane, status line, toast, wake-up) can only be seen in a live terminal session; if you did not watch them, say so.

## Style

TypeScript with strict settings, no `any`. Short functions, early returns. Comments say why, not what. Keep `README.md` and this file in step with behaviour: they state what was and was not tested, and that must stay true.
