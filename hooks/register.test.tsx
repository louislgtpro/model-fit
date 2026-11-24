import { expect, test } from 'claude-code/testing'

test('un tour complet: verdict avant la 1re requête, apprentissage à la fin', async ($, on) => {
  const mem: Record<string, unknown> = {} // le store du mod, lisible par le test
  on('store.get', (_, e) => ({ value: mem[e.key] }))
  on('store.set', (_, e) => ((mem[e.key] = e.value), { value: undefined }))
  on('command.register', () => ({ value: { command: 'fit' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] } as never
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('ui.toast', () => ({ value: undefined }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const text = 'renomme foo en bar dans utils.ts'
  await $.prompt.submit({ text } as never)
  await $.turn.start({ text, turnId: 't1' })
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', effort: 'xhigh', messageCount: 1 })) void _
  await $.turn.complete({ turnId: 't1', answer: 'fait', durationMs: 900, isAborted: false, reason: 'answer' } as never)

  const ui = await $.ui.mount({
    plugin: 'model-fit',
    component: 'AbovePrompt',
    surface: 'terminal',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false },
  } as never)

  // renommer une variable (difficulté ~8) sous Opus xhigh: Haiku · low suffit
  expect((await ui.find({ type: 'Text', text: /trop élevé/ }))?.text).toContain('Haiku · low')
  expect((await ui.find({ type: 'Text', text: /Opus 5\.5/ }))?.text).toBe('Opus 5.5 · xhigh')
  await ui.unmount()

  // 1 tour sans outil appris: difficulté observée faible
  const history = mem.history as { o: number }[]
  expect(history.length).toBe(1)
  expect(history[0]?.o).toBeLessThan(6)
})
