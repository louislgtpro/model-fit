import { expect, test } from 'claude-code/testing'

import { estimate, outcome } from './fit'
import type { Past } from './learn'
import { reader, train, wanted } from './learn'

// A transcript reduced to the essentials, in the shape Claude Code writes.
const user = (text: unknown, extra: object) => JSON.stringify({ type: 'user', isSidechain: false, message: { role: 'user', content: text }, ...extra })
const said = (id: string, model = 'claude-opus-5-5', extra: object = {}) =>
  JSON.stringify({ type: 'assistant', isSidechain: false, effort: 'xhigh', message: { model, id, content: [] }, ...extra })
const FEATURE = 'Ajoute un export CSV sur la page des factures, avec un test.'

const LINES = [
  user(FEATURE, { turnOrigin: 'human', turnPromptId: 'p1', timestamp: '2026-11-01T10:00:00Z' }),
  said('m1'),
  said('m1'), // same response, next block
  user([{ type: 'tool_result', tool_use_id: 't', content: 'a lot of text "turnOrigin":"human"' }], {}),
  said('m2'),
  said('s1', 'claude-haiku-5-5', { isSidechain: true }), // a subagent does not count
  user('toujours pas, même erreur', { turnOrigin: 'human', turnPromptId: 'p2', timestamp: '2026-11-01T10:05:00Z' }),
  said('m3'),
  user('<task-notification>done</task-notification>', { turnOrigin: 'task_notification', timestamp: '2026-11-01T10:06:00Z' }),
  said('m4'), // a notification's turn: not part of the user's retry
  user('Explique ce que fait fit.ts', { turnOrigin: 'human', turnPromptId: 'p3', timestamp: '2026-11-01T10:07:00Z' }),
  said('m5'),
  user('[Request interrupted by user]', {}),
  'not JSON',
]

test('a transcript: user prompts, their requests, the setting of the first one', async () => {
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

test('replay: a retry raises the prompt it comes back to, the interrupted turn is dropped', async () => {
  const turns: Past[] = []
  const on = reader(turns, 's')
  for (const l of LINES) if (wanted(l)) on(l)
  const copy = turns.map(t => ({ ...t, session: 'copy', steps: 0 })) // forked session: ignored
  const past = train([...turns, ...copy])

  expect(past.length).toBe(1) // the retry is not learned, nor is the interrupted turn
  const { d, h } = estimate(FEATURE, [], null)
  expect(past[0]).toEqual({ id: 'p1', w: estimate(FEATURE, [], null).words, h, o: outcome(h, d, 84, true), s: 2, q: 0 })
})
