/** `idle`: a persistent job that answered and waits for its next message. It still holds a process. */
export type JobStatus = 'running' | 'idle' | 'done' | 'failed' | 'cancelled' | 'lost'

/** One message of the job's mailbox: `in` was sent to the agent, `out` came from it (to the parent or a teammate). */
export type Message = {
  seq: number
  dir: 'in' | 'out'
  from: string
  to: string
  text: string
  at: number
  /** The agent is blocked waiting for a reply (send_message with wait_seconds). */
  ask?: boolean
}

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
  /** The name other agents and the parent can address it by. Unique among the jobs still alive. */
  name?: string
  /** Jobs started by one parent session share a team; the agents can message each other inside it. */
  team?: string
  /** The CLI takes more user turns on stdin while it runs, so the job can be steered live. */
  live?: boolean
  /** Stays alive, idle, after each answer, until a message starts the next turn. */
  persist?: boolean
  /** How many turns it has answered (persistent jobs). */
  turns?: number
  /** The last messages in and out, newest last. */
  messages?: Message[]
  /** Highest seq read from the job's outbox and inbox files, so each message is parsed once. */
  outSeq?: number
  inSeq?: number
  /** Messages the agent addressed to the parent that `delegate_result` has not shown yet. */
  unread?: number
}

declare module 'claude-code' {
  interface PluginState {
    delegate: { jobs: Shaped<Job[]>; tick: number }
  }
}
