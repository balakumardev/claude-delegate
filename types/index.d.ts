export type JobStatus = 'running' | 'done' | 'failed' | 'cancelled' | 'lost'

export type Job = {
  id: string
  agent: string
  model: string
  /** The model the CLI reported using, when it says (can differ from the one asked for). */
  actualModel?: string
  mode: 'read' | 'write'
  /** The prompt as sent, cut to 1500 characters (the full text is in the job folder). */
  prompt: string
  cwd: string
  dir: string
  startedAt: number
  endedAt?: number
  status: JobStatus
  sessionId?: string
  /** Bytes of out.log already parsed. */
  offset: number
  /** True once the agent reported an error result. */
  isError?: boolean
  /** The last few things the agent did, newest last. */
  progress: string[]
  /** The agent's final answer so far. */
  result: string
  /** Why it failed, or a usage line. */
  note?: string
  notify: boolean
}

declare module 'claude-code' {
  interface PluginState {
    delegate: { jobs: Shaped<Job[]>; tick: number }
  }
}
