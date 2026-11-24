// Apprentissage sur tes anciennes discussions. Les transcripts de Claude Code (un fichier JSONL par session, tous
// projets confondus) donnent, pour chacune de tes demandes tapées, le modèle, l'effort et les requêtes du tour.
import type { Sample } from '../types'
import type { Prev } from './fit'
import { estimate, isRetry, levelOf, outcome, powerOf, tierOf } from './fit'

export type Past = { id: string; session: string; at: number; text: string; model: string; effort: unknown; steps: number; aborted?: boolean }

/** Les seules lignes utiles: tes demandes, les réponses, les interruptions. Les gros résultats d'outils ne sont pas décodés. */
export const wanted = (line: string) =>
  line.includes('"turnOrigin":"') || line.includes('"type":"assistant"') || line.includes('[Request interrupted')

const textOf = (c: unknown): string =>
  typeof c === 'string'
    ? c
    : Array.isArray(c)
      ? c.map(b => (b && typeof b === 'object' && 'text' in b && typeof b.text === 'string' ? b.text : '')).join('\n')
      : ''

/** Lit un transcript ligne à ligne et ajoute à `turns` tes demandes (turnOrigin « human »), chacune avec ses requêtes. */
export function reader(turns: Past[], session: string) {
  let cur: Past | null = null
  const seen = new Set<string>() // une réponse s'écrit sur plusieurs lignes, une par bloc: on compte les messages
  return (line: string) => {
    let j: Record<string, any>
    try {
      j = JSON.parse(line)
    } catch {
      return
    }
    if (!j || j.isSidechain) return
    if (j.type === 'user') {
      const text = textOf(j.message?.content).trim()
      if (text.startsWith('[Request interrupted')) {
        if (cur) cur.aborted = true
        return
      }
      if (typeof j.turnOrigin !== 'string') return // résultat d'outil: le tour continue
      cur = null
      seen.clear()
      // les autres origines (notification de tâche, autre session…) ouvrent un tour qui n'est pas une demande à toi
      if (j.turnOrigin !== 'human' || j.isMeta || !text || text.startsWith('<')) return
      cur = { id: String(j.turnPromptId ?? j.promptId ?? j.uuid), session, at: Date.parse(j.timestamp), text, model: '', effort: undefined, steps: 0 }
      turns.push(cur)
    } else if (j.type === 'assistant' && cur) {
      const id = j.message?.id ?? j.requestId
      if (typeof id !== 'string' || seen.has(id)) return
      seen.add(id)
      cur.steps++
      const model = String(j.message?.model ?? '')
      if (!tierOf(cur.model) && tierOf(model)) {
        cur.model = model // le réglage de la 1re vraie requête, celui que le mod juge en direct
        cur.effort = j.effort
      }
    }
  }
}

/**
 * Rejoue tes demandes passées dans l'ordre, comme si le mod avait été là: estimation avec l'historique de l'époque,
 * difficulté retenue d'après l'issue (reprise ou non, au sein de la même session), volume d'après les requêtes.
 */
export function train(turns: readonly Past[]): Sample[] {
  // une session reprise ou dupliquée recopie les demandes de l'originale: on garde l'exemplaire le plus complet
  const byId = new Map<string, Past>()
  for (const t of turns) if ((byId.get(t.id)?.steps ?? -1) < t.steps) byId.set(t.id, t)

  const out: Sample[] = []
  const last = new Map<string, Prev & { i: number }>() // par session: une reprise vise le tour juste avant, au même endroit
  for (const t of [...byId.values()].sort((a, b) => a.at - b.at)) {
    const prev = last.get(t.session) ?? null
    last.delete(t.session)
    const tier = tierOf(t.model)
    if (!tier || t.aborted || !t.steps || Number.isNaN(t.at)) continue

    const target = prev ? out[prev.i] : undefined
    if (prev && target && isRetry(t.text)) out[prev.i] = { ...target, o: prev.fail }
    const est = estimate(t.text, out, prev)
    const power = powerOf(tier, levelOf(t.effort))
    const learned = est.words.length >= 2
    if (learned) out.push({ id: t.id, w: est.words, h: est.h, o: outcome(est.h, est.d, power, false), s: t.steps })
    last.set(t.session, { d: est.d, fail: outcome(est.h, est.d, power, true), i: learned ? out.length - 1 : (prev?.i ?? -1) })
  }
  return out
}
