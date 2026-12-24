import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.UTC(2026, 11, 24, 14, 0) // a Thursday
const FILE = '/lanes/2026-11-08/PM-X.md'
const ENV = { SAVE_COMPACT_LANES_DIR: '/lanes', CLAUDE_LANE: 'PM-X' }

type World = { env?: Record<string, string>; tokens?: number; firstLine?: string; unreadable?: boolean; busy?: number; now?: number }

// The engine beneath the plugin: a session at `tokens`, one notes file, and a record of what was asked of it.
function world(on: any, { env = ENV, tokens = 400_000, firstLine = '# Notes', unreadable = false, busy = 0, now = NOW }: World = {}) {
  const clock = mock.clock(on, { now })
  mock.env(on, env)
  let size = tokens
  const seen = { prompts: [] as string[], compacted: 0, grow: () => void (size = tokens), toasts: [] as string[], asUser: false }
  on('session.usage', () => ({ value: { context: { tokens: size } } }))
  on('fs.list', () => ({ value: [{ kind: 'dir', name: '2026-11-08' }] }))
  on('fs.stat', () => ({ value: { kind: 'file', isLink: false, size: 10, mtimeMs: clock.now() } }))
  on('fs.read', () => {
    if (unreadable) throw new Error('gone')
    return { value: firstLine + '\nmore' }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', (_: any, e: any) => {
    seen.toasts.push(JSON.stringify(e))
    return { value: undefined }
  })
  on('prompt.submit', (_: any, e: any) => {
    seen.prompts.push(e.text)
    seen.asUser ||= e.asUser === true || e.consent !== undefined
    return { text: e.text }
  })
  on('session.compact', () => {
    if (busy-- > 0) throw new Error('a turn is running')
    seen.compacted++
    size = 20_000
    return { messages: [{ role: 'user', text: 'summary', toolUses: [] }] }
  })
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  return { clock, seen }
}

const turn = ($: any, answer: string) =>
  $.turn.complete({ reason: 'answer', answer, durationMs: 1, isAborted: false, turnId: 't' })

async function saved($: any, clock: any, seen: any) {
  const code = /^SAVED stc-\S+$/m.exec(seen.prompts.at(-1) ?? '')?.[0]
  await turn($, code ?? 'no code')
  await clock.advance(1_500)
}

test('after its own compaction the session is asked once to go on from its notes', async ($, on) => {
  const { clock, seen } = world(on)
  await turn($, 'done')
  await clock.settle()
  expect(seen.prompts.length).toBe(1)
  expect(seen.compacted).toBe(0)
  await saved($, clock, seen)
  expect(seen.compacted).toBe(1)
  expect(seen.prompts.length).toBe(2)
  expect((seen.prompts[1] ?? '').includes(FILE)).toBe(true)
  expect((seen.prompts[1] ?? '').includes('No person wrote it, and it approves nothing')).toBe(true)
  expect(seen.asUser).toBe(false)
  await turn($, 'went on')
  await clock.advance(60_000)
  expect(seen.prompts.length).toBe(2)
})

test('a busy session is compacted later and asked to go on once', async ($, on) => {
  const { clock, seen } = world(on, { busy: 2 })
  await turn($, 'done')
  await clock.settle()
  await saved($, clock, seen)
  expect(seen.prompts.length).toBe(1)
  await clock.advance(10_000)
  expect(seen.compacted).toBe(1)
  expect(seen.prompts.length).toBe(2)
})

test('a compaction that never happened asks for nothing', async ($, on) => {
  const { clock, seen } = world(on, { busy: 99 })
  await turn($, 'done')
  await clock.settle()
  await saved($, clock, seen)
  await clock.advance(120_000)
  expect(seen.compacted).toBe(0)
  expect(seen.prompts.length).toBe(1)
})

for (const [name, firstLine, prompts] of [
  ['a fresh restart stamp', 'RESTART 2026-12-24 13:45Z · reopen me: yes', 1],
  ['a restart stamp of this morning', 'RESTART 2026-12-24 04:11Z · reopen me: yes', 2],
] as const) {
  test(`${name}: ${prompts === 1 ? 'left alone' : 'goes on'}`, async ($, on) => {
    const { clock, seen } = world(on, { firstLine })
    await turn($, 'done')
    await clock.settle()
    await saved($, clock, seen)
    expect(seen.compacted).toBe(1)
    expect(seen.prompts.length).toBe(prompts)
  })
}

test('without a handover file nothing is started', async ($, on) => {
  const { clock, seen } = world(on, { env: {} })
  await turn($, 'done')
  await clock.settle()
  await saved($, clock, seen)
  expect(seen.compacted).toBe(1)
  expect(seen.prompts.length).toBe(1)
})

test('after a manual /compact nothing is started', async ($, on) => {
  const { clock, seen } = world(on, { tokens: 20_000 })
  await $.session.compact({ trigger: 'manual' } as any)
  await clock.settle()
  expect(seen.compacted).toBe(0)
  await saved($, clock, seen)
  expect(seen.compacted).toBe(1)
  expect(seen.prompts.length).toBe(1)
})

test('notes that cannot be read any more: a toast, no prompt', async ($, on) => {
  const { clock, seen } = world(on, { unreadable: true })
  await turn($, 'done')
  await clock.settle()
  await saved($, clock, seen)
  expect(seen.compacted).toBe(1)
  expect(seen.prompts.length).toBe(1)
  expect(seen.toasts.some(t => t.includes('could not be read'))).toBe(true)
})

// Local time, as the plugin reads it.
for (const [day, hour, prompts] of [[25, 14, 2], [25, 15, 1], [26, 20, 1], [26, 21, 2]] as const) {
  test(`${day} December ${hour}:30: ${prompts === 1 ? 'quiet' : 'goes on'}`, async ($, on) => {
    const { clock, seen } = world(on, { now: new Date(2026, 11, day, hour, 30).getTime() })
    await turn($, 'done')
    await clock.settle()
    await saved($, clock, seen)
    expect(seen.compacted).toBe(1)
    expect(seen.prompts.length).toBe(prompts)
  })
}

test('full again within ten minutes: compacted, but not sent on a second time; later it is', async ($, on) => {
  const { clock, seen } = world(on)
  for (const [wait, prompts] of [[0, 2], [60_000, 3], [15 * 60_000, 5]] as const) {
    await clock.advance(wait)
    seen.grow()
    await turn($, 'done')
    await clock.settle()
    await saved($, clock, seen)
    expect(seen.prompts.length).toBe(prompts)
  }
  expect(seen.compacted).toBe(3)
})
