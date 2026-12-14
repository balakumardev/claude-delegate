// Shared by the MCP server and the watcher: where jobs live and how to read one back from its folder.
// It reuses the Claude mod's adapters and parsers, so there is one set of parsers for both hosts.
import { accessSync, constants, readFileSync, readdirSync, statSync, openSync, readSync, closeSync, existsSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

let core
try {
  core = { ...(await import('../hooks/adapters.ts')), ...(await import('../hooks/parsers.ts')), ...(await import('../hooks/team.ts')) }
} catch (e) {
  process.stderr.write(`delegate: cannot load hooks/*.ts (${e?.message}). Node 22.18 or newer is needed.\n`)
  process.exit(1)
}
export const { mergeAdapters, buildArgv, describeAdapters, parseLine, teamPreamble, parseMail, findJob, isAlive, nameProblem, sendReport, render, unreadFrom } = core

export const jobsRoot = () =>
  process.env.DELEGATE_JOBS_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'delegate', 'jobs')
/** Where the Claude Code mod keeps its jobs, for the watcher's --all. */
export const CLAUDE_JOBS = join(homedir(), '.claude', 'plugins', 'data', 'delegate-claude-delegate', 'jobs')

export const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s)
export const fmtElapsed = ms => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`
}
/** Failure notes quote a CLI's stderr: drop anything shaped like a credential before it reaches a transcript. */
export const redact = s =>
  s
    .replace(/(password|token|api[-_]?key|secret)(=|":\s*")[^\s"&]+/gi, '$1$2<redacted>')
    .replace(/\bBearer\s+\S+/gi, 'Bearer <redacted>')
    .replace(/\b(?:sk|ghp|gho|xox[bap])-?[A-Za-z0-9_-]{16,}/g, '<redacted>')

const EXTRA_BIN = () => [join(homedir(), '.local/bin'), join(homedir(), '.opencode/bin'), '/opt/homebrew/bin', '/usr/local/bin']

export function which(bin) {
  const ok = p => {
    try {
      accessSync(p, constants.X_OK)
      return statSync(p).isFile()
    } catch {
      return false
    }
  }
  if (bin.startsWith('/')) return ok(bin) ? bin : null
  for (const d of [...EXTRA_BIN(), ...(process.env.PATH || '').split(delimiter)]) {
    if (d && ok(join(d, bin))) return join(d, bin)
  }
  return null
}

export function loadAdapters() {
  const shipped = JSON.parse(readFileSync(join(ROOT, 'config', 'adapters.json'), 'utf8'))
  let mine = null
  try {
    mine = JSON.parse(readFileSync(join(homedir(), '.config', 'delegate', 'adapters.json'), 'utf8'))
  } catch {
    mine = null
  }
  return mergeAdapters(shipped, mine)
}

/** Only the agents whose program is installed here. */
export function installedAdapters(all = loadAdapters()) {
  return Object.fromEntries(Object.entries(all).filter(([, a]) => which(a.bin)))
}

const readJson = f => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return null
  }
}

const OUT_CAP = 16 * 1024 * 1024
const parsedCache = new Map()

/** Everything the parser makes of out.log. Only whole lines count while the job runs. */
function readOut(dir, kind, finished) {
  const f = join(dir, 'out.log')
  let size
  try {
    size = statSync(f).size
  } catch {
    return { progress: [], result: '', session: undefined, model: undefined, isError: false }
  }
  const key = `${kind}:${size}:${finished}`
  const hit = parsedCache.get(dir)
  if (hit && hit.key === key) return hit.value
  const start = Math.max(0, size - OUT_CAP)
  const fd = openSync(f, 'r')
  const buf = Buffer.alloc(size - start)
  readSync(fd, buf, 0, buf.length, start)
  closeSync(fd)
  let text = buf.toString('utf8')
  if (start > 0) text = text.slice(text.indexOf('\n') + 1)
  if (!finished && !text.endsWith('\n')) text = text.slice(0, text.lastIndexOf('\n') + 1)
  let progress = []
  let result = ''
  let session
  let model
  let isError = false
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const p = parseLine(kind, line)
    if (!p) continue
    if (p.progress) progress = [...progress, ...p.progress.filter(x => x !== progress[progress.length - 1])].slice(-12)
    if (p.result !== undefined) result = p.append ? result + p.result : p.result
    if (p.session) session = p.session
    if (p.model) model = p.model
    // The last result decides: an interrupted turn ends in an error result, and the turn after it can succeed.
    if (p.isError !== undefined) isError = p.isError
  }
  const value = { progress, result: clip(result, 40000), session, model, isError }
  parsedCache.set(dir, { key, value })
  return value
}

const alive = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

const mtime = f => {
  try {
    return statSync(f).mtimeMs
  } catch {
    return 0
  }
}

/** A job written by the Claude Code mod has no meta.json: work out what we can from its spec. */
function inferMeta(dir, spec) {
  const bin = basename(spec.argv?.[0] ?? '')
  const all = loadAdapters()
  const [name, a] = Object.entries(all).find(([, x]) => basename(x.bin) === bin) ?? [bin || '?', undefined]
  let startedAt = 0
  try {
    startedAt = statSync(dir).birthtimeMs
  } catch {
    startedAt = 0
  }
  return { id: spec.id, agent: name, kind: a?.kind ?? 'text', model: '(default)', mode: '?', prompt: '', cwd: spec.cwd ?? '', startedAt }
}

/** One job, read back from its folder. Null when the folder is not a job. */
export function viewJob(id, root = jobsRoot()) {
  const dir = join(root, id)
  const spec = readJson(join(dir, 'spec.json'))
  if (!spec) return null
  const meta = readJson(join(dir, 'meta.json')) ?? inferMeta(dir, spec)
  const exit = readJson(join(dir, 'exit'))
  const out = readOut(dir, meta.kind, exit !== null)
  const mail = readMail(dir)
  const now = Date.now()
  let status = 'running'
  let turns
  let endedAt
  let note
  if (exit) {
    endedAt = exit.endedAt ? exit.endedAt * 1000 : now
    status = existsSync(join(dir, 'cancelled')) ? 'cancelled' : exit.code === 0 && !out.isError ? 'done' : 'failed'
    if (status === 'failed') {
      let tail = ''
      try {
        const f = join(dir, 'err.log')
        const size = statSync(f).size
        const fd = openSync(f, 'r')
        const buf = Buffer.alloc(Math.min(size, 1200))
        readSync(fd, buf, 0, buf.length, Math.max(0, size - 1200))
        closeSync(fd)
        tail = buf.toString('utf8')
      } catch {
        tail = ''
      }
      note = redact(clip(tail.trim() || (out.isError ? out.result : `exit code ${exit.code}`), 1200))
    }
  } else {
    if (existsSync(join(dir, 'idle'))) {
      status = 'idle'
      turns = readJson(join(dir, 'idle'))?.turn
    }
    const pid = Number.parseInt(existsSync(join(dir, 'pid')) ? readFileSync(join(dir, 'pid'), 'utf8') : '', 10)
    const quiet = now - Math.max(mtime(join(dir, 'out.log')), mtime(join(dir, 'pid')), meta.startedAt || 0)
    // The supervisor writes `exit` within milliseconds of the child ending: a dead pid with no record for this long is lost.
    if ((Number.isFinite(pid) && !alive(pid) && quiet > 4000) || (!Number.isFinite(pid) && now - (meta.startedAt || now) > 30000)) {
      status = 'lost'
      endedAt = now
      note = 'The process is gone and left no exit record.'
    }
  }
  return {
    id,
    dir,
    agent: meta.agent,
    kind: meta.kind,
    model: meta.model,
    actualModel: out.model,
    mode: meta.mode,
    prompt: meta.prompt,
    cwd: meta.cwd,
    startedAt: meta.startedAt,
    endedAt,
    status,
    sessionId: out.session ?? meta.resumeSession,
    progress: out.progress,
    result: out.result,
    note,
    name: spec.name || undefined,
    team: spec.team || undefined,
    live: Boolean(spec.live),
    persist: Boolean(spec.persist),
    turns,
    messages: mail.messages,
    unread: mail.unread,
  }
}

/** The job's mailbox as the parent sees it: every message in or out, and the agent's words to the parent it has not been shown. */
function readMail(dir) {
  const read = f => {
    try {
      return readFileSync(join(dir, f), 'utf8')
    } catch {
      return ''
    }
  }
  const mine = n => Number.parseInt(read(n).trim(), 10) || 0
  const out = parseMail(read('outbox.jsonl')).map(m => ({ ...m, dir: 'out' }))
  const inn = parseMail(read('inbox.jsonl')).map(m => ({ ...m, dir: 'in' }))
  const messages = [...inn, ...out].sort((a, b) => a.at - b.at)
  const seen = mine('outbox.read')
  return { messages, unread: out.filter(m => m.to === 'parent' && m.seq > seen).length }
}

/**
 * Mark the agent's messages to the parent as shown, up to the newest one actually shown (`shown` are the messages the
 * caller printed): a message that arrived after the caller read the job stays unread.
 */
export function markRead(id, shown, root = jobsRoot()) {
  const dir = join(root, id)
  const seq = Math.max(0, ...shown.map(m => m.seq))
  if (!seq) return
  const had = Number.parseInt(existsSync(join(dir, 'outbox.read')) ? readFileSync(join(dir, 'outbox.read'), 'utf8').trim() : '0', 10) || 0
  if (seq > had) writeFileSync(join(dir, 'outbox.read'), String(seq))
}

/** Every job in the folder, oldest first. */
export function listJobs(root = jobsRoot(), limit = 60) {
  let names = []
  try {
    names = readdirSync(root)
  } catch {
    return []
  }
  const jobs = names.map(n => viewJob(n, root)).filter(Boolean)
  jobs.sort((a, b) => a.startedAt - b.startedAt)
  return jobs.slice(-limit)
}
