import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'delegate',
  component: 'Pane',
  requestId: 'delegations',
  props: {
    title: 'Delegations',
    isFocused: false,
    bodyColumns: 70,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const job = (over: Record<string, unknown>) => ({
  id: 'j1', agent: 'codex', model: 'gpt-x', mode: 'read', prompt: 'Review the diff in src/api.ts',
  cwd: '/', dir: '/d', startedAt: 0, status: 'running', offset: 0, progress: [], result: '', notify: true,
  ...over,
})

test('the pane shows each delegation, its prompt and progress, on every surface', async ($, on) => {
  on('state.get', (_, e) =>
    e.key === 'tick'
      ? { value: { value: 42_000, version: 1 } }
      : {
          value: {
            version: 1,
            value: {
              shape: 'jobs-2',
              value: [
                job({ id: 'j1', progress: ['Read src/api.ts', 'Bash git diff'] }),
                job({ id: 'j2', agent: 'claude', model: 'opus', status: 'done', endedAt: 12_000, result: '3 issues found\nsecond line' }),
                job({ id: 'j3', agent: 'grok', status: 'failed', endedAt: 9_000, note: 'quota exceeded' }),
                job({
                  id: 'j4', name: 'reviewer', agent: 'claude', model: 'haiku', status: 'idle', turns: 2, unread: 1, result: 'looks fine',
                  messages: [
                    { seq: 1, dir: 'in', from: 'parent', to: 'reviewer', text: 'also check the tests', at: 1 },
                    { seq: 1, dir: 'out', from: 'reviewer', to: 'parent', text: 'which branch?', at: 2 },
                  ],
                }),
              ],
            },
          },
        },
  )

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect((await ui.find({ type: 'Text', text: /4 delegated · 1 running · 1 idle/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /● j1 .*codex · gpt-x · read · running 42s/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /prompt: Review the diff/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /▸ Bash git diff/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /✓ j2 .*claude · opus .* done 12s/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /3 issues found/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /! quota exceeded/ }))?.text).toBeDefined()
    // a named, idle teammate: its name, turn count, unread count and the last messages in and out
    expect((await ui.find({ type: 'Text', text: /◌ j4 “reviewer” .*idle \(turn 2\) .*✉ 1 new/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /✉ parent → reviewer: also check the tests/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /✉ reviewer → parent: which branch\?/ }))?.text).toBeDefined()
    await ui.unmount()
  }
})

test('with no jobs the pane says so', async $ => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await ui.find({ type: 'Text' }))?.text).toBe('No delegations yet.')
  await ui.unmount()
})
