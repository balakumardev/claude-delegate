// Messaging helpers (hooks/team.ts) and how an adapter hands over the live input and the mailbox (hooks/adapters.ts).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildArgv, describeAdapters, mergeAdapters, teamPreamble } from '../hooks/adapters.ts'
import { findJob, messageWake, nameProblem, parseMail, sendReport, unreadFrom } from '../hooks/team.ts'

const shipped = JSON.parse(readFileSync(new URL('../config/adapters.json', import.meta.url), 'utf8'))
const all = mergeAdapters(shipped, null)
const team = { jobDir: '/jobs/jabc', scriptsDir: '/plug/scripts', preamble: teamPreamble({ id: 'jabc', name: 'rev', live: true, persist: false }) }

test('names: letters, digits, - and _, not reserved, not taken by a live job', () => {
  const jobs = [{ id: 'j1', name: 'rev', status: 'running' }, { id: 'j2', name: 'old', status: 'done' }]
  assert.equal(nameProblem('fresh-1', jobs), '')
  assert.equal(nameProblem('old', jobs), '', 'a finished job releases its name')
  assert.match(nameProblem('rev', jobs), /already used by job j1/)
  assert.match(nameProblem('all', jobs), /reserved/)
  assert.match(nameProblem('Parent', jobs), /reserved/)
  assert.match(nameProblem('has space', jobs), /must be 1 to 32/)
  assert.match(nameProblem('', jobs), /must be 1 to 32/)
})

test('a name means the job still alive, an id always means that job', () => {
  const jobs = [
    { id: 'j1', name: 'rev', status: 'done' },
    { id: 'j2', name: 'rev', status: 'idle' },
  ]
  assert.equal(findJob(jobs, 'rev').id, 'j2')
  assert.equal(findJob(jobs, 'j1').id, 'j1')
  assert.equal(findJob([{ id: 'j1', name: 'rev', status: 'done' }], 'rev').id, 'j1')
  assert.equal(findJob(jobs, 'nobody'), undefined)
})

test('mailbox lines: whole lines after a seq, a half-written line is skipped', () => {
  const text = '{"seq":1,"from":"a","to":"parent","text":"x","at":1}\n{"seq":2,"from":"a","to":"parent","text":"y","at":2}\n{"seq":3,"from":"a","to"'
  assert.deepEqual(parseMail(text).map(m => m.seq), [1, 2])
  assert.deepEqual(parseMail(text, 1).map(m => m.seq), [2])
})

test('the send report says only what is known', () => {
  assert.match(sendReport({ id: 'j1', ok: true, live: true, taken: true, seq: 1 }, 'claude', false), /delivered to claude's input.*next step/)
  assert.match(sendReport({ id: 'j1', ok: true, live: true, taken: false, seq: 2 }, 'claude', false), /queued as message 2.*had not taken it/)
  assert.match(sendReport({ id: 'j1', ok: true, live: false, seq: 1 }, 'codex', false), /check_inbox.*interrupt true/)
  assert.match(sendReport({ id: 'j1', name: 'rev', ok: false, why: 'the job has already finished' }, 'claude', false), /rev \(j1\): not delivered: the job has already finished/)
})

test('the wake-up says who wrote and how to read and answer, and carries none of the agent\'s words', () => {
  const text = messageWake('j1', 'rev', [{ ask: true }])
  assert.match(text, /waiting for a reply/)
  assert.match(text, /delegate_result \{"id":"j1"\}/)
  assert.match(text, /delegate_send \{"to":"rev"/)
  // the agent's text is another model's: it reaches the parent through delegate_result, labelled as data, never as a prompt
  assert.doesNotMatch(messageWake('j1', 'rev', [{ ask: false }]), /waiting for a reply/)
})

test('unreadFrom: the last n messages to the parent, none for 0 (slice(-0) would return them all)', () => {
  const msgs = [
    { dir: 'out', to: 'parent', seq: 1 },
    { dir: 'in', to: 'rev', seq: 1 },
    { dir: 'out', to: 'parent', seq: 2 },
    { dir: 'out', to: 'peer', seq: 3 },
    { dir: 'out', to: 'parent', seq: 4 },
  ]
  assert.deepEqual(unreadFrom(msgs, 0), [])
  assert.deepEqual(unreadFrom(msgs, 1).map(m => m.seq), [4])
  assert.deepEqual(unreadFrom(msgs, 2).map(m => m.seq), [2, 4])
  assert.deepEqual(unreadFrom(msgs, 9).map(m => m.seq), [1, 2, 4])
})

test('claude: stream-json input with replay, the mailbox as an MCP config, the preamble before the prompt', () => {
  const { argv, stdin } = buildArgv(all.claude, { prompt: 'do it', model: 'haiku', mode: 'read', team })
  assert.ok(argv.includes('--input-format') && argv.includes('stream-json'))
  assert.ok(argv.includes('--replay-user-messages'))
  const cfg = JSON.parse(argv[argv.indexOf('--mcp-config') + 1])
  assert.deepEqual(cfg.mcpServers.teammate, { command: '{python}', args: ['/plug/scripts/mailbox.py', '--job-dir', '/jobs/jabc'] })
  assert.ok(stdin.startsWith('This is') === false && stdin.includes('job jabc, named "rev"') && stdin.endsWith('do it'))
  assert.ok(argv.includes('mcp__teammate__send_message'), 'read mode must allow the mailbox tools')
  assert.ok(argv.indexOf('mcp__teammate__send_message') < argv.indexOf('--disallowedTools'))
})

test('claude without a team: no mailbox, still steerable', () => {
  const { argv, stdin } = buildArgv(all.claude, { prompt: 'do it', model: 'haiku', mode: 'write' })
  assert.ok(!argv.includes('--mcp-config'))
  assert.ok(argv.includes('--input-format'))
  assert.equal(stdin, 'do it')
})

test('a resume does not repeat the preamble but keeps the mailbox', () => {
  const { argv, stdin } = buildArgv(all.claude, { prompt: 'and now?', session: 's-1', mode: 'write', team: { ...team, preamble: undefined } })
  assert.ok(argv.includes('--resume') && argv.includes('--mcp-config'))
  assert.equal(stdin, 'and now?')
})

test('codex: the mailbox goes in as -c overrides that parse as TOML strings and arrays', () => {
  const { argv } = buildArgv(all.codex, { prompt: 'p', mode: 'read', team: { ...team, scriptsDir: '/plug dir/scripts' } })
  const cs = argv.flatMap((a, i) => (argv[i - 1] === '-c' ? [a] : []))
  assert.ok(cs.includes('mcp_servers.teammate.command="{python}"'))
  assert.ok(cs.includes('mcp_servers.teammate.default_tools_approval_mode="approve"'))
  const args = cs.find(c => c.startsWith('mcp_servers.teammate.args='))
  assert.deepEqual(JSON.parse(args.slice('mcp_servers.teammate.args='.length)), ['/plug dir/scripts/mailbox.py', '--job-dir', '/jobs/jabc'])
  assert.equal(argv.at(-1).includes('p'), true)
})

test('agents without live input or a mailbox are described as such, and are built without either', () => {
  assert.match(describeAdapters({ claude: all.claude }), /steerable while it runs/)
  assert.match(describeAdapters({ codex: all.codex }), /steering is read when it calls check_inbox/)
  assert.match(describeAdapters({ grok: all.grok }), /cannot be messaged while it runs/)
})

test('whenToUse: the person\'s own line is appended to the agent\'s entry, on one line, and inherited only by what extends it', () => {
  const mine = { adapters: { fast: { extends: 'claude', tier: 'cheap', whenToUse: 'chores, greps,\nbulk edits;   never decisions' }, deep: { extends: 'fast', whenToUse: 'hard debugging' } } }
  const merged = mergeAdapters(shipped, mine)
  assert.match(describeAdapters({ fast: merged.fast }), /\. Use it when: chores, greps, bulk edits; never decisions$/)
  assert.match(describeAdapters({ deep: merged.deep }), /Use it when: hard debugging$/)
  assert.doesNotMatch(describeAdapters({ claude: merged.claude }), /Use it when/)
  assert.doesNotMatch(describeAdapters({ x: { ...merged.fast, whenToUse: '   ' } }), /Use it when/)
  const { argv } = buildArgv(all.grok, { prompt: 'p', mode: 'read', team })
  assert.ok(!argv.some(a => a.includes('mailbox') || a.includes('teammate')))
})

test('the preamble tells a steerable agent its messages arrive as user turns, others to call check_inbox', () => {
  assert.match(teamPreamble({ id: 'j1', live: true, persist: false }), /reach you as user messages/)
  assert.match(teamPreamble({ id: 'j1', live: false, persist: false }), /call check_inbox/)
  assert.match(teamPreamble({ id: 'j1', live: true, persist: true }), /stay available/)
})
