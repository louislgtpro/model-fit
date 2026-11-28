import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

// What the small model answers for each request the tests send.
const READINGS: Record<string, object> = {
  'renomme foo en bar dans utils.ts': { task: 'Rename foo to bar', tags: ['rename', 'variable'], relation: 'new', difficulty: 8, quality: 0, steps: 2, confidence: 0.9 },
  'Sigue sin funcionar': { task: 'The rename still fails', tags: ['bug'], relation: 'retry', difficulty: 20, quality: 0, steps: 2, confidence: 0.8 },
  'Diseña la arquitectura completa del nuevo sistema de pagos': { task: 'Design a payment system architecture', tags: ['architecture', 'payments'], relation: 'new', difficulty: 74, quality: 0.6, steps: 12, confidence: 0.8 },
}

/** The engine beneath the mod: a store in memory, a session on Opus 5.5 · xhigh, a small model that answers from READINGS. */
function world(on: On, { answers = true } = {}) {
  const mem: Record<string, unknown> = { past: [], rules: 4 } // the import already done with the current rules
  const seen = { readings: 0, suggested: [] as string[], sent: [] as string[] }
  const clock = mock.clock(on, { now: 1_700_000_000_000 })
  on('store.get', (_, e) => ({ value: mem[e.key] }))
  on('store.set', (_, e) => ((mem[e.key] = e.value), { value: undefined }))
  on('command.register', () => ({ value: { command: 'fit' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }) as never)
  on('session.messages', () => ({ value: [] }))
  on('model.complete', (_, e) => {
    seen.readings++
    const prompt = String(e.prompt)
    const key = Object.keys(READINGS).find(k => prompt.includes(k))
    const value = answers && key ? { isAnswered: true, text: JSON.stringify(READINGS[key]), usage: {} } : { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: {} }
    return { value } as never
  })
  on('prompt.submit', (_, e) => (seen.sent.push(e.text), { text: e.text }))
  on('prompt.suggest', (_, e) => (seen.suggested.push(e.text), { isShown: true }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] } as never
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  return { mem, seen, clock }
}

test('the gate: a request too small for the setting is held before it reaches Claude, then sent on demand', async ($, on) => {
  const { mem, seen, clock } = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const submit = (text: string, kind = 'composer') => $.prompt.submit({ text, origin: { kind }, wait: false } as never) as Promise<{ text?: string; drop?: string }>
  const turn = async (turnId: string, text: string) => {
    await $.turn.start({ text, turnId })
    for await (const _ of $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', effort: 'xhigh', messageCount: 1 })) void _
    await $.turn.complete({ turnId, answer: 'done', durationMs: 900, isAborted: false, reason: 'answer' } as never)
  }
  const band = async () => {
    const ui = await $.ui.mount({ plugin: 'model-fit', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: false } } as never)
    const text = (await ui.find({ type: 'Text', text: /held|consistent|too/ }))?.text ?? ''
    await ui.unmount()
    return text
  }

  // renaming a variable on Opus xhigh: held, with the commands that apply the advice
  const first = await submit('renomme foo en bar dans utils.ts')
  expect(first.drop).toContain('held this request')
  expect(first.drop).toContain('Haiku · low')
  expect(first.drop).toContain('/model haiku and /effort low')
  expect(seen.sent).toEqual([])
  expect(await band()).toContain('⏸ held · ▼ too high → Haiku · low')
  await clock.advance(200)
  expect(seen.suggested).toEqual(['renomme foo en bar dans utils.ts']) // back within reach with Tab

  // submitted again unchanged: the person's choice, sent without a second reading
  expect((await submit('renomme foo en bar dans utils.ts')).text).toBe('renomme foo en bar dans utils.ts')
  expect(seen.readings).toBe(1)
  await turn('t1', 'renomme foo en bar dans utils.ts')
  const history = () => mem.history as { id: string; a?: number; p?: number; f?: number; o: number; t?: string[] }[]
  expect(history()).toEqual([expect.objectContaining({ id: 't1', a: 8, p: 84, f: 0, t: ['rename', 'variable'] })])

  // a retry in Spanish, read as such: held again on Opus xhigh, then sent with /fit send; the turn before is marked failed
  const retry = await submit('Sigue sin funcionar')
  expect(retry.drop).toContain('held')
  await $.command.run({ command: 'fit', args: 'send' } as never)
  await clock.advance(10)
  expect(seen.sent.at(-1)).toBe('Sigue sin funcionar')
  await turn('t2', 'Sigue sin funcionar')
  expect(history().length).toBe(1) // the retry itself is not learned
  expect(history()[0]?.f).toBe(1)
  expect(history()[0]?.o).toBeGreaterThan(25)

  // a hard request on a strong setting goes straight through
  expect((await submit('Diseña la arquitectura completa del nuevo sistema de pagos')).text).toContain('Diseña')
  expect(await band()).toContain('✓ consistent')
})

test('the gate holds only what a person typed', async ($, on) => {
  const { seen } = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const r = (await $.prompt.submit({ text: 'renomme foo en bar dans utils.ts', origin: { kind: 'task-notification' }, wait: false } as never)) as { text?: string }
  expect(r.text).toBe('renomme foo en bar dans utils.ts')
  expect(seen.readings).toBe(0)
})

test('without the small model, the local rules judge and the gate still works', async ($, on) => {
  world(on, { answers: false })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const r = (await $.prompt.submit({ text: 'renomme foo en bar dans utils.ts', origin: { kind: 'composer' }, wait: false } as never)) as { drop?: string }
  expect(r.drop).toContain('Haiku')
})
