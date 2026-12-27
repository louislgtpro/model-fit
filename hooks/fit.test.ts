import { expect, test } from 'claude-code/testing'

import type { Reading, Sample } from '../types'
import { NEUTRAL, amendOf, calibrate, decide, estimate, isRetry, isThin, lagOf, needed, outcome, powerOf, prevOf, sampleOf, taste, turnCost, upgrade } from './fit'

// The local rules, the fallback, read French and English; other languages go through the reading (Spanish below).
const BIG = `Create a mode that analyzes, before each request, whether the model and effort are consistent.
- compute a difficulty from the history of my other projects
- compare with the cheapest model that is enough
- also show a warning when my limits drain too fast
I want the highest possible reliability, in all the plugin files (register.tsx, fit.ts).`
const GROS = `Crée un mode qui analyse avant chaque demande si le modèle et l'effort sont cohérents.
- calcule une difficulté à partir de l'historique de mes autres projets
- compare avec le modèle le moins cher qui suffit
- affiche aussi un avertissement quand mes limites partent trop vite
Je veux la plus grande fiabilité possible, dans tous les fichiers du plugin (register.tsx, fit.ts).`

const reading = (d: number, more: Partial<Reading> = {}): Reading => ({ d, q: 0, v: 3, r: 'new', c: 0.8, t: [], ...more })
const sure = (d: number, q = 0) => ({ d, q, sd: 0, steps: 1 })

test('local rules: a micro-edit is very simple, a large build is complex', async () => {
  expect(estimate('Why does this test fail?', null, [], null).d).toBeGreaterThan(25)
  expect(estimate('Why does this test fail?', null, [], null).d).toBeLessThan(45)
  const d = estimate(BIG, null, [], null).d
  expect(d).toBeGreaterThan(50)
  expect(d).toBeLessThan(80)
  expect(estimate('Do a complete security audit: SQL injection, auth, race conditions.', null, [], null).d).toBeGreaterThan(45)
  expect(estimate('rename foo to bar in utils.ts', null, [], null).d).toBeLessThan(15)
  // the same in French
  expect(estimate('renomme foo en bar dans utils.ts', null, [], null).d).toBeLessThan(15)
  expect(estimate('Pourquoi ce test échoue ?', null, [], null).d).toBeGreaterThan(25)
  expect(estimate(GROS, null, [], null).d).toBeGreaterThan(50)
  expect(estimate('Fais un audit de sécurité complet: injection SQL, auth, race conditions.', null, [], null).d).toBeGreaterThan(45)
})

test('with a reading, the reading leads and the rules count for 15 %, whatever the language', async () => {
  // Spanish: the rules know nothing of it, the reading does
  const es = estimate('Renombra la variable foo a bar en utils.ts', reading(8, { c: 0.9, t: ['rename', 'variable'] }), [], null)
  expect(es.d).toBeLessThan(15)
  expect(es.tags).toEqual(['rename', 'variable'])
  expect(estimate('Diseña la arquitectura del sistema de pagos', reading(72), [], null).d).toBeGreaterThan(60)
  // a confident reading is less uncertain than the rules alone
  expect(estimate('x', reading(40, { c: 0.9 }), [], null).sd).toBeLessThan(estimate('x', null, [], null).sd)
})

test('the recommended setting rises with difficulty', async () => {
  const tier = (d: number) => decide('opus', 'xhigh', sure(d)).best.tier
  expect(tier(10)).toBe('haiku')
  expect(tier(40)).toBe('sonnet')
  expect(tier(70)).toBe('sonnet') // Sonnet 5.6 at effort high is as strong as Opus 5.5 was
  expect(tier(85)).toBe('opus')
  expect(tier(97)).toBe('fable') // beyond what any setting meets with confidence: the strongest
})

test('generations: the 5.6 models are stronger than the 5.5 ones, and an older model is judged as it was', async () => {
  expect(lagOf('claude-sonnet-5-6')).toBe(0)
  expect(lagOf('claude-opus-5-6')).toBe(0)
  expect(lagOf('claude-sonnet-5-5')).toBe(16)
  expect(lagOf('claude-opus-5-5')).toBe(12)
  expect(lagOf('claude-opus-4-8-20260101')).toBe(16)
  expect(lagOf('claude-sonnet-5-20260101')).toBe(20)
  expect(lagOf('claude-haiku-5-5')).toBe(0)
  // a request that Sonnet 5.5 cannot meet, Sonnet 5.6 meets
  const hard = sure(68)
  expect(decide('sonnet', 'medium', hard, 0, null, lagOf('claude-sonnet-5-5')).kind).toBe('under')
  expect(decide('sonnet', 'medium', hard, 0, null, lagOf('claude-sonnet-5-6')).kind).toBe('ok')
  // the same setting is stronger by exactly the lag
  expect(powerOf('opus', 'high', lagOf('claude-opus-5-5'))).toBe(82)
  expect(powerOf('opus', 'high')).toBe(94)
})

test('cache reads cost less on Sonnet, Opus and Fable than on Haiku, as priced', async () => {
  // 100k tokens read per request: the read share is 0.05× of the input price on Opus, 0.025× on Fable, 0.1× on Haiku
  const read = (t: 'haiku' | 'opus' | 'fable') => turnCost(t, 'low', 1, 100_000, t) - turnCost(t, 'low', 1, 20_000, t)
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6
  expect(near(read('opus') / read('haiku'), (4 * 0.05) / (0.1 * 0.1))).toBe(true)
  expect(near(read('fable') / read('opus'), (8 * 0.025) / (4 * 0.05))).toBe(true)
})

test('verdicts: too high, too low, consistent', async () => {
  const over = decide('opus', 'xhigh', sure(10))
  expect(over.kind).toBe('over')
  expect(over.saving).toBeGreaterThan(90)
  expect(decide('haiku', 'low', sure(70)).kind).toBe('under')
  expect(decide('sonnet', 'medium', sure(45)).kind).toBe('ok')
  // a trivial request on a small setting deserves no alert…
  expect(decide('sonnet', 'low', sure(10)).kind).toBe('ok')
  // …but an easy and long task does: volume sizes the savings without changing the recommended setting
  const long = decide('sonnet', 'medium', { d: 20, q: 0, sd: 0, steps: 5 })
  expect(long.kind).toBe('over')
  expect(long.best).toEqual(decide('sonnet', 'medium', sure(20)).best)
})

test('an unsure estimate asks for a wider margin and raises fewer "too low" alerts', async () => {
  const sonnet55 = lagOf('claude-sonnet-5-5')
  expect(decide('sonnet', 'medium', { d: 68, q: 0, sd: 0, steps: 1 }, 0, null, sonnet55).kind).toBe('under')
  expect(decide('sonnet', 'medium', { d: 68, q: 0, sd: 12, steps: 1 }, 0, null, sonnet55).kind).toBe('ok')
  expect(decide('opus', 'medium', sure(62)).best.tier).toBe('sonnet')
  expect(decide('opus', 'medium', { d: 62, q: 0, sd: 16, steps: 1 }).best.tier).toBe('opus')
})

test('in a long conversation, a switch rewrites the cache: moving down to Sonnet stops paying off', async () => {
  // a new session: no cache to lose, Sonnet is enough and cheaper
  expect(decide('opus', 'xhigh', sure(40)).kind).toBe('over')
  // 150k tokens of context on Opus: Sonnet would first rewrite them all, so lowering the effort is what pays
  const deep = decide('opus', 'xhigh', sure(40), 150_000)
  expect(deep.best.tier).toBe('opus')
  expect(deep.kind).toBe('ok')
  // not even Haiku pays for the detour on a trivial request: it rewrites the cache twice, there and back
  expect(decide('opus', 'xhigh', sure(10), 150_000).best.tier).toBe('opus')
  expect(decide('sonnet', 'medium', sure(10), 100_000)).toEqual(expect.objectContaining({ kind: 'ok', best: { tier: 'sonnet', effort: 'low' } }))
  expect(turnCost('sonnet', 'low', 1, 150_000, 'opus')).toBeGreaterThan(turnCost('opus', 'low', 1, 150_000, 'opus'))
  // a long turn on a short context can still justify the detour
  expect(decide('opus', 'xhigh', { ...sure(10), steps: 40 }, 30_000).best.tier).toBe('haiku')
})

test('an advisor spares a setting a false "too low", and never justifies recommending a weaker model', async () => {
  const hard = sure(66)
  // alone, Sonnet 5.5 · medium is too low for this request; with a Fable advisor it stands a fair chance
  const old = lagOf('claude-sonnet-5-5')
  expect(decide('sonnet', 'medium', hard, 0, null, old).kind).toBe('under')
  const helped = decide('sonnet', 'medium', hard, 0, 'fable', old)
  expect(helped.kind).not.toBe('under')
  expect(helped.advised).toBe('fable')
  expect(helped.chance).toBeGreaterThan(decide('sonnet', 'medium', hard, 0, null, old).chance)
  // the recommendation is the same with or without it, so it adds no "too high" verdicts
  for (const d of [8, 30, 50, 66, 80]) {
    expect(decide('opus', 'xhigh', sure(d), 0, 'fable').best).toEqual(decide('opus', 'xhigh', sure(d)).best)
    expect(decide('opus', 'xhigh', sure(d), 0, 'fable').kind === 'over').toBe(decide('opus', 'xhigh', sure(d)).kind === 'over')
  }
  // a trivial request is not worth a consultation, and a working model as strong as the advisor gets no help
  expect(decide('opus', 'xhigh', sure(8), 0, 'fable')).toEqual(decide('opus', 'xhigh', sure(8)))
  expect(decide('fable', 'medium', hard, 0, 'fable')).toEqual(decide('fable', 'medium', hard))
})

test('quality demand raises the targeted setting for an open-ended task, not for a closed one', async () => {
  expect(['haiku', 'sonnet']).toContain(decide('opus', 'medium', sure(36)).best.tier) // a small model can do it…
  expect(decide('opus', 'medium', sure(36, 1)).best.tier).toBe('opus') // …with a less polished result
  expect(decide('opus', 'medium', sure(36, 0.6)).best.tier).toBe('sonnet')
  expect(decide('opus', 'medium', sure(36, 1)).best.effort).not.toBe('low')
  expect(decide('sonnet', 'medium', sure(36, 1), 0, null, lagOf('claude-sonnet-5-5')).kind).toBe('thin')
  expect(decide('opus', 'medium', sure(36, 1)).kind).toBe('ok')
  expect(decide('fable', 'medium', sure(36, 1)).kind).toBe('ok') // Opus 5.6 would do it for just over half the price
  expect(decide('fable', 'medium', sure(36, 0)).kind).toBe('over')
  // the rules (fallback) separate open-ended from closed tasks too
  expect(estimate('Design the home page of the site, polished and premium', null, [], null).q).toBeGreaterThan(0.9)
  expect(estimate('Fix the total on the monthly invoice', null, [], null).q).toBe(0)
  expect(estimate('Give me ideas for the launch', null, [], null).q).toBeGreaterThan(0)
  // "resume" is an English verb, "résume" a French request for a summary
  expect(estimate('Resume the migration', null, [], null).d).toBeGreaterThan(estimate('Résume la migration', null, [], null).d)
  expect(isRetry('Non-blocking writes are needed')).toBe(false)
  expect(estimate("Fais le design de la page d'accueil du site, soigné et premium", null, [], null).q).toBeGreaterThan(0.9)
  expect(estimate('Corrige le calcul du total dans la facture mensuelle', null, [], null).q).toBe(0)
})

const passed = (a: number, p: number, f: 0 | 1 = 0): Sample => ({ w: [], h: a, a, p, f, o: a, s: 3 })

test('calibration: passes on a weak setting lower the need, a short history barely moves it', async () => {
  expect(calibrate([]).w).toEqual(NEUTRAL.w)
  expect(needed(NEUTRAL, 40, 40)).toBe(40)
  // the reading said 50, Haiku (30) passed every time: those requests needed less
  const easy = calibrate(Array.from({ length: 40 }, () => passed(50, 30)))
  expect(needed(easy, 50, 50)).toBeLessThan(44)
  expect(calibrate([passed(50, 30)]).w[0]).toBeGreaterThan(48)
  // passes on Opus prove little; retries there raise the need, but less than a pass on Haiku lowers it
  expect(Math.abs(needed(calibrate(Array.from({ length: 40 }, () => passed(40, 84))), 40, 40) - 40)).toBeLessThan(1)
  const hard = calibrate(Array.from({ length: 40 }, (_, i) => passed(40, 84, i % 4 === 0 ? 1 : 0)))
  expect(needed(hard, 40, 40)).toBeGreaterThan(40)
  expect(hard.fails).toBe(10)
})

test('similar requests match across languages through the English keywords of the reading', async () => {
  const past: Sample[] = Array.from({ length: 5 }, () => ({ w: ['página', 'inicio'], t: ['homepage', 'layout', 'css'], h: 30, a: 30, o: 75, s: 8 }))
  const en = estimate('Redo the home page layout', reading(35, { t: ['homepage', 'layout', 'css'] }), past, null)
  expect(en.d).toBeGreaterThan(50)
  expect(en.steps).toBeGreaterThan(4)
})

test('a retry or a complaint continues the previous turn, in any language, and is never learned', async () => {
  const prev = { d: 40, fail: 60, q: 0.6, rich: 1 }
  const again = estimate('Sigue sin funcionar', reading(30, { r: 'retry', t: ['bug'] }), [], prev)
  expect(again.d).toBeGreaterThan(59)
  expect(again.words).toEqual([])
  expect(again.tags).toEqual([])
  const thin = estimate('Es demasiado básico', reading(30, { r: 'polish' }), [], prev)
  expect(thin.q).toBe(1)
  expect(amendOf('retry', prev)).toEqual({ o: 60, f: 1 })
  expect(amendOf('polish', prev)).toEqual({ q: 1, f: 2 })
  expect(amendOf('new', prev)).toBe(null)
  // nothing to come back to: a debugging request like any other
  expect(estimate('Sigue sin funcionar', reading(30, { r: 'retry', t: ['bug', 'debug'] }), [], null).tags.length).toBe(2)
})

test('without a reading, French and English patterns stand in for it', async () => {
  for (const t of ['not working, same error', 'I have an error in Xcode: Cannot find X in scope', 'Try again', 'still broken']) expect(isRetry(t)).toBe(true)
  for (const t of ['No thanks', 'Yes, commit and push', BIG]) expect(isRetry(t)).toBe(false)
  for (const t of ['too basic, go further', 'too generic, more polish']) expect(isThin(t)).toBe(true)
  for (const t of ['toujours pas, même erreur', "J'ai une erreur sur Xcode : Cannot find X in scope", 'Réessayez']) expect(isRetry(t)).toBe(true)
  for (const t of ['Non merci', 'Oui, valide et pousse', GROS]) expect(isRetry(t)).toBe(false)
  expect(isThin('trop basique, va plus loin')).toBe(true)
  for (const t of ['Oui, M3', 'Top, merci']) expect(estimate(t, null, [], { d: 70, fail: 90, q: 0.6, rich: 1 }).d).toBe(56)
  // ordinary requests that look like an approval or an open-ended task
  expect(estimate('Top bar is misaligned', null, [], { d: 70, fail: 90, q: 0.6, rich: 1 }).words).not.toEqual([])
  for (const t of ['Update requirements.txt', 'Fix the inventory page']) expect(estimate(t, null, [], null).q).toBe(0)
  expect(estimate('Yes, M3', null, [], { d: 70, fail: 90, q: 0.6, rich: 1 }).d).toBe(56)
  expect(estimate('Yes, M3', null, [], { d: 70, fail: 90, q: 0.6, rich: 1 }).words).toEqual([])
  expect(estimate('not working, same error', null, [], { d: 40, fail: 60, q: 0, rich: 0.4 }).d).toBeGreaterThan(59)
})

test('a go-ahead is rated from its context by the reading, and learned from its keywords', async () => {
  const go = estimate('Yes, M3', reading(65, { r: 'continue', t: ['refactor', 'storage'] }), [], { d: 20, fail: 40, q: 0, rich: 0.4 })
  expect(go.d).toBeGreaterThan(55)
  expect(go.tags).toEqual(['refactor', 'storage'])
})

test('retained difficulty and quality demand follow the outcome of the turn', async () => {
  expect(outcome(40, 50, 84, false)).toBe(45)
  expect(outcome(60, 60, 30, false)).toBe(30)
  expect(outcome(40, 40, 84, true)).toBe(60)
  expect(outcome(45, 45, 52, true)).toBe(57)
  expect(taste(false, 0, 10, 98, false)).toBe(0) // closed task: the habit of a strong model is ignored
  expect(taste(true, 0.6, 36, 98, false)).toBe(0.8)
  expect(taste(true, 0.6, 36, 60, false)).toBe(0.5)
  expect(taste(true, 0.6, 36, 60, true)).toBe(1)
})

test('a learned turn keeps the reading, the setting used and the outcome, never the text', async () => {
  const est = estimate('Add a CSV export on the invoices page', reading(45, { q: 0.1, v: 6, t: ['csv', 'export', 'invoices'] }), [], null)
  const s = sampleOf('t1', est, 84, 7, 123)
  expect(s).toEqual(expect.objectContaining({ id: 't1', t: ['csv', 'export', 'invoices'], a: 45, aq: 0.1, av: 6, p: 84, f: 0, s: 7, at: 123 }))
  expect(JSON.stringify(s)).not.toContain('Add a CSV export')
  expect(prevOf(est, 84).fail).toBeGreaterThan(est.d)
})

test('samples from 0.1 get their volume back and lose their false difficulty', async () => {
  const old = upgrade({ w: ['a', 'b'], h: 47, o: 85 })
  expect(old.o).toBe(47)
  expect(old.s).toBe(34)
})
