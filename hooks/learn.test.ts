import { expect, test } from 'claude-code/testing'

import { estimate, outcome } from './fit'
import type { Past } from './learn'
import { reader, train, wanted } from './learn'

// Un transcript réduit à l'essentiel, dans la forme qu'écrit Claude Code.
const user = (text: unknown, extra: object) => JSON.stringify({ type: 'user', isSidechain: false, message: { role: 'user', content: text }, ...extra })
const said = (id: string, model = 'claude-opus-5-5', extra: object = {}) =>
  JSON.stringify({ type: 'assistant', isSidechain: false, effort: 'xhigh', message: { model, id, content: [] }, ...extra })
const FEATURE = 'Ajoute un export CSV sur la page des factures, avec un test.'

const LINES = [
  user(FEATURE, { turnOrigin: 'human', turnPromptId: 'p1', timestamp: '2026-11-01T10:00:00Z' }),
  said('m1'),
  said('m1'), // même réponse, bloc suivant
  user([{ type: 'tool_result', tool_use_id: 't', content: 'beaucoup de texte "turnOrigin":"human"' }], {}),
  said('m2'),
  said('s1', 'claude-haiku-5-5', { isSidechain: true }), // un sous-agent ne compte pas
  user('toujours pas, même erreur', { turnOrigin: 'human', turnPromptId: 'p2', timestamp: '2026-11-01T10:05:00Z' }),
  said('m3'),
  user('<task-notification>fini</task-notification>', { turnOrigin: 'task_notification', timestamp: '2026-11-01T10:06:00Z' }),
  said('m4'), // tour d'une notification: n'appartient pas à ta reprise
  user('Explique ce que fait fit.ts', { turnOrigin: 'human', turnPromptId: 'p3', timestamp: '2026-11-01T10:07:00Z' }),
  said('m5'),
  user('[Request interrupted by user]', {}),
  'pas du JSON',
]

test('un transcript: tes demandes, leurs requêtes, le réglage de la 1re', async () => {
  const turns: Past[] = []
  const on = reader(turns, 's')
  for (const l of LINES) if (wanted(l)) on(l)
  expect(turns.map(t => [t.id, t.steps, t.aborted ?? false])).toEqual([
    ['p1', 2, false],
    ['p2', 1, false],
    ['p3', 1, true],
  ])
  expect(turns[0]?.model).toBe('claude-opus-5-5')
  expect(turns[0]?.effort).toBe('xhigh')
})

test('rejouer: la reprise relève la demande qu’elle reprend, le tour interrompu est écarté', async () => {
  const turns: Past[] = []
  const on = reader(turns, 's')
  for (const l of LINES) if (wanted(l)) on(l)
  const copy = turns.map(t => ({ ...t, session: 'copie', steps: 0 })) // session dupliquée: ignorée
  const past = train([...turns, ...copy])

  expect(past.length).toBe(1) // la reprise n'est pas apprise, l'interrompu non plus
  const { d, h } = estimate(FEATURE, [], null)
  expect(past[0]).toEqual({ id: 'p1', w: estimate(FEATURE, [], null).words, h, o: outcome(h, d, 84, true), s: 2 })
})
