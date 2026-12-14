#!/usr/bin/env node
// A live table of delegated jobs, for a side pane or a second terminal:
//   node codex/watch.mjs [--all] [--dir <jobs folder>] [--once] [--interval <seconds>]
// --all also reads the folder the Claude Code mod keeps its jobs in.
import { CLAUDE_JOBS, clip, fmtElapsed, jobsRoot, listJobs } from './jobs.mjs'

const argv = process.argv.slice(2)
const flag = n => argv.includes(n)
const val = n => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined)
const once = flag('--once')
const every = Math.max(0.5, Number(val('--interval')) || 1.5)
const roots = val('--dir') ? [val('--dir')] : flag('--all') ? [jobsRoot(), CLAUDE_JOBS] : [jobsRoot()]

const tty = process.stdout.isTTY
const paint = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s)
const ICON = { running: '●', idle: '◌', done: '✓', failed: '✗', cancelled: '–', lost: '?' }
const COLOR = { running: '33', idle: '36', done: '32', failed: '31' }

function render() {
  const cols = process.stdout.columns || 100
  const wide = Math.max(30, cols - 4)
  const jobs = roots.flatMap(r => listJobs(r)).sort((a, b) => a.startedAt - b.startedAt)
  const now = Date.now()
  const running = jobs.filter(j => j.status === 'running').length
  const idle = jobs.filter(j => j.status === 'idle').length
  const lines = [paint('1', jobs.length ? `${jobs.length} delegated · ${running} running${idle ? ` · ${idle} idle` : ''}` : 'No delegated jobs yet.')]
  for (const j of [...jobs].reverse()) {
    const label = j.name ? `${j.id} “${j.name}”` : j.id
    const head = `${ICON[j.status] ?? '?'} ${label}  ${j.agent} · ${j.actualModel ?? j.model} · ${j.mode} · ${j.status}${j.turns > 1 ? ` (turn ${j.turns})` : ''} ${fmtElapsed((j.endedAt ?? now) - j.startedAt)}${j.unread ? `  ✉ ${j.unread} new` : ''}`
    lines.push(paint(`1;${COLOR[j.status] ?? '0'}`, clip(head, cols - 1)))
    if (j.prompt) lines.push(paint('2', clip(`  prompt: ${j.prompt.replace(/\s+/g, ' ')}`, wide * 2)))
    if (j.status === 'running') for (const p of j.progress.slice(-3)) lines.push(clip(`  ▸ ${p}`, wide))
    else for (const l of j.result.split('\n').filter(Boolean).slice(0, 3)) lines.push(clip(`  ${l}`, wide))
    // The last two messages in or out: the steering, and the team talking.
    for (const m of j.messages.slice(-2)) lines.push(paint('35', clip(`  ✉ ${m.from} → ${m.to}: ${m.text.replace(/\s+/g, ' ')}`, wide)))
    if (j.note && j.status !== 'done') lines.push(paint('31', clip(`  ! ${j.note.replace(/\s+/g, ' ')}`, wide * 2)))
    lines.push('')
  }
  return lines.join('\n')
}

const draw = () => {
  const text = render()
  process.stdout.write((tty && !once ? '\x1b[H\x1b[2J' : '') + text + '\n')
}
draw()
if (!once) setInterval(draw, every * 1000)
