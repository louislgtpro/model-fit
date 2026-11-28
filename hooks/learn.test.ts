import { expect, test } from 'claude-code/testing'

import type { Reading } from '../types'
import { estimate, outcome } from './fit'
import type { Past } from './learn'
import { reader, train, wanted } from './learn'

// A transcript reduced to the essentials, in the shape Claude Code writes.
const user = (text: unknown, extra: object) => JSON.stringify({ type: 'user', isSidechain: false, message: { role: 'user', content: text }, ...extra })
const said = (id: string, model = 'claude-opus-5-5', extra: object = {}, text = '') =>
  JSON.stringify({ type: 'assistant', isSidechain: false, effort: 'xhigh', message: { model, id, content: text ? [{ type: 'text', text }] : [] }, ...extra })
const FEATURE = 'Ajoute un export CSV sur la page des factures, avec un test.'

const LINES = [
  user(FEATURE, { turnOrigin: 'human', turnPromptId: 'p1', timestamp: '2026-11-01T10:00:00Z' }),
  said('m1'),
  said('m1', undefined, {}, 'Export added, the test passes.'), // same response, next block
  user([{ type: 'tool_result', tool_use_id: 't', content: 'a lot of text "turnOrigin":"human"' }], {}),
  said('m2'),
  said('s1', 'claude-haiku-5-5', { isSidechain: true }, 'subagent text'), // a subagent does not count
  user('Sigue sin funcionar, mismo error', { turnOrigin: 'human', turnPromptId: 'p2', timestamp: '2026-11-01T10:05:00Z' }),
  said('m3'),
  user('<task-notification>done</task-notification>', { turnOrigin: 'task_notification', timestamp: '2026-11-01T10:06:00Z' }),
  said('m4'), // a notification's turn: not part of the user's retry
  user('Explique ce que fait fit.ts', { turnOrigin: 'human', turnPromptId: 'p3', timestamp: '2026-11-01T10:07:00Z' }),
  said('m5'),
  user('[Request interrupted by user]', {}),
  'not JSON',
]

const read = () => {
  const turns: Past[] = []
  const on = reader(turns, 's')
  for (const l of LINES) if (wanted(l)) on(l)
  return turns
}

test('a transcript: user prompts, their requests, the setting of the first one, what came before', async () => {
  const turns = read()
  expect(turns.map(t => [t.id, t.steps, t.aborted ?? false])).toEqual([
    ['p1', 2, false],
    ['p2', 1, false],
    ['p3', 1, true],
  ])
  expect(turns[0]?.model).toBe('claude-opus-5-5')
  expect(turns[0]?.effort).toBe('xhigh')
  expect(turns[1]?.previous).toBe(FEATURE)
  expect(turns[1]?.reply).toBe('Export added, the test passes.')
})

test('replay: a retry in Spanish, read as such, raises the prompt it comes back to; the interrupted turn is dropped', async () => {
  const turns = read()
  const copy = turns.map(t => ({ ...t, session: 'copy', steps: 0 })) // forked session: ignored
  const labels: Record<string, Reading> = {
    p1: { d: 45, q: 0, v: 5, r: 'new', c: 0.8, t: ['csv', 'export', 'invoices'] },
    p2: { d: 40, q: 0, v: 3, r: 'retry', c: 0.9, t: ['bug'] },
  }
  const past = train([...turns, ...copy], labels)

  expect(past.length).toBe(1) // the retry is not learned, nor is the interrupted turn
  const est = estimate(FEATURE, labels.p1 ?? null, [], null)
  expect(past[0]).toEqual(expect.objectContaining({ id: 'p1', a: 45, p: 84, f: 1, o: outcome(est.prior, est.d, 84, true), s: 2 }))
})

test('replay without readings: the French and English patterns stand in for them', async () => {
  const turns = read()
  turns[1]!.text = 'toujours pas, même erreur'
  const past = train(turns)
  expect(past.length).toBe(1)
  expect(past[0]?.f).toBe(1)
  expect(past[0]?.a).toBe(undefined)
})
