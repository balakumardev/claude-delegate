// An adapter is data: how to start one agent CLI headless, how strictly it can be held read-only,
// and which of its output lines mean what (`kind`, see parsers.ts). Defaults ship in
// config/adapters.json; the person's own live in ~/.config/delegate/adapters.json and win by name.

export type Mode = 'read' | 'write'

export type Adapter = {
  extends?: string
  disabled?: boolean
  kind: string
  label: string
  bin: string
  model?: string
  /**
   * How hard read mode is. `enforced`: the CLI's own sandbox blocks writes. `tools`: its edit tools are
   * blocked and its shell is limited to a read-only allow-list; that is not a sandbox. `advisory`: the model is only told not to. `none`: refused.
   */
  readOnly: 'enforced' | 'tools' | 'advisory' | 'none'
  /** Argument template. Tokens: {prompt} {model} {session}, and the splices {mode_args} {model_args}. */
  argv: string[]
  resumeArgv?: string[]
  modelArgs?: string[]
  modeArgs: { read?: string[]; write: string[] }
  stdinPrompt?: boolean
  /** Text put before the prompt in read mode, for a CLI whose read mode otherwise drifts into planning. */
  readPreamble?: string
  env?: Record<string, string>
  envFromFile?: Record<string, string>
  strip?: string[]
}

export type AdapterFile = { strip?: string[]; adapters: Record<string, Adapter> }

const BASE_STRIP = [
  'ANTHROPIC_',
  'CLAUDE_CODE_USE_',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_EFFORT_LEVEL',
  'CLAUDE_CODE_SESSION',
  'CLAUDE_CODE_CHILD',
  'MAX_THINKING_TOKENS',
  'CLAUDECODE',
]

export function mergeAdapters(shipped: AdapterFile, mine: Partial<AdapterFile> | null): Record<string, Adapter> {
  const strip = [...new Set([...BASE_STRIP, ...(shipped.strip ?? []), ...(mine?.strip ?? [])])]
  const all: Record<string, Adapter> = { ...shipped.adapters }
  for (const [name, a] of Object.entries(mine?.adapters ?? {})) {
    const base = a.extends ? all[a.extends] ?? shipped.adapters[a.extends] : undefined
    all[name] = base
      ? { ...base, ...a, env: { ...base.env, ...a.env }, envFromFile: { ...base.envFromFile, ...a.envFromFile } }
      : a
  }
  const out: Record<string, Adapter> = {}
  for (const [name, a] of Object.entries(all)) {
    if (!a.disabled) out[name] = { ...a, strip: [...new Set([...strip, ...(a.strip ?? [])])] }
  }
  return out
}

export function buildArgv(
  a: Adapter,
  v: { prompt: string; model?: string; session?: string; mode: Mode },
): { argv: string[]; stdin?: string } {
  const tpl = v.session && a.resumeArgv ? a.resumeArgv : a.argv
  // A prompt that starts with "-" would be read as a flag by a CLI that takes it as an argument.
  const raw = v.mode === 'read' && a.readPreamble ? a.readPreamble + v.prompt : v.prompt
  const prompt = raw.startsWith('-') ? ' ' + raw : raw
  const argv: string[] = [a.bin]
  for (const t of tpl) {
    if (t === '{mode_args}') argv.push(...(a.modeArgs[v.mode] ?? []))
    else if (t === '{model_args}') {
      if (v.model && a.modelArgs) argv.push(...a.modelArgs.map(x => x.replaceAll('{model}', v.model as string)))
    } else if (t === '{prompt}' && a.stdinPrompt) continue
    else
      argv.push(
        t
          .replaceAll('{prompt}', prompt)
          .replaceAll('{model}', v.model ?? '')
          .replaceAll('{session}', v.session ?? ''),
      )
  }
  return { argv, stdin: a.stdinPrompt ? raw : undefined }
}

export function describeAdapters(all: Record<string, Adapter>): string {
  return Object.entries(all)
    .map(([name, a]) => {
      const ro =
        a.readOnly === 'enforced'
          ? 'read mode is sandbox-enforced'
          : a.readOnly === 'tools'
            ? 'read mode blocks its edit tools and limits the shell to a read-only allow-list (not a sandbox)'
            : a.readOnly === 'advisory'
            ? 'read mode is advisory only (the model is told not to edit)'
            : 'cannot run read-only: write mode only'
      return `- ${name}: ${a.label}${a.model ? `, default model ${a.model}` : ''}; ${ro}.`
    })
    .join('\n')
}
