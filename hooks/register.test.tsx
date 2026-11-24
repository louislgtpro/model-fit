import { expect, test } from 'claude-code/testing'

test('deux tours: verdict avant la 1re requête, apprentissage, puis reprise qui corrige le tour d’avant', async ($, on) => {
  const mem: Record<string, unknown> = { past: [] } // le store du mod, lisible par le test; import déjà fait
  on('store.get', (_, e) => ({ value: mem[e.key] }))
  on('store.set', (_, e) => ((mem[e.key] = e.value), { value: undefined }))
  on('clock.now', () => ({ value: 1_700_000_000_000 }))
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

  const run = async (turnId: string, text: string) => {
    await $.prompt.submit({ text } as never)
    await $.turn.start({ text, turnId })
    for await (const _ of $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', effort: 'xhigh', messageCount: 1 })) void _
    await $.turn.complete({ turnId, answer: 'fait', durationMs: 900, isAborted: false, reason: 'answer' } as never)
  }
  const band = () =>
    $.ui.mount({
      plugin: 'model-fit',
      component: 'AbovePrompt',
      surface: 'terminal',
      props: { hasSurvey: false, isCollapsed: false, isWorking: false },
    } as never)

  await run('t1', 'renomme foo en bar dans utils.ts')
  let ui = await band()
  // renommer une variable (difficulté ~8) sous Opus xhigh: Haiku · low suffit
  expect((await ui.find({ type: 'Text', text: /trop élevé/ }))?.text).toContain('Haiku · low')
  expect((await ui.find({ type: 'Text', text: /Opus 5\.5/ }))?.text).toBe('Opus 5.5 · xhigh')
  await ui.unmount()

  // 1 tour réussi, 1 requête: difficulté retenue = l'estimation, volume = 1
  const history = () => mem.history as { id: string; o: number; s: number }[]
  expect(history().length).toBe(1)
  expect(history()[0]?.id).toBe('t1')
  expect(history()[0]?.s).toBe(1)
  expect(history()[0]?.o).toBeLessThan(15)

  await run('t2', 'toujours pas, il reste des foo')
  // la reprise relève le tour t1 de 20 points, n'est pas apprise elle-même, et part de ce niveau
  expect(history().length).toBe(1)
  expect(history()[0]?.o).toBeGreaterThan(25)
  ui = await band()
  const d = Number(/difficulté (\d+)/.exec((await ui.find({ type: 'Text', text: /difficulté/ }))?.text ?? '')?.[1])
  expect(d).toBeGreaterThan(25)
  await ui.unmount()
})
