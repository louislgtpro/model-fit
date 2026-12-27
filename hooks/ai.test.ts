import { expect, test } from 'claude-code/testing'

import { batch, parseBatch, parseReading, single } from './ai'

test('a reading is parsed from a reply, even wrapped in prose or a code fence', async () => {
  const r = parseReading('Here it is:\n```json\n{"task":"Rename a variable","tags":["Rename","variable"],"relation":"new","difficulty":8,"quality":0,"steps":2,"confidence":0.9}\n```')
  expect(r).toEqual({ d: 8, q: 0, v: 2, r: 'new', c: 0.9, t: ['rename', 'variable'], task: 'Rename a variable' })
})

test('out-of-range or missing values are clamped or defaulted; no difficulty, no reading', async () => {
  expect(parseReading('{"difficulty":140,"quality":3,"steps":0,"relation":"maybe","confidence":-1}')).toEqual({ d: 100, q: 1, v: 1, r: 'new', c: 0, t: [] })
  expect(parseReading('{"difficulty":40}')?.c).toBe(0.5)
  expect(parseReading('{"quality":0.5}')).toBe(null)
  expect(parseReading('not JSON at all')).toBe(null)
  expect(parseReading('{"difficulty": 40,')).toBe(null)
})

test('a batch reply is matched by id; missing or broken items stay empty', async () => {
  const out = parseBatch('[{"id":2,"difficulty":70},{"id":0,"difficulty":10,"relation":"retry"},{"id":9,"difficulty":5}]', 3)
  expect(out.map(x => x?.d ?? null)).toEqual([10, null, 70])
  expect(out[0]?.r).toBe('retry')
  expect(parseBatch('[{"id":0,"difficulty":10}', 2)).toEqual([null, null]) // cut short
})

test('the prompt keeps the start and the end of a long request, and its context', async () => {
  const long = `GOAL ${'x'.repeat(9000)} END`
  const p = single({ text: long, previous: 'Do the design', reply: 'Here are three options: M1, M2, M3.' })
  expect(p).toContain('GOAL')
  expect(p).toContain('END')
  expect(p).toContain('characters cut')
  expect(p).toContain('<previous_request>\nDo the design')
  expect(p).toContain('M1, M2, M3')
  expect(p.length).toBeLessThan(7000)
  const b = batch([{ text: 'one' }, { text: 'two' }])
  expect(b).toContain('<item id="1">')
  expect(b).toContain('JSON array')
})
