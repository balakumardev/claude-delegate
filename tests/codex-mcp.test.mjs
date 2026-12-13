// The Codex plugin cannot name its own install path (Codex does not expand ${PLUGIN_ROOT} for this plugin type),
// so codex/mcp.json carries a bootstrap that finds the installed copy. This runs that exact script against a fake plugin cache.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const script = JSON.parse(readFileSync(join(here, '..', 'codex', 'mcp.json'), 'utf8')).mcpServers.delegate.args[1]

function fakeHome(layout) {
  const home = mkdtempSync(join(tmpdir(), 'delegate-bootstrap-'))
  for (const [market, version] of layout) {
    const d = join(home, 'plugins', 'cache', market, 'delegate', version, 'codex')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'server.mjs'), `console.log(${JSON.stringify(`${market}@${version}`)})\n`)
  }
  return home
}
const run = home => spawnSync('node', ['-e', script], { env: { PATH: process.env.PATH, CODEX_HOME: home }, encoding: 'utf8' })

test('starts the highest installed version, comparing numbers not text', () => {
  const r = run(fakeHome([['claude-delegate', '0.2.0'], ['claude-delegate', '0.10.0'], ['claude-delegate', '0.9.0']]))
  assert.equal(r.stdout.trim(), 'claude-delegate@0.10.0')
})

test('ignores a plugin of the same name from another marketplace', () => {
  const r = run(fakeHome([['claude-delegate', '0.1.0'], ['someone-else', '9.9.9']]))
  assert.equal(r.stdout.trim(), 'claude-delegate@0.1.0')
})

test('says so and exits non-zero when nothing is installed', () => {
  const r = run(fakeHome([]))
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /no installed plugin/)
})

test('keeps the session directory: the manifest sets no cwd', () => {
  const s = JSON.parse(readFileSync(join(here, '..', 'codex', 'mcp.json'), 'utf8')).mcpServers.delegate
  assert.equal(s.cwd, undefined)
  assert.ok(s.env_vars.includes('DELEGATE_DEPTH') && s.env_vars.includes('CODEX_HOME'))
})
