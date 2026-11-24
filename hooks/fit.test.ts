import { expect, test } from 'claude-code/testing'

import { best, estimate, judge, observed } from './fit'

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
  // une demande triviale sur un petit réglage ne mérite pas d'alerte
  expect(judge('sonnet', 'low', 10).kind).toBe('ok')
})

test('l\'historique rapproche l\'estimation de ce qui s\'est vraiment passé', async () => {
  const text = 'Corrige le calcul du total dans la facture mensuelle'
  const before = estimate(text, [], null)
  const past = Array.from({ length: 5 }, () => ({ w: before.words, h: before.h, o: 90 }))
  const after = estimate(text, past, null)
  expect(after.d).toBeGreaterThan(before.d + 20)
})

test('« ok » reprend 80 % de la difficulté du tour précédent', async () => {
  expect(estimate('ok', [], 50).d).toBe(40)
  expect(estimate('vas-y', [], null).d).toBe(25)
})

test('la difficulté observée sature', async () => {
  expect(observed(1)).toBeLessThan(6)
  expect(observed(50)).toBeGreaterThan(90)
})
