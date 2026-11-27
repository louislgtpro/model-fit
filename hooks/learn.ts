// Learning from past conversations. Claude Code transcripts (one JSONL file per session, across all projects)
// give, for each prompt the user typed, the model, the effort and the requests of the turn.
import type { Sample } from '../types'
import type { Prev } from './fit'
import { estimate, isRetry, isThin, levelOf, outcome, powerOf, taste, tierOf } from './fit'

export type Past = { id: string; session: string; at: number; text: string; model: string; effort: unknown; steps: number; aborted?: boolean }

/** The only useful lines: user prompts, responses, interruptions. Large tool results are never decoded. */
export const wanted = (line: string) =>
  line.includes('"turnOrigin":"') || line.includes('"type":"assistant"') || line.includes('[Request interrupted')

const textOf = (c: unknown): string =>
  typeof c === 'string'
    ? c
    : Array.isArray(c)
      ? c.map(b => (b && typeof b === 'object' && 'text' in b && typeof b.text === 'string' ? b.text : '')).join('\n')
      : ''

/** Reads a transcript line by line and adds the user's prompts (turnOrigin "human") to `turns`, each with its requests. */
export function reader(turns: Past[], session: string) {
  let cur: Past | null = null
  const seen = new Set<string>() // a response is written over several lines, one per block: messages are counted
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
      if (typeof j.turnOrigin !== 'string') return // tool result: the turn goes on
      cur = null
      seen.clear()
      // other origins (task notification, another session…) open a turn that is not a user prompt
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
        cur.model = model // the setting of the first real request, the one the mod judges live
        cur.effort = j.effort
      }
    }
  }
}

/**
 * Replays past prompts in order, as if the mod had been there: estimate with the history of the time, retained
 * difficulty from the outcome (retried or not, within the same session), quality demand from the setting that
 * was chosen and from any complaint, volume from the requests.
 */
export function train(turns: readonly Past[]): Sample[] {
  // a resumed or forked session copies the prompts of the original: the most complete copy is kept
  const byId = new Map<string, Past>()
  for (const t of turns) if ((byId.get(t.id)?.steps ?? -1) < t.steps) byId.set(t.id, t)

  const out: Sample[] = []
  const last = new Map<string, Prev & { i: number }>() // per session: a retry targets the turn just before it, in the same place
  for (const t of [...byId.values()].sort((a, b) => a.at - b.at)) {
    const prev = last.get(t.session) ?? null
    last.delete(t.session)
    const tier = tierOf(t.model)
    if (!tier || t.aborted || !t.steps || Number.isNaN(t.at)) continue

    const target = prev ? out[prev.i] : undefined
    if (prev && target && isRetry(t.text)) out[prev.i] = { ...target, o: prev.fail }
    else if (prev && target && isThin(t.text)) out[prev.i] = { ...target, q: prev.rich }
    const est = estimate(t.text, out, prev)
    const power = powerOf(tier, levelOf(t.effort))
    const learned = est.words.length >= 2
    const q = (thin: boolean) => taste(est.rules, est.q, est.d, power, thin)
    if (learned) out.push({ id: t.id, w: est.words, h: est.h, o: outcome(est.h, est.d, power, false), s: t.steps, q: q(false) })
    last.set(t.session, { d: est.d, fail: outcome(est.h, est.d, power, true), q: est.q, rich: q(true), i: learned ? out.length - 1 : (prev?.i ?? -1) })
  }
  return out
}
