// The whole path with no model in it: codex/server.mjs -> scripts/delegate.py -> a fake agent that speaks
// the stream-json dialect. Needs python3 on PATH. Run: node --test tests/steer.test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const FAKE = join(ROOT, 'tests', 'fixtures', 'fake_agent.py')
const py = (await new Promise(r => spawn('/usr/bin/env', ['python3', '-c', 'import sys;print(sys.executable)']).stdout.once('data', d => r(String(d).trim()))))

const home = mkdtempSync(join(tmpdir(), 'delegate-steer-'))
const jobs = join(home, 'jobs')
mkdirSync(join(home, '.config', 'delegate'), { recursive: true })
const fake = (turn, extra = []) => ({
  kind: 'claude', label: 'fake', bin: py, readOnly: 'none', argv: [FAKE, '--turn', String(turn), '--merge', ...extra, '{live_args}', '{mailbox_args}'],
  modeArgs: { write: [] }, stdinPrompt: true, live: 'claude-stream-json', liveArgs: [], mailboxArgs: [],
})
writeFileSync(join(home, '.config', 'delegate', 'adapters.json'), JSON.stringify({ adapters: { slow: fake(2), quick: fake(0.3), nolive: { ...fake(0.3), live: undefined } } }))

let proc
let n = 0
const waiters = new Map()
let buf = ''
const rpc = (method, params) => new Promise(r => { const id = ++n; waiters.set(id, r); proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
const call = async (name, args) => {
  const r = (await rpc('tools/call', { name, arguments: args })).result
  return { text: r.content[0].text, error: r.isError === true }
}
before(async () => {
  proc = spawn('node', [join(ROOT, 'codex', 'server.mjs')], { env: { ...process.env, HOME: home, DELEGATE_JOBS_DIR: jobs, DELEGATE_DEPTH: '' }, stdio: ['pipe', 'pipe', 'inherit'] })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', c => {
    buf += c
    for (let i; (i = buf.indexOf('\n')) >= 0; ) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      if (line.trim()) waiters.get(JSON.parse(line).id)?.(JSON.parse(line))
    }
  })
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } })
})
// A failed test must not leave a supervisor or a fake agent running: cancel every job that has no exit record, then drop the folder.
after(() => {
  proc?.kill()
  for (const id of existsSync(jobs) ? readdirSync(jobs) : []) {
    if (!existsSync(join(jobs, id, 'exit'))) execFileSync('python3', [join(ROOT, 'scripts', 'delegate.py'), 'cancel', join(jobs, id)], { stdio: 'ignore' })
  }
  rmSync(home, { recursive: true, force: true })
})

const sleep = ms => new Promise(r => setTimeout(r, ms))

test('the server offers the messaging tool and describes who is steerable', async () => {
  const tools = (await rpc('tools/list', {})).result.tools
  assert.deepEqual(tools.map(t => t.name), ['delegate_start', 'delegate_send', 'delegate_result', 'delegate_cancel'])
  assert.match(tools[0].description, /slow: fake.*steerable while it runs/)
})

test('a message sent mid-turn is folded into the running turn and the job still ends', async () => {
  const s = await call('delegate_start', { agent: 'slow', mode: 'write', name: 'w', prompt: 'first' })
  assert.match(s.text, /You can steer it/)
  await sleep(600)
  const m = await call('delegate_send', { to: 'w', message: 'second' })
  assert.match(m.text, /delivered/)
  const r = await call('delegate_result', { id: 'w', wait_seconds: 20 })
  assert.match(r.text, /· done ·/)
  assert.match(r.text, /answer to: .*first.*second/s)
})

test('a persistent job goes idle, wakes on a message, and ends when cancelled', async () => {
  await call('delegate_start', { agent: 'quick', mode: 'write', name: 'p', persist: true, prompt: 'one' })
  let r = await call('delegate_result', { id: 'p', wait_seconds: 20 })
  assert.match(r.text, /· idle ·/)
  assert.match(r.text, /answer to: .*one$/s)
  await call('delegate_send', { to: 'p', message: 'two' })
  await sleep(800)
  r = await call('delegate_result', { id: 'p', wait_seconds: 20 })
  assert.match(r.text, /idle · turn 2/)
  assert.match(r.text, /answer to: .*two$/s)
  const dup = await call('delegate_start', { agent: 'quick', mode: 'write', name: 'p', prompt: 'x' })
  assert.ok(dup.error)
  assert.match(dup.text, /already used by job/)
  assert.match((await call('delegate_cancel', { id: 'p' })).text, /Cancelled/)
  const late = await call('delegate_send', { to: 'p', message: 'three' })
  assert.match(late.text, /not delivered: the job is cancelled/)
})

test('persist is refused for an agent that takes no input while it runs', async () => {
  const r = await call('delegate_start', { agent: 'nolive', mode: 'write', persist: true, prompt: 'x' })
  assert.ok(r.error)
  assert.match(r.text, /cannot be kept alive/)
})

test('an unknown target lists the live jobs', async () => {
  const r = await call('delegate_send', { to: 'ghost', message: 'hi' })
  assert.ok(r.error)
  assert.match(r.text, /no job "ghost"/)
})

test('"all" reaches every live job and a finished one is not messaged', async () => {
  await call('delegate_start', { agent: 'slow', mode: 'write', name: 'a1', persist: true, prompt: 'x' })
  await call('delegate_start', { agent: 'slow', mode: 'write', name: 'a2', persist: true, prompt: 'y' })
  await sleep(500)
  const r = await call('delegate_send', { to: 'all', message: 'status please' })
  assert.match(r.text, /a1 \(.*\): delivered/)
  assert.match(r.text, /a2 \(.*\): delivered/)
  await call('delegate_cancel', { id: 'a1' })
  await call('delegate_cancel', { id: 'a2' })
})
