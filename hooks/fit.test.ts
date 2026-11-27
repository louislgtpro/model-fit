import { expect, test } from 'claude-code/testing'

import { best, estimate, isRetry, isThin, judge, outcome, taste, upgrade } from './fit'

// Most prompts below are in French on purpose: requests are read in French and in English.
const BIG = `Crée un mode qui analyse avant chaque demande si le modèle et l'effort sont cohérents.
- calcule une difficulté à partir de l'historique de mes autres projets
- compare avec le modèle le moins cher qui suffit
- affiche aussi un avertissement quand mes limites partent trop vite
Je veux la plus grande fiabilité possible, dans tous les fichiers du plugin (register.tsx, fit.ts).`

test('a micro-edit is very simple, a large build is complex', async () => {
  expect(estimate('renomme foo en bar dans utils.ts', [], null).d).toBeLessThan(15)
  expect(estimate('Pourquoi ce test échoue ?', [], null).d).toBeGreaterThan(25)
  expect(estimate('Pourquoi ce test échoue ?', [], null).d).toBeLessThan(45)
  const d = estimate(BIG, [], null).d
  expect(d).toBeGreaterThan(50)
  expect(d).toBeLessThan(80)
  // "développeur" names a role, not something to build
  expect(estimate('Tu es un développeur expert. Explique ce que fait fit.ts', [], null).d).toBeLessThan(20)
  expect(estimate('Ajoute un export CSV sur la page des factures, avec un test.', [], null).d).toBeGreaterThan(30)
  expect(estimate('Fais un audit de sécurité complet: injection SQL, auth, race conditions.', [], null).d).toBeGreaterThan(45)
})

test('the recommended setting rises with difficulty', async () => {
  expect(best(10).tier).toBe('haiku')
  expect(best(40).tier).toBe('sonnet')
  expect(best(70).tier).toBe('opus')
  expect(best(85).tier).toBe('fable')
})

test('verdicts: too high, too low, consistent', async () => {
  const over = judge('opus', 'xhigh', 10)
  expect(over.kind).toBe('over')
  expect(over.saving).toBeGreaterThan(90)
  expect(judge('haiku', 'low', 70).kind).toBe('under')
  expect(judge('sonnet', 'medium', 45).kind).toBe('ok')
  // a trivial request on a small setting deserves no alert…
  expect(judge('sonnet', 'low', 10).kind).toBe('ok')
  // …but an easy and long task does: volume sizes the savings without changing the sufficient setting
  expect(judge('sonnet', 'medium', 20).kind).toBe('ok')
  const long = judge('sonnet', 'medium', 20, 3)
  expect(long.kind).toBe('over')
  expect(long.best).toEqual(judge('sonnet', 'medium', 20).best)
})

const sample = (w: string[], h: number, o: number, s: number) => ({ w, h, o, s })

test('history pulls the estimate toward the retained difficulty', async () => {
  const text = 'Corrige le calcul du total dans la facture mensuelle'
  const before = estimate(text, [], null)
  const past = Array.from({ length: 5 }, () => sample(before.words, before.h, 90, 5))
  expect(estimate(text, past, null).d).toBeGreaterThan(before.d + 20)
})

test('volume does not change difficulty, only the expected volume', async () => {
  const text = 'Mets à jour toutes les traductions du site dans les fichiers de langue'
  const { words, h } = estimate(text, [], null)
  const other = Array.from({ length: 10 }, () => sample(['autre', 'chose'], 30, 30, 5))
  const short = estimate(text, [...other, ...Array.from({ length: 5 }, () => sample(words, h, h, 5))], null)
  const long = estimate(text, [...other, ...Array.from({ length: 5 }, () => sample(words, h, h, 80))], null)
  expect(long.d).toBe(short.d)
  expect(long.vol).toBeGreaterThan(short.vol + 0.8)
})

test('"ok", "Oui, M3": a follow-up to the previous turn, never learned', async () => {
  expect(estimate('ok', [], { d: 50, fail: 70, q: 0, rich: 0.4 }).d).toBe(40)
  expect(estimate('Oui, M3', [], { d: 70, fail: 90, q: 0.6, rich: 1 }).d).toBe(56)
  expect(estimate('Oui, M3', [], { d: 70, fail: 90, q: 0.6, rich: 1 }).words).toEqual([])
  expect(estimate('Oui, M3', [], { d: 70, fail: 90, q: 0.6, rich: 1 }).q).toBe(0.6) // the quality demand of the work in progress carries over
  expect(estimate('vas-y', [], null).d).toBeLessThan(30)
  // "Fais le design…" starts like "fais-le" but describes a task: it is learned
  expect(estimate('Fais le design de la page', [], null).words.length).toBeGreaterThan(0)
  expect(estimate('fais-le', [], { d: 50, fail: 70, q: 0, rich: 0.4 }).d).toBe(40)
})

test('a retry: detected, estimated at least at the failure level, never learned', async () => {
  for (const t of ['toujours pas, même erreur', "Non, je voulais dire l'autre fichier", "J'ai une erreur sur Xcode : Cannot find X in scope", 'Réessayez', 'still broken'])
    expect(isRetry(t)).toBe(true)
  for (const t of ['Non merci', 'Oui, valide et pousse', 'Le login ne marche pas sur Safari', BIG]) expect(isRetry(t)).toBe(false)

  const r = estimate('toujours pas, même erreur', [], { d: 40, fail: 60, q: 0, rich: 0.4 })
  expect(r.d).toBeGreaterThan(59)
  expect(r.words).toEqual([])
  // without a previous turn, it is just a debugging request
  expect(estimate('toujours pas, même erreur', [], null).words.length).toBeGreaterThan(0)
})

test('retained difficulty follows the outcome of the turn, not its request count', async () => {
  // succeeded on a generous setting: halfway back to the rules
  expect(outcome(40, 50, 84, false)).toBe(45)
  // succeeded on a small setting: the task was no harder than it
  expect(outcome(60, 60, 30, false)).toBe(30)
  // retried: above the power used, by at most 20 points
  expect(outcome(40, 40, 84, true)).toBe(60)
  expect(outcome(45, 45, 52, true)).toBe(57)
  // retried although the mod had said "too low": nothing new, small rise
  expect(outcome(45, 45, 22, true)).toBe(50)
})

test('samples from 0.1 get their volume back and lose their false difficulty', async () => {
  const old = upgrade({ w: ['a', 'b'], h: 47, o: 85 })
  expect(old.o).toBe(47)
  expect(old.s).toBe(34)
  expect(upgrade({ w: ['a'], h: 30, o: 40, s: 3 }).o).toBe(40)
})

const DESIGN = "Fais le design de la page d'accueil du site, soigné et premium"

test('quality demand raises the targeted setting for an open-ended task, not for a closed one', async () => {
  const design = estimate(DESIGN, [], null)
  expect(design.q).toBeGreaterThan(0.9)
  expect(['haiku', 'sonnet']).toContain(best(design.d).tier) // a small model can do it…
  expect(best(design.d, design.q).tier).toBe('fable') // …with a less polished result
  expect(best(design.d, 0.6).tier).toBe('opus')
  expect(best(design.d, design.q).effort).not.toBe('low')
  // an open-ended subject does not make a closed task open-ended
  expect(estimate('renomme logo.png en brand.png', [], null).q).toBeLessThan(0.2)
  expect(estimate('Corrige le calcul du total dans la facture mensuelle', [], null).q).toBe(0)
  // a bug on a visual subject has one right answer: quality demand is halved
  expect(estimate("Il y a un bug: la couleur du thème ne s'affiche pas", [], null).q).toBeLessThan(0.4)
})

test('verdict "less polished result": the setting can do it, below the expected level', async () => {
  const { d, q, vol } = estimate(DESIGN, [], null)
  expect(judge('sonnet', 'medium', d, vol, q).kind).toBe('thin')
  expect(judge('haiku', 'low', 70, 1, 1).kind).toBe('under') // a likely failure comes first
  expect(judge('fable', 'medium', d, vol, q).kind).toBe('ok')
  expect(judge('fable', 'medium', d, vol, 0).kind).toBe('over') // the same request without quality demand
})

test('retained quality demand follows complaints and the chosen model, on open-ended tasks only', async () => {
  // closed task on Fable xhigh: the habit is ignored
  expect(taste(0, 0, 10, 98, false)).toBe(0)
  // open-ended task on a strong setting: demand rises halfway
  expect(taste(0.6, 0.6, 36, 98, false)).toBe(0.8)
  // open-ended task on a modest setting, no complaint: demand drops halfway
  expect(taste(0.6, 0.6, 36, 60, false)).toBe(0.5)
  // complaint: above what the setting offered
  expect(taste(0.6, 0.6, 36, 60, true)).toBe(1)
  expect(taste(0, 0, 36, 60, true)).toBe(0.8)

  for (const t of ['trop basique, va plus loin', "C'est pas assez détaillé", 'Il manque de profondeur', "C'est vraiment pas beau", 'too generic, more polish']) expect(isThin(t)).toBe(true)
  for (const t of ['Oui, valide et pousse', 'toujours pas, même erreur', DESIGN]) expect(isThin(t)).toBe(false)

  const again = estimate('trop basique, va plus loin', [], { d: 40, fail: 60, q: 0.6, rich: 1 })
  expect(again.q).toBe(1)
  expect(again.d).toBeGreaterThan(39)
  expect(again.words).toEqual([])
})

test('similar requests pass on their quality demand', async () => {
  const { words, h } = estimate(DESIGN, [], null)
  const low = Array.from({ length: 5 }, () => ({ w: words, h, o: h, s: 5, q: 0.2 }))
  expect(estimate(DESIGN, low, null).q).toBeLessThan(0.5)
  // samples from before 0.3, with no quality demand, pull in neither direction
  const old = Array.from({ length: 5 }, () => ({ w: words, h, o: h, s: 5 }))
  expect(estimate(DESIGN, old, null).q).toBe(estimate(DESIGN, [], null).q)
})

test('English prompts are read like French ones', async () => {
  expect(estimate('rename foo to bar in utils.ts', [], null).d).toBeLessThan(15)
  expect(estimate('Run a thorough security audit: SQL injection, auth, race conditions.', [], null).d).toBeGreaterThan(45)
  const design = estimate('Design the homepage of the site, polished and premium', [], null)
  expect(design.q).toBeGreaterThan(0.9)
  expect(best(design.d, design.q).tier).toBe('fable')
  expect(estimate('Fix the bug in the monthly invoice total', [], null).q).toBe(0)
  expect(isRetry('still broken, same error')).toBe(true)
  expect(isThin('too basic, go further')).toBe(true)
  expect(estimate('Yes, M3', [], { d: 70, fail: 90, q: 0.6, rich: 1 }).d).toBe(56)
})
