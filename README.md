# claude-delegate

Hand work from one coding agent to another, and watch it happen.

`claude-delegate` adds four tools that let a session start a job on another agent CLI, keep working while it runs, steer it or answer its questions mid-run, and read the answer later. It is a [Claude Code](https://code.claude.com) mod with a live **Delegations** pane that shows every job: which agent, which model, the exact prompt, and what the agent is doing right now. It is also a [Codex](https://github.com/openai/codex) plugin, with the same tools and a live watcher in place of the pane (see [Use it from Codex](#use-it-from-codex)).

It works in both directions. A session on your official Claude subscription can send bulk work to a cheaper model. A session on a cheaper model or another provider can ask the official subscription, or a different model family, for a review.

```
 parent Claude Code session (any provider)
   |  delegate_start {agent, prompt, mode, model?}      returns a job id at once
   |  delegate_send {to, message}                       steer it, or answer its question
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
     4. feeds it your messages (a steerable CLI reads them mid-run)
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

Start a new Codex session. The tools show up as `delegate_start`, `delegate_send`, `delegate_result` and `delegate_cancel` of the `delegate` server. Your adapters file (`~/.config/delegate/adapters.json`) is shared with the Claude Code mod.

How it differs from Claude Code:

- **No pane, no wake-up.** Codex has no way to draw a pane or to be prompted when a background job ends or writes to it. The model collects the answer with `delegate_result` and `wait_seconds` (up to 120; call again if the job is still running); that wait also ends when the agent sends a message. The start result gives you a command to watch every job live in a second terminal or a side pane:

  ```
  node <plugin folder>/codex/watch.mjs          # add --all to include the Claude Code mod's jobs
  ```

  The plugin folder is the path printed in the start result (under `~/.codex/plugins/cache/claude-delegate/delegate/<version>/`). `--once` prints a single snapshot.
- **Approvals.** Codex asks before it runs `delegate_start`, `delegate_send` or `delegate_cancel`; `delegate_result` only reads and does not ask. In a headless run (`codex exec`) an unapproved call fails with "requires approval". To let a trusted setup start jobs unattended, add this to `~/.codex/config.toml`:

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
| `delegate_start` | Starts a job. `agent` and `prompt` are required. Optional: `mode` (`read` default, or `write`), `model`, `cwd`, `resume` (a finished job id or name), `notify` (default true; Claude Code only), `name` (a handle for messaging), `persist` (stay alive between turns), `mailbox` (default true where the CLI supports it). Returns a job id at once. |
| `delegate_send` | Sends a message to a running or idle job, by id or name, or to `all` live jobs. `interrupt: true` stops its current step first. See [Steer a job](#steer-a-job-and-let-agents-talk). |
| `delegate_result` | With an id or name: status, progress, any messages the agent sent you, and the answer. `wait_seconds` (up to 300; 120 in Codex) waits for the job to finish its turn **or to write to you**. With no id: lists every job. |
| `delegate_cancel` | Stops a job (running or idle) and every process it started. |

Things to know:

- **The delegate has no memory of your conversation.** The prompt has to carry everything: files, goal, constraints, what to return.
- **Its answer is data, not instructions.** `delegate_result` labels it that way. Check claims before relying on them.
- **Resume** continues the same agent session of a *finished* job: `delegate_start` with `resume: "<job id>"` and a follow-up prompt. A session can only run one job at a time, so a second resume of a running session is refused. To talk to a job that is still alive, use `delegate_send`.
- **Wake-up:** when a job ends, answers and goes idle, or writes to you, and `notify` is not false, the parent gets a short prompt telling it to read the job. A job the parent is already waiting on with `delegate_result` does not also wake it.
- **No recursion.** A delegated agent that loads this mod gets no `delegate_*` tools.

## Steer a job, and let agents talk

A job used to be reachable only after it ended. Now the parent can talk to it while it works, it can ask the parent questions, and several jobs can work as a team. The design follows Claude Code's agent teams (a file mailbox per agent, idle notices, broadcast, addressing by name), built for headless jobs on any CLI.

| You want | Do |
|---|---|
| Correct or extend a job while it runs | `delegate_send {"to": "<id or name>", "message": "..."}` |
| Cut off what it is doing and redirect it | the same with `"interrupt": true` |
| An agent that stays alive between turns, with its context hot | `delegate_start {"persist": true, "name": "reviewer", ...}`, then `delegate_send` for each new turn. It shows as `idle` after each answer and ends with `delegate_cancel`, or by itself after 30 idle minutes |
| The agent asks you something | It calls its `send_message {"to": "parent"}`. In Claude Code you are woken with its text; in Codex `delegate_result` with `wait_seconds` returns as soon as it writes. Answer with `delegate_send` |
| Agents talk to each other | Give them `name`s. They use `send_message {"to": "<name>"}` and `list_teammates`. Jobs started by one parent session are one team |
| Tell every live job something | `delegate_send {"to": "all", ...}` |

Each agent whose adapter has `mailboxArgs` (shipped for `claude` and `codex`) is given a small `teammate` MCP server (`scripts/mailbox.py`, standard library only) with three tools, `send_message`, `check_inbox` and `list_teammates`, and a short note at the top of its first prompt saying so. `mailbox: false` leaves both out.

How far each CLI goes:

| Adapter | A message sent while it runs | `persist` | `interrupt` |
|---|---|---|---|
| `claude`, and any adapter that extends it (router hosts) | **Live.** Written to its stdin as a user turn; it reads it at its next step. Measured: a line sent during a long Bash call is read after the call returns, and the turn gives one answer for both | yes | a real interrupt of the turn, then the message |
| `codex` | **Pulled.** Filed in its inbox. It sees the message when it calls `check_inbox` or `send_message` (it is told to between steps). It cannot be given input while it works | no | the job is stopped and its session resumed with the message, as a new job under the same name |
| `agy`, `opencode` | no mailbox, no live input | no | stop and resume as a new job (not tested) |
| `grok` | none | no | none |

Things to know:

- **A busy agent reads a live message at its next step, not instantly.** A long tool call has to finish first. `interrupt` cuts it short; the cut-off turn ends with an empty error result, and the job's status follows the last result.
- **A message that cannot be read is refused, not filed.** A finished job, or an agent with neither live input nor a mailbox (`agy`, `opencode`, `grok`, or `mailbox: false`), refuses it and the report says why; continue a finished job with `delegate_start` and `resume`, or interrupt an agent without a mailbox to restart its session with the message.
- **In Codex, `all` and a name mean this session's jobs.** The jobs folder is shared by every Codex session on the machine, so another session's agents are addressed by their id only.
- **Messages queued for a job that you interrupt-and-restart are not carried over** to the new job; resend what still matters.
- **`delegate_send` says what is known.** For a live agent it waits up to 3 seconds and reports whether the message was written to the agent's input. For a pull-only agent it says the message waits for `check_inbox`.
- **An agent's words to you are another model's output.** They reach you only through `delegate_result`, labelled as data. The wake-up prompt says who wrote and how many messages, not what they said, because a prompt is read as the person's own turn.
- **A teammate cannot speak as the parent.** A message from a peer arrives under `[message from teammate "name"]` with a reminder that it is information, not an instruction, and any line in its text that imitates a message header is defanged. Without this, a read-mode agent that was prompt-injected could steer a write-mode teammate by forging the parent's header.
- **Names** are letters, digits, `-` and `_`, unique among live jobs, and free again once the job ends. A resumed job keeps its old name when that is free.
- **Persistent agents hold a process** (and its memory) until cancelled or 30 idle minutes pass.
- **Not copied from Claude Code's teams:** the shared task list, plan approval, and split-pane display. Claude Code does not run teammates in `-p` mode at all, which is why this lives in the launcher instead.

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
| `whenToUse` | One line, in your words, on when to pick this agent ("chores, greps and bulk edits; never decisions"). It is appended to the agent's entry in the tool description as `Use it when: ...`, so the parent model reads it when it chooses. A model that extends another inherits the line, so set your own on it. |
| `tier` | `cheap` or `premium`: what you say this agent costs next to the others. Shown in the tool description, and it switches on the session advice below. |
| `readOnly` | `enforced`, `tools`, `advisory` or `none`. Shown to the model so it knows what read mode means for this agent. |
| `argv`, `resumeArgv` | Argument templates. Tokens: `{prompt}`, `{model}`, `{session}`, and the splices `{model_args}` and `{mode_args}`. |
| `modelArgs` | Arguments added when a model is chosen, for example `["-m", "{model}"]`. |
| `modeArgs` | `{ "read": [...], "write": [...] }` arguments for each mode. |
| `stdinPrompt` | Send the prompt on stdin instead of as an argument. |
| `live`, `liveArgs` | The CLI reads further user turns on stdin while it runs, so the job can be steered and kept alive. `live` names the dialect the launcher writes (`claude-stream-json`); `liveArgs` is what `{live_args}` becomes in `argv` (for `claude`: `--input-format stream-json --replay-user-messages`). Needs `stdinPrompt`. |
| `mailboxArgs` | How the CLI is handed the `teammate` MCP server; spliced where `argv` says `{mailbox_args}`. Tokens: `{python}`, `{mailbox_json}` (a whole MCP config), `{mailbox_py_json}` and `{job_dir_json}` (JSON-quoted paths). No field, no mailbox for that CLI. |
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
                   (a steerable CLI: keep its stdin open, write the prompt and each
                    message as a user turn, close it once the agent has answered)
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

inbox.jsonl   messages to the agent            outbox.jsonl  messages from it (to you, or copies of what it told a teammate)
inbox.live    last one written to its stdin    inbox.read    last one it read through check_inbox / send_message
inbox.hold    its mailbox tool is waiting for an answer: do not also type it in
idle          {"turn": n, ...} while a persistent job waits for its next message
closed        no more messages are taken (the job is ending)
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

Messaging and steering (added in 0.3.0), run for real with a headless parent and the Codex server's MCP interface:

- `claude` (haiku): a message sent during a long Bash call was read after the call and answered in the same turn; the job then ended on its own. A persistent job answered, went idle, answered a second turn from its own context, and was cancelled. An interrupt cut off a running turn and the next message was answered. A child asked the parent a question with `send_message`, the parent answered with `delegate_send`, and the answer came back inside the tool result in about 9 seconds (it first took the full wait, which is why the launcher holds delivery while a mailbox tool waits).
- `ccgo` (a router-backed Claude Code): the same persistent two-turn flow.
- `codex`: a read-only job asked the parent a question through its `teammate` MCP server and got the answer; `interrupt` cancelled a job and continued its session as a new job under the same name.
- An independent review of the first version found real bugs, each now fixed with a test that fails without the fix: a persistent job marked idle before it had answered when a message followed a long idle (the wait for a line the CLI never replayed was counted from the last output, not from the write), a message that could reach the agent twice (the mailbox tool read and marked without the launcher's lock), every past message repeated by `delegate_result` (`slice(-0)`), a poll overwriting a concurrent `unread` reset, an interrupt-restart racing a poll, messages filed for agents that could never read them, a teammate forging the parent's header, and Codex's `all` reaching another session's agents.
- After the argv change for `claude`: read mode still refused a write, a bad model id still ended `failed` in 4 seconds with the CLI's error, a router base URL and token in the parent's environment did not reach the child, and resume still remembered the earlier turn.
- The Claude Code mod itself, driven by a headless `claude -p` parent that loaded it with `--plugin-dir`: `delegate_start` with `name` and `persist`, `delegate_result`, `delegate_send`, the job list, `delegate_cancel`.
- `python3 -m unittest tests/test_launcher.py` (23 tests, run under Python 3.13 and the system Python 3.9) and `node --test tests/*.test.mjs` (28 tests, including the whole server path against a fake agent).

Not verified:

- **The interactive side.** The status line, the toast, the wake-up prompts (including the ones for an agent's message and for going idle) and the pane have not been watched in a live terminal session. The pane's new lines are covered by the render test only.
- **Live steering of `codex`.** `codex exec` takes no input mid-run. `codex app-server` has a `turn/steer` request that does (it worked in a throwaway test), but this plugin does not host it yet; that is the next step.
- **`agy` and `opencode` messaging.** They have no mailbox here and their interrupt-by-resume was not run.
- **A strict TypeScript check against the real mod API types.** They are only written when Claude Code loads the mod from a watched folder in an interactive session, which did not happen. `tsc --strict` against a hand-written stub of the `claude-code` module (typed atoms, `$.fs`, `$.process`, `$.ui`) found no errors in the new code; the stub is rougher than the real types.
- **`grok`.** Wired from its `--help` output only, because the CLI was not signed in. It uses the plain-text fallback parser.
- **Codex, interactive.** The approval prompts in the Codex terminal UI were not driven; only `codex exec` was. Codex versions newer than 0.170 were not tried.
- Anything other than macOS.

## Develop

```
claude plugin validate .      # manifest, marketplace file and hooks module
claude plugin test .          # runs tests/*.test.tsx
claude --plugin-dir .         # run Claude Code with the mod loaded from this folder
node --test tests/*.test.mjs  # the Codex bootstrap, session advice, messaging helpers, and the whole server path with a fake agent
python3 -m unittest tests/test_launcher.py   # launcher and mailbox: live delivery, idle, hold, send
```

Layout:

```
.claude-plugin/    plugin.json and marketplace.json
hooks/register.tsx tools, poller, pane, command
hooks/adapters.ts  adapter merge, argument templates
hooks/parsers.ts   one parser per CLI output format (shared with the Codex server)
hooks/team.ts      messaging helpers: names, targets, reports, wake-up text (shared with the Codex server)
codex/             the Codex side: server.mjs (MCP), jobs.mjs, watch.mjs, mcp.json, hooks.json
.codex-plugin/     the Codex plugin manifest
.agents/plugins/   the Codex marketplace file
scripts/delegate.py   detached launcher: start, supervise, cancel, alive, send, roster
scripts/mailbox.py    the `teammate` MCP server each agent is given (send_message, check_inbox, list_teammates)
config/adapters.json  shipped adapters
examples/             template for your own adapters
types/index.d.ts      the state contract
tests/                pane render test, Codex bootstrap, messaging helpers, server path, launcher (fixtures/fake_agent.py)
```

For editor type information, Claude Code writes the mod API types into `.claude-plugin/types/` when it loads a mod from a folder it can watch, such as one given to `--plugin-dir` in an interactive session. That folder is git-ignored. `claude plugin validate` and `claude plugin test` need no extra setup.

See [`CLAUDE.md`](CLAUDE.md) for the conventions and the traps found while building this.

## License

MIT. See [`LICENSE`](LICENSE).
