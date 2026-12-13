// The session advice: which kind of session this is, and what it tells the model about the declared tiers.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeAdapters, guidanceFor, sessionKind } from '../hooks/adapters.ts'

const adapter = (extra = {}) => ({ kind: 'claude', label: 'x', bin: 'x', readOnly: 'tools', argv: [], modeArgs: { write: [] }, ...extra })
const cheapOnly = { a: adapter({ tier: 'cheap' }), b: adapter() }
const premiumOnly = { a: adapter({ tier: 'premium' }), b: adapter() }

test('an unset URL or Anthropic\'s own host is an official session; any other host is custom', () => {
  for (const u of [undefined, '', '  ', 'https://api.anthropic.com', 'https://api.anthropic.com/v1', 'HTTPS://API.ANTHROPIC.COM:443/']) {
    assert.equal(sessionKind(u), 'official', String(u))
  }
  for (const u of ['https://router.example:18911', 'http://localhost:8080', 'https://api.anthropic.com.evil.example', 'not a url']) {
    assert.equal(sessionKind(u), 'custom-host', u)
  }
})

test('official session: bulk work goes to the cheap agents, only once one is declared', () => {
  const text = guidanceFor('official', cheapOnly)
  assert.match(text, /bulk/)
  assert.match(text, /to a,/)
  assert.equal(guidanceFor('official', premiumOnly), '')
  assert.equal(guidanceFor('official', { a: adapter() }), '')
})

test('custom host: a review by the premium agents before any push, only once one is declared', () => {
  const text = guidanceFor('custom-host', premiumOnly)
  assert.match(text, /git push/)
  assert.match(text, /read-mode review/)
  assert.match(text, /ask a for/)
  assert.equal(guidanceFor('custom-host', cheapOnly), '')
})

test('several agents of a tier are listed in words', () => {
  const three = { a: adapter({ tier: 'cheap' }), b: adapter({ tier: 'cheap' }), c: adapter({ tier: 'cheap' }) }
  assert.match(guidanceFor('official', three), /to a, b and c, which cost less/)
  const two = { a: adapter({ tier: 'cheap' }), b: adapter({ tier: 'cheap' }) }
  assert.match(guidanceFor('official', two), /to a and b, which cost less/)
  assert.match(guidanceFor('official', cheapOnly), /to a, which costs less/)
})

test('the person can turn the advice off, or replace it for one kind of session', () => {
  assert.equal(guidanceFor('official', cheapOnly, false), '')
  assert.equal(guidanceFor('official', cheapOnly, { official: '' }), '')
  assert.match(guidanceFor('custom-host', premiumOnly, { official: 'x' }), /git push/)
  assert.equal(guidanceFor('official', cheapOnly, { official: 'Use {cheap} for chores. {premium}' }), 'Use a for chores.')
  // their own text stands even with no tier declared: they wrote it
  assert.equal(guidanceFor('custom-host', { a: adapter() }, { customHost: 'Ask somebody.' }), 'Ask somebody.')
})

test('the tool description carries the tier', () => {
  assert.match(describeAdapters({ a: adapter({ tier: 'cheap' }) }), /; cheap tier; /)
  assert.doesNotMatch(describeAdapters({ a: adapter() }), /tier/)
})
