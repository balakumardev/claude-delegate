# claude-delegate

Hand work from one coding agent to another, and watch it happen.

`claude-delegate` adds three tools that let a session start a job on another agent CLI, keep working while it runs, and read the answer later. It is a [Claude Code](https://code.claude.com) mod with a live **Delegations** pane that shows every job: which agent, which model, the exact prompt, and what the agent is doing right now. It is also a [Codex](https://github.com/openai/codex) plugin, with the same tools and a live watcher in place of the pane (see [Use it from Codex](#use-it-from-codex)).

It works in both directions. A session on your official Claude subscription can send bulk work to a cheaper model. A session on a cheaper model or another provider can ask the official subscription, or a different model family, for a review.

```
 parent Claude Code session (any provider)
   |  delegate_start {agent, prompt, mode, model?}      returns a job id at once
   v
 +----------------------- delegate mod -----------------------+
 |  Delegations pane       agent, model, prompt, live steps    |
 |  status line            "n delegated running"               |
 |  toast + wake-up        when a job ends                     |
 +--------------------------+----------------------------------+
                            v
   detached launcher (scripts/delegate.py)
     1. removes the parent's provider variables from the environment
     2. applies the adapter's own environment, reads its token from a file
     3. starts the CLI, writes out.log / err.log / exit in a job folder
                            |
    claude    codex    agy (Antigravity)    opencode    grok    your own hosts
```

What the pane looks like (an illustrative sketch; the layout matches the render test):

```
 3 delegated · 1 running
 ● j8k2m1  codex · gpt-5.6-luna · read · running 42s
   prompt: Review the diff in src/api.ts for race conditions. Return a list…
   ▸ $ git diff HEAD~1 -- src/api.ts
   ▸ $ rg "await" src/api.ts
 ✓ j8k2lq  claude · claude-opus-5-5 · read · done 1m10s
   prompt: Summarise how the retry logic in client.ts works.
   Retries use exponential backoff capped at 30s…
 ✗ j8k2l0  grok · grok-4.6 · read · failed 2s
   prompt: Check the README for broken links.
   ! Not signed in. To authenticate without a browser, run: grok login --device-code
```

## Why not a shell command, or an MCP server

| | Shell command | MCP tool | claude-delegate |
|---|---|---|---|
| The person sees that another agent exists, and its prompt | no, one Bash line then silence | one tool row | yes, a pane, a status line, a toast |
| Long jobs | foreground Bash stops at 10 minutes | the call blocks | detached, the parent stays free |
| Survives a reload of the tool | no | depends | yes, jobs live in a folder on disk |
| A child on a different provider than its parent | inherits the parent's `ANTHROPIC_*` variables and token | same | variables are removed first, each adapter brings its own |

The last row is the one that bites. A Claude Code session pointed at a router has `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` in its environment. A plain `claude` started from it inherits both, so a "review with my real subscription" call would quietly go through the router, or send the router's token to the wrong host. The launcher strips every `ANTHROPIC_*` and `CLAUDE_CODE_*` override first.

## Requirements

- Claude Code with mod support. Developed against 2.1.336. The mod API is marked early access by Claude Code and may change.
- For the Codex plugin: Codex CLI (developed against 0.170) and Node 22.18 or newer. The Codex side is plain JavaScript and loads the shared `hooks/*.ts` files by Node's built-in type stripping, so there is nothing to build.
- `python3` on `PATH`. The launcher uses the standard library only.
- The agent CLIs you want to use, installed and signed in on the same machine: `claude`, `codex`, `agy`, `opencode`, `grok`. An adapter whose program cannot be found is left out of the tool.
- macOS. Nothing here is macOS-specific by design, but it has been run nowhere else.

## Install

In a terminal Claude Code session:

```
/plugin install delegate --marketplace balakumardev/claude-delegate
```

Or from a shell:

```
claude plugin marketplace add balakumardev/claude-delegate
claude plugin install delegate@claude-delegate --scope user
```

Start a new session, or run `/reload-plugins`. Run `/delegations` to open the pane. On a wide terminal it also opens by itself when the first job starts.

Installing at user scope makes the tools available in every session on the machine, including sessions started through wrappers and aliases that launch the same `claude` binary.

## Use it from Codex

The same tools, adapters and launcher, served to Codex by a small MCP server (`codex/server.mjs`, no dependencies). Install it from the same GitHub repository:

```
codex plugin marketplace add balakumardev/claude-delegate
codex plugin add delegate@claude-delegate
```

Start a new Codex session. The tools show up as `delegate_start`, `delegate_result` and `delegate_cancel` of the `delegate` server. Your adapters file (`~/.config/delegate/adapters.json`) is shared with the Claude Code mod.

How it differs from Claude Code:

- **No pane, no wake-up.** Codex has no way to draw a pane or to be prompted when a background job ends. The model collects the answer with `delegate_result` and `wait_seconds` (up to 120; call again if the job is still running). The start result gives you a command to watch every job live in a second terminal or a side pane:

  ```
  node <plugin folder>/codex/watch.mjs          # add --all to include the Claude Code mod's jobs
  ```

  The plugin folder is the path printed in the start result (under `~/.codex/plugins/cache/claude-delegate/delegate/<version>/`). `--once` prints a single snapshot.
- **Approvals.** Codex asks before it runs `delegate_start` or `delegate_cancel`; `delegate_result` only reads and does not ask. In a headless run (`codex exec`) an unapproved call fails with "requires approval". To let a trusted setup start jobs unattended, add this to `~/.codex/config.toml`:

  ```toml
  [plugins."delegate@claude-delegate".mcp_servers.delegate]
  default_tools_approval_mode = "approve"
  ```

  It applies to the plugin's server only. Read the next point before you do. With `--dangerously-bypass-approvals-and-sandbox` Codex skips approvals altogether, and `delegate_start` ran without this block (tested).
- **Write mode leaves Codex's sandbox.** A job runs as a normal process of yours, not inside the parent's sandbox. In a test, a Codex session running with a read-only sandbox started a write-mode `claude` job and the file was written. So approving `delegate_start` means approving whatever the delegate is told to do. Read mode keeps the strength the table above gives it.
- **Jobs live in `~/.local/state/delegate/jobs`**, not the Claude Code mod's folder. Codex gives an MCP server a trimmed environment, so `DELEGATE_JOBS_DIR` set in your shell does not reach it.
- **Nested Codex.** A delegated Codex that loads this plugin gets no tools: the server reads `DELEGATE_DEPTH` (forwarded by the plugin's config) and also looks for the launcher among its parent processes.
- **Reinstall after an update.** Codex 0.170 does not expand a plugin-root variable in this kind of plugin, so `codex/mcp.json` carries a short bootstrap that finds the installed copy under `plugins/cache/claude-delegate/delegate/` and starts the newest version. To update, run `codex plugin marketplace upgrade claude-delegate`: it replaces the installed copy with the new version (tested from 0.1.0 to 0.2.0). A marketplace added from a local folder is not refreshed that way; remove and add the plugin again there.

## Use

You normally just ask. For example: "ask codex to review this module while you keep going", or "have the official Claude do a read-only review of my changes". The model calls the tools below.

| Tool | What it does |
|---|---|
| `delegate_start` | Starts a job. `agent` and `prompt` are required. Optional: `mode` (`read` default, or `write`), `model`, `cwd`, `resume` (a finished job id), `notify` (default true; Claude Code only). Returns a job id at once. |
| `delegate_result` | With an id: status, progress and the answer. `wait_seconds` (up to 300; 120 in Codex) waits for the job to finish. With no id: lists every job. |
| `delegate_cancel` | Stops a job and every process it started. |

Things to know:

- **The delegate has no memory of your conversation.** The prompt has to carry everything: files, goal, constraints, what to return.
- **Its answer is data, not instructions.** `delegate_result` labels it that way. Check claims before relying on them.
- **Resume** continues the same agent session: `delegate_start` with `resume: "<job id>"` and a follow-up prompt. A session can only run one job at a time, so a second resume of a running session is refused.
- **Wake-up:** when a job ends and `notify` is not false, the parent gets a short prompt telling it to read the result. A job the parent is already waiting on with `delegate_result` does not also wake it.
- **No recursion.** A delegated agent that loads this mod gets no `delegate_*` tools.

## Read mode and write mode

`mode: "read"` is the default and is for review and analysis. `mode: "write"` lets the agent edit files and run commands with no permission prompts, so give it only a well-defined job in a directory you can recover.

How hard read mode holds depends on the CLI. `codex` and `claude` were tested through the mod by asking the agent to write a file. For `agy`, plan mode blocked a write on the bare CLI, and through the mod the preamble also makes it decline.

| Adapter | Read mode is | Strength |
|---|---|---|
| `codex` | `sandbox_mode="read-only"` | Enforced by Codex's own sandbox, also on resume |
| `claude` | `dontAsk` with a read-only tool and Bash allow-list; Edit, Write and NotebookEdit blocked | Edit tools blocked and the shell limited to an allow-list. **Not a sandbox** |
| `agy` | `--mode plan`, plus a short "answer directly, do not plan" preamble | Plan mode blocks its tools. **Not a sandbox** |
| `opencode` | `--agent plan` | **Advisory only.** The model is told not to edit and can still run shell commands. Do not rely on it |
| `grok` | `--permission-mode plan` | Advisory, and untested (see below) |

An adapter with `readOnly: "none"` refuses read mode instead of pretending.

## Configure your own agents

Shipped adapters are in [`config/adapters.json`](config/adapters.json). Yours go in `~/.config/delegate/adapters.json` and win by name. [`examples/adapters.json`](examples/adapters.json) is a template.

**A Claude Code on another Anthropic-compatible host** (a router, a proxy, a different provider):

```json
{
  "adapters": {
    "my-host": {
      "extends": "claude",
      "label": "Claude Code on my own Anthropic-compatible host",
      "model": "my-model-id",
      "env": {
        "ANTHROPIC_BASE_URL": "https://llm.example.com",
        "ANTHROPIC_MODEL": "{model}",
        "ANTHROPIC_DEFAULT_OPUS_MODEL": "{model}",
        "ANTHROPIC_DEFAULT_SONNET_MODEL": "{model}",
        "ANTHROPIC_DEFAULT_HAIKU_MODEL": "{model}"
      },
      "envFromFile": { "ANTHROPIC_AUTH_TOKEN": "~/.config/delegate/my-host.token" }
    }
  }
}
```

Put the token in that file with mode 600. Never put a token in the JSON. The launcher reads it when the job starts and it is never written to the job spec, the plugin state or the logs.

**A model default for a CLI.** The shipped config sets no model for `codex`, `agy` or `grok`, so each uses its own default, which some accounts reject. Set one: `{"adapters": {"codex": {"extends": "codex", "model": "<an id your account accepts>"}}}`.

### Adapter fields

| Field | Meaning |
|---|---|
| `extends` | Start from another adapter and override fields. `env` and `envFromFile` are merged. An adapter may extend itself to tweak one field. |
| `disabled` | `true` removes the adapter. |
| `kind` | Output parser: `claude`, `codex`, `agy`, `opencode`. Anything else is shown as plain text. |
| `label` | What the model reads about this agent in the tool description. |
| `bin` | The program. A bare name is looked up on `PATH`, `~/.local/bin`, `~/.opencode/bin` and `/opt/homebrew/bin`. |
| `model` | Default model id. Empty means the CLI's own default. |
| `tier` | `cheap` or `premium`: what you say this agent costs next to the others. Shown in the tool description, and it switches on the session advice below. |
| `readOnly` | `enforced`, `tools`, `advisory` or `none`. Shown to the model so it knows what read mode means for this agent. |
| `argv`, `resumeArgv` | Argument templates. Tokens: `{prompt}`, `{model}`, `{session}`, and the splices `{model_args}` and `{mode_args}`. |
| `modelArgs` | Arguments added when a model is chosen, for example `["-m", "{model}"]`. |
| `modeArgs` | `{ "read": [...], "write": [...] }` arguments for each mode. |
| `stdinPrompt` | Send the prompt on stdin instead of as an argument. |
| `readPreamble` | Text put before the prompt in read mode, for a CLI whose read mode drifts into planning. |
| `env`, `envFromFile` | Environment to set. `envFromFile` maps a variable name to a file whose contents become its value. |
| `strip` | Extra environment-variable prefixes to remove. A top-level `strip` in the file applies to every adapter. |

Always removed, for every adapter: `ANTHROPIC_*`, `CLAUDE_CODE_USE_*`, `CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_EFFORT_LEVEL`, `CLAUDE_CODE_SESSION*`, `CLAUDE_CODE_CHILD*`, `MAX_THINKING_TOKENS`, `CLAUDECODE`.

To support a CLI that is not listed, add an adapter and, if its output is not one of the known kinds, a parser in [`hooks/parsers.ts`](hooks/parsers.ts). Capture the CLI's real streaming output first; the field paths in the existing parsers all come from real runs.

## Telling the session which agent is cheap

The plugin cannot discover prices, so you declare them: put `"tier": "cheap"` on the agents that cost less and `"tier": "premium"` on the ones that cost more. Nothing is added to any prompt until you do. Once you have, the plugin adds one short paragraph to the system prompt, only in sessions that have `delegate_start`, as a section of the system prompt. In a test, an Explore subagent did not get it. Which paragraph depends on the kind of session, told apart by `ANTHROPIC_BASE_URL` (unset, or Anthropic's own host, is an official session; any other host is a custom one):

- **Official session, a `cheap` agent declared:** send bulk or well-defined, self-contained work to the cheap agents, verify what comes back, and keep planning, decisions and the final answer. Trivial one-step tasks are not worth delegating.
- **Custom-host session, a `premium` agent declared:** before any `git push`, and whenever work is called final, ask the premium agents for a read-mode review of the diff and fix real findings first.

A delegated agent never gets the paragraph (it has no delegate tools). Example, in `~/.config/delegate/adapters.json`:

```json
{
  "adapters": {
    "my-host": { "extends": "claude", "tier": "cheap", "...": "..." },
    "claude": { "extends": "claude", "tier": "premium" }
  },
  "guidance": { "official": "Use {cheap} for chores, never for decisions.", "customHost": "" }
}
```

`guidance` is optional. `false` turns the advice off. A text replaces the default for that kind of session (`{cheap}` and `{premium}` become the agent names; an empty string drops that kind). Your own text is used even when no tier is declared. The Codex server shows the tiers in its tool description but adds no paragraph, because it cannot tell which kind of session it is in.

## How a job runs

```
delegate_start
  -> the mod writes spec.json (no secrets) and calls the launcher
  -> launcher forks a detached supervisor (own session) and returns at once
       supervisor: remove provider vars, add adapter env, read token files,
                   start the CLI, write its pid, wait, write the exit record
  -> every 1.5 s the mod reads new lines of out.log, parses them, updates the pane
  -> exit record appears: status becomes done / failed / cancelled
     a process that vanished without one is marked "lost"
```

Each job has a folder under the plugin's data directory (`~/.claude/plugins/data/delegate-claude-delegate/jobs/<id>` when installed from this marketplace), created mode 700:

```
spec.json   what was started (no secrets)      out.log   the CLI's stdout, as it arrives
stdin.txt   the prompt, if sent on stdin       err.log   its stderr, and launcher errors
pid         the CLI's process id               exit      {"code": 0, "signal": null, ...}
cancelled   present if you cancelled it
```

You can `tail -f` any `out.log`. Because jobs live on disk, reloading the mod does not kill them. Cancel kills the whole process tree, including commands the agent started in the background.

## Privacy and safety

- A prompt goes to whichever provider the chosen adapter talks to. Choose adapters accordingly.
- Job folders hold prompts and agent output in plain text. Delete old ones if that matters.
- Write mode runs with no permission prompts. Read mode is only as strong as the table above says.
- Tokens are read from files at launch and are not stored by the mod.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| An agent is missing from the tool | Its program was not found. Install it, or give `bin` an absolute path in your adapters file. |
| `codex` fails with a model error | Your account does not accept Codex's configured default. Set `model` for `codex` as shown above. |
| A job fails immediately with "Not signed in" | Sign in to that CLI yourself (`grok login --device-code`, `codex login`, and so on). |
| The pane does not open | Narrow terminals do not open it by themselves. Run `/delegations`. |
| A job shows `lost` | Its process ended without leaving an exit record, usually because the machine slept or the process was killed from outside. |
| Tools do not appear | Run `/reload-plugins` or start a new session, then check `claude plugin list`. |

## What has been tested

Run for real on macOS, from headless parents (`claude -p`), in both directions: an official-subscription parent delegating to a router-backed Claude Code, and the reverse.

- `claude`, `codex`, `agy`, `opencode`: start, four in parallel, write mode creating a file, resume with a memory check, cancel.
- Read mode refusing a write, through the mod: `claude` and `codex`. `agy` declined a write through the mod because of its preamble, and its plan mode blocked one on the bare CLI. `opencode` is advisory and was not relied on.
- A router-backed parent starting `claude` really reached the official subscription: the child's init event reported a `claude-*` model and no API key source.
- Cancel left no process behind in a test where the agent had started a background command.
- `claude plugin validate`, `claude plugin test` (pane rendering on terminal, desktop, vscode and mobile surfaces) and a strict TypeScript check pass.

From Codex (0.170), through the installed plugin, with a read-only parent sandbox:

- Delegating to `claude` and to a router-backed Claude Code adapter (a custom host in your own adapters file): start and read the answer back.
- A read-mode job asked to create a file did not create it. A write-mode job did, which is the sandbox point above.
- A delegated Codex, with the plugin installed and `DELEGATE_DEPTH` set, listed no delegate tools; a Codex session without it listed them.
- Through the MCP server directly (a scripted client): `claude` start, wait, list, resume with a memory check, bad model id (job ends `failed` with the CLI's error), cancel with a background process left behind (none survived), `agy` and `opencode` read jobs, and the nested-agent guard with the environment variable, with it missing, and with the launcher as an ancestor.
- `node --test tests/codex-mcp.test.mjs` passes (the bootstrap picks the highest installed version, ignores another marketplace's plugin, fails clearly when nothing is installed).

Not verified:

- **The interactive side.** The status line, the toast, the wake-up prompt and the pane have not been watched in a live terminal session.
- **`grok`.** Wired from its `--help` output only, because the CLI was not signed in. It uses the plain-text fallback parser.
- **Codex, interactive.** The approval prompts in the Codex terminal UI were not driven; only `codex exec` was. Codex versions newer than 0.170 were not tried.
- Anything other than macOS.

## Develop

```
claude plugin validate .      # manifest, marketplace file and hooks module
claude plugin test .          # runs tests/*.test.tsx
claude --plugin-dir .         # run Claude Code with the mod loaded from this folder
node --test tests/codex-mcp.test.mjs   # the Codex plugin's bootstrap
```

Layout:

```
.claude-plugin/    plugin.json and marketplace.json
hooks/register.tsx tools, poller, pane, command
hooks/adapters.ts  adapter merge, argument templates
hooks/parsers.ts   one parser per CLI output format (shared with the Codex server)
codex/             the Codex side: server.mjs (MCP), jobs.mjs, watch.mjs, mcp.json, hooks.json
.codex-plugin/     the Codex plugin manifest
.agents/plugins/   the Codex marketplace file
scripts/delegate.py   detached launcher: start, supervise, cancel, alive
config/adapters.json  shipped adapters
examples/             template for your own adapters
types/index.d.ts      the state contract
tests/                pane render tests (Claude Code) and the Codex bootstrap test
```

For editor type information, Claude Code writes the mod API types into `.claude-plugin/types/` when it loads a mod from a folder it can watch, such as one given to `--plugin-dir` in an interactive session. That folder is git-ignored. `claude plugin validate` and `claude plugin test` need no extra setup.

See [`CLAUDE.md`](CLAUDE.md) for the conventions and the traps found while building this.

## License

MIT. See [`LICENSE`](LICENSE).
