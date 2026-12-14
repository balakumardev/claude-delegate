// Messaging between the parent and its delegated agents, as pure functions shared by the Claude Code mod
// (register.tsx) and the Codex server (codex/*.mjs). The files they read are written by scripts/delegate.py
// and scripts/mailbox.py. Node runs this file by type stripping: no enums, no parameter properties.

/** One line of inbox.jsonl or outbox.jsonl. */
export type Mail = {
  seq: number
  id?: string
  from: string
  to: string
  text: string
  at: number
  kind?: string
  ask?: boolean
}

/** What `delegate.py send` reports for one target. */
export type SendResult = {
  id: string
  name?: string
  ok: boolean
  why?: string
  seq?: number
  live?: boolean
  /** The supervisor wrote it to the agent's input within the wait. Only meaningful when `live`. */
  taken?: boolean
  state?: string
}

export type Named = { id: string; name?: string; status: string }

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
const RESERVED = new Set(['all', 'parent', 'lead', 'main', 'self'])
const ALIVE = new Set(['running', 'idle'])

export const isAlive = (status: string): boolean => ALIVE.has(status)

/** Whole lines of a mailbox file with seq > after. A half-written last line is skipped. */
export function parseMail(text: string, after = 0): Mail[] {
  const out: Mail[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const m = JSON.parse(line) as Mail
      if (m && typeof m.seq === 'number' && m.seq > after) out.push({ ...m, from: String(m.from ?? ''), to: String(m.to ?? ''), text: String(m.text ?? '') })
    } catch {
      // a line still being written
    }
  }
  return out
}

/** Why a name cannot be used, or '' when it can. */
export function nameProblem(name: string, jobs: Named[]): string {
  if (!NAME_RE.test(name)) return `name "${name}" must be 1 to 32 letters, digits, "-" or "_", starting with a letter or digit.`
  if (RESERVED.has(name.toLowerCase())) return `name "${name}" is reserved.`
  const clash = jobs.find(j => isAlive(j.status) && (j.name === name || j.id === name))
  return clash ? `name "${name}" is already used by job ${clash.id}, which is still ${clash.status}.` : ''
}

/** A job by id or by name. A name that several jobs have (one finished, one running) means the one still alive. */
export function findJob<T extends Named>(jobs: T[], to: string): T | undefined {
  const byId = jobs.find(j => j.id === to)
  if (byId) return byId
  const named = jobs.filter(j => j.name === to)
  return named.find(j => isAlive(j.status)) ?? named[named.length - 1]
}

export function render(m: Mail): string {
  const flow = m.to && m.to !== 'parent' ? `${m.from} → ${m.to}` : `${m.from} → parent`
  return `[${flow}] ${m.text}`
}

/** What `delegate_send` tells the parent about one target. Says only what is known. */
export function sendReport(r: SendResult, agent: string, interrupt: boolean): string {
  const who = `${r.name ? `${r.name} (${r.id})` : r.id}`
  if (!r.ok) return `${who}: not delivered: ${r.why ?? 'unknown reason'}.`
  if (r.live) {
    return r.taken
      ? `${who}: delivered to ${agent}'s input${interrupt ? ' after interrupting it' : ''}. It reads the message at its next step (as a new user message, or as the answer to a send_message it is waiting in).`
      : `${who}: queued as message ${r.seq}; ${agent} had not taken it yet. Read the job to see whether it did.`
  }
  return (
    `${who}: left in its inbox as message ${r.seq}. ${agent} cannot be given input while it runs, so it sees the message only when it calls check_inbox ` +
    `(it was told to between steps). Send again with interrupt true to stop it and continue its session with the message now.`
  )
}

/**
 * The prompt that wakes the parent when an agent writes to it. It says who wrote and how many, not what: the words are
 * another model's, and a prompt is read as the person's own turn, so they reach the parent only through delegate_result,
 * where they are labelled as data.
 */
export function messageWake(id: string, name: string | undefined, msgs: Array<{ ask?: boolean }>): string {
  const label = name ? `${id} (${name})` : id
  const ask = msgs.some(m => m.ask)
  return (
    `Delegated job ${label} sent you ${msgs.length === 1 ? 'a message' : `${msgs.length} messages`}${ask ? ' and is waiting for a reply' : ''}. ` +
    `Read ${msgs.length === 1 ? 'it' : 'them'} with delegate_result {"id":"${id}"}, then answer with delegate_send {"to":"${name ?? id}","message":"..."} if it needs one.`
  )
}

/** The agent's messages to the parent that delegate_result has not shown yet: the last `unread` of them, none when 0. */
export function unreadFrom<T extends { dir: string; to: string }>(messages: T[], unread: number): T[] {
  if (!unread || unread < 0) return []
  return messages.filter(m => m.dir === 'out' && m.to === 'parent').slice(-unread)
}

export function idleWake(id: string, name: string | undefined, turn: number): string {
  return (
    `Delegated job ${name ? `${id} (${name})` : id} answered${turn > 1 ? ` (turn ${turn})` : ''} and is idle, waiting for a message. ` +
    `Read the answer with delegate_result {"id":"${id}"}, continue it with delegate_send, or end it with delegate_cancel.`
  )
}
