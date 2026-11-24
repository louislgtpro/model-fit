import { expect, test } from 'claude-code/testing'

import { best, estimate, isRetry, judge, outcome, upgrade } from './fit'

const BIG = `Crée un mode qui analyse avant chaque demande si le modèle et l'effort sont cohérents.
- calcule une difficulté à partir de l'historique de mes autres projets
- compare avec le modèle le moins cher qui suffit
- affiche aussi un avertissement quand mes limites partent trop vite
Je veux la plus grande fiabilité possible, dans tous les fichiers du plugin (register.tsx, fit.ts).`

test('une micro-édition est très simple, un chantier est complexe', async () => {
  expect(estimate('renomme foo en bar dans utils.ts', [], null).d).toBeLessThan(15)
  expect(estimate('Pourquoi ce test échoue ?', [], null).d).toBeGreaterThan(25)
  expect(estimate('Pourquoi ce test échoue ?', [], null).d).toBeLessThan(45)
  const d = estimate(BIG, [], null).d
  expect(d).toBeGreaterThan(50)
  expect(d).toBeLessThan(80)
  // « développeur » décrit un rôle, pas un travail à construire
  expect(estimate('Tu es un développeur expert. Explique ce que fait fit.ts', [], null).d).toBeLessThan(20)
  expect(estimate('Ajoute un export CSV sur la page des factures, avec un test.', [], null).d).toBeGreaterThan(30)
  expect(estimate('Fais un audit de sécurité complet: injection SQL, auth, race conditions.', [], null).d).toBeGreaterThan(45)
})

test('le réglage recommandé monte avec la difficulté', async () => {
  expect(best(10).tier).toBe('haiku')
  expect(best(40).tier).toBe('sonnet')
  expect(best(70).tier).toBe('opus')
  expect(best(85).tier).toBe('fable')
})

test('verdicts: trop cher, insuffisant, cohérent', async () => {
  const over = judge('opus', 'xhigh', 10)
  expect(over.kind).toBe('over')
  expect(over.saving).toBeGreaterThan(90)
  expect(judge('haiku', 'low', 70).kind).toBe('under')
  expect(judge('sonnet', 'medium', 45).kind).toBe('ok')
  // une demande triviale sur un petit réglage ne mérite pas d'alerte…
  expect(judge('sonnet', 'low', 10).kind).toBe('ok')
  // …mais une tâche facile et longue, si: le volume chiffre l'économie, sans changer le réglage suffisant
  expect(judge('sonnet', 'medium', 20).kind).toBe('ok')
  const long = judge('sonnet', 'medium', 20, 3)
  expect(long.kind).toBe('over')
  expect(long.best).toEqual(judge('sonnet', 'medium', 20).best)
})

const sample = (w: string[], h: number, o: number, s: number) => ({ w, h, o, s })

test("l'historique rapproche l'estimation de la difficulté retenue", async () => {
  const text = 'Corrige le calcul du total dans la facture mensuelle'
  const before = estimate(text, [], null)
  const past = Array.from({ length: 5 }, () => sample(before.words, before.h, 90, 5))
  expect(estimate(text, past, null).d).toBeGreaterThan(before.d + 20)
})

test('le volume ne change pas la difficulté, seulement le volume attendu', async () => {
  const text = 'Mets à jour toutes les traductions du site dans les fichiers de langue'
  const { words, h } = estimate(text, [], null)
  const other = Array.from({ length: 10 }, () => sample(['autre', 'chose'], 30, 30, 5))
  const short = estimate(text, [...other, ...Array.from({ length: 5 }, () => sample(words, h, h, 5))], null)
  const long = estimate(text, [...other, ...Array.from({ length: 5 }, () => sample(words, h, h, 80))], null)
  expect(long.d).toBe(short.d)
  expect(long.vol).toBeGreaterThan(short.vol + 0.8)
})

test('« ok », « Oui, M3 »: la suite du tour précédent, sans être apprise', async () => {
  expect(estimate('ok', [], { d: 50, fail: 70 }).d).toBe(40)
  expect(estimate('Oui, M3', [], { d: 70, fail: 90 }).d).toBe(56)
  expect(estimate('Oui, M3', [], { d: 70, fail: 90 }).words).toEqual([])
  expect(estimate('vas-y', [], null).d).toBeLessThan(30)
})

test('une reprise: repérée, estimée au moins au niveau de l’échec, jamais apprise', async () => {
  for (const t of ['toujours pas, même erreur', "Non, je voulais dire l'autre fichier", "J'ai une erreur sur Xcode : Cannot find X in scope", 'Réessayez', 'still broken'])
    expect(isRetry(t)).toBe(true)
  for (const t of ['Non merci', 'Oui, valide et pousse', 'Le login ne marche pas sur Safari', BIG]) expect(isRetry(t)).toBe(false)

  const r = estimate('toujours pas, même erreur', [], { d: 40, fail: 60 })
  expect(r.d).toBeGreaterThan(59)
  expect(r.words).toEqual([])
  // sans tour précédent, ce n'est qu'une demande de débogage
  expect(estimate('toujours pas, même erreur', [], null).words.length).toBeGreaterThan(0)
})

test("la difficulté retenue suit l'issue du tour, pas son nombre de requêtes", async () => {
  // réussi sur un réglage large: retour à mi-chemin des règles
  expect(outcome(40, 50, 84, false)).toBe(45)
  // réussi sur un petit réglage: la tâche n'était pas plus dure que lui
  expect(outcome(60, 60, 30, false)).toBe(30)
  // repris: au-dessus de la puissance utilisée, de 20 points au plus
  expect(outcome(40, 40, 84, true)).toBe(60)
  expect(outcome(45, 45, 52, true)).toBe(57)
  // repris alors que le mod l'avait dit insuffisant: rien de nouveau, petite hausse
  expect(outcome(45, 45, 22, true)).toBe(50)
})

test("les échantillons de la 0.1 retrouvent leur volume et perdent leur fausse difficulté", async () => {
  const old = upgrade({ w: ['a', 'b'], h: 47, o: 85 })
  expect(old.o).toBe(47)
  expect(old.s).toBe(34)
  expect(upgrade({ w: ['a'], h: 30, o: 40, s: 3 }).o).toBe(40)
})
