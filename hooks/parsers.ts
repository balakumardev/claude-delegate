// One parser per output dialect. `parseLine(kind, line)` reads one line of a job's stdout and says
// what it means: a progress line for the pane, the final answer, the session id, an error.
// Field paths here come from real runs of each CLI, not from its docs.

export type Parsed = {
  progress?: string[]
  /** The final answer text. Replaces the one held, unless `append`. */
  result?: string
  append?: boolean
  session?: string
  /** The model that actually answered, when the CLI says so. */
  model?: string
  isError?: boolean
}

type Obj = Record<string, unknown>

const clip = (s: string, n: number): string => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n) + '…' : one
}

const asObj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

function toolSummary(name: string, input: unknown): string {
  const i = asObj(input) ?? {}
  const pick = str(i.command) || str(i.file_path) || str(i.path) || str(i.pattern) || str(i.url) || str(i.query) || str(i.description) || str(i.prompt)
  return pick ? `${name} ${clip(pick, 90)}` : name
}

function claude(o: Obj): Parsed | null {
  if (o.type === 'system' && o.subtype === 'init') return { session: str(o.session_id) || undefined, model: str(o.model) || undefined }
  if (o.type === 'assistant') {
    const content = asObj(o.message)?.content
    const out: string[] = []
    if (Array.isArray(content)) {
      for (const b of content) {
        const blk = asObj(b)
        if (!blk) continue
        if (blk.type === 'tool_use') out.push(toolSummary(str(blk.name), blk.input))
        else if (blk.type === 'text' && str(blk.text).trim()) out.push(`“${clip(str(blk.text), 100)}”`)
      }
    }
    return out.length ? { progress: out } : null
  }
  if (o.type === 'result') {
    return { result: str(o.result), session: str(o.session_id) || undefined, isError: o.is_error === true }
  }

  return null
}

function codex(o: Obj): Parsed | null {
  const item = asObj(o.item)
  if (o.type === 'thread.started') return { session: str(o.thread_id) || undefined }
  if (o.type === 'item.started' && item) {
    const t = str(item.type)
    if (t === 'command_execution') return { progress: [`$ ${clip(str(item.command), 110)}`] }
    if (t === 'agent_message' || t === 'reasoning' || t === 'error') return null
    const what = str(item.query) || str(item.path) || str(item.tool) || str(item.server)
    return { progress: [what ? `${t} ${clip(what, 90)}` : t] }
  }
  if (o.type === 'item.completed' && item && item.type === 'agent_message') return { result: str(item.text) }
  if (o.type === 'turn.failed' || o.type === 'error') {
    const msg = str(o.message) || str(asObj(o.error)?.message)
    return { isError: true, result: msg || 'the turn failed', progress: [`error: ${clip(msg, 100)}`] }
  }

  return null
}

function agy(o: Obj): Parsed | null {
  if (o.event === 'init') return { session: str(o.conversation_id) || undefined, model: str(asObj(o.init)?.model) || undefined }
  if (o.event === 'step_update') {
    const u = asObj(o.step_update) ?? o
    if (u.step_type === 'tool' && u.state === 'ACTIVE') {
      const p = asObj(asObj(u.tool_info)?.parameters) ?? {}
      const arg = str(p.CommandLine) || str(p.AbsolutePath) || str(p.Path) || str(p.Query) || str(p.Url) || Object.values(p).map(str).find(Boolean) || ''
      return { progress: [arg ? `${str(u.tool_name)} ${clip(arg, 90)}` : str(u.tool_name)] }
    }
    return null
  }
  if (o.event === 'result') {
    const r = asObj(o.result) ?? o
    const isErr = str(r.status) === 'ERROR'
    return {
      result: str(r.response) || (isErr ? str(r.error) : ''),
      session: str(r.conversation_id) || undefined,
      isError: isErr,
    }
  }

  return null
}

function opencode(o: Obj): Parsed | null {
  const session = str(o.sessionID) || undefined
  const part = asObj(o.part)
  if (o.type === 'tool_use' && part) {
    const input = asObj(asObj(part.state)?.input) ?? {}
    const arg = str(input.command) || str(input.filePath) || str(input.path) || str(input.pattern) || str(input.url) || str(input.description)
    return { progress: [arg ? `${str(part.tool)} ${clip(arg, 90)}` : str(part.tool)], session }
  }
  if (o.type === 'text' && part) return { result: str(part.text), session }
  if (o.type === 'error') {
    const e = asObj(o.error)
    const msg = str(e?.message) || str(asObj(e?.data)?.message) || str(e?.type)
    return { isError: true, result: msg || 'error', progress: [`error: ${clip(msg, 100)}`], session }
  }

  return session ? { session } : null
}

const KINDS: Record<string, (o: Obj) => Parsed | null> = { claude, codex, agy, opencode }

export function parseLine(kind: string, line: string): Parsed | null {
  const parse = KINDS[kind]
  if (!parse) return { progress: [clip(line, 120)], result: line + '\n', append: true }
  let obj: unknown
  try {
    obj = JSON.parse(line)
  } catch {
    return null
  }
  const o = asObj(obj)

  return o ? parse(o) : null
}
