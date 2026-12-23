// Learning from past conversations. Claude Code transcripts (one JSONL file per session, across all projects)
// give, for each prompt the user typed, the model, the effort and the requests of the turn, plus what came just
// before it (the previous prompt, the end of Claude's reply) so that the small model reads it in context.
import type { Reading, Sample } from '../types'
import type { Ask } from './ai'
import type { Calib, Prev } from './fit'
import { NEUTRAL, amendOf, calibrate, estimate, isLearned, lagOf, levelOf, powerOf, prevOf, sampleOf, tierOf } from './fit'

export type Past = {
  id: string
  session: string
  at: number
  text: string
  /** The prompt before it in the same session, and the end of Claude's reply to it. */
  previous?: string
  reply?: string
  model: string
  effort: unknown
  steps: number
  aborted?: boolean
}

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
  let previous: string | undefined // the last prompt the user typed in this session
  let said: string | undefined // the end of Claude's last reply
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
      cur = { id: String(j.turnPromptId ?? j.promptId ?? j.uuid), session, at: Date.parse(j.timestamp), text, previous, reply: said, model: '', effort: undefined, steps: 0 }
      previous = text
      turns.push(cur)
    } else if (j.type === 'assistant') {
      const text = textOf(j.message?.content).trim()
      if (text) said = text.slice(-1500)
      if (!cur) return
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

/** A resumed or forked session copies the prompts of the original: the most complete copy is kept. In time order. */
export function unique(turns: readonly Past[]): Past[] {
  const byId = new Map<string, Past>()
  for (const t of turns) if ((byId.get(t.id)?.steps ?? -1) < t.steps) byId.set(t.id, t)
  return [...byId.values()].sort((a, b) => a.at - b.at)
}

/** A past turn worth replaying: a real model answered it and it was not interrupted. */
export const replayable = (t: Past) => tierOf(t.model) != null && !t.aborted && t.steps > 0 && !Number.isNaN(t.at)

export const askOf = (t: Past): Ask => ({ text: t.text, previous: t.previous, reply: t.reply })

/**
 * Replays past prompts in order, as if the mod had been there: estimate with the history and calibration of the
 * time (refitted every 25 learned turns), outcome from the next prompt in the same session (retried, judged too
 * thin, or neither), quality demand from the setting chosen, volume from the requests. `labels` holds the small
 * model's readings by turn; a turn without one is estimated by the rules.
 */
export function train(turns: readonly Past[], labels: Readonly<Record<string, Reading>> = {}): Sample[] {
  const out: Sample[] = []
  const last = new Map<string, Prev & { i: number }>() // per session: a retry targets the turn just before it, in the same place
  let calib: Calib = NEUTRAL
  let fitted = 0
  for (const t of unique(turns)) {
    const prev = last.get(t.session) ?? null
    last.delete(t.session)
    const tier = tierOf(t.model)
    if (!tier || !replayable(t)) continue

    if (out.length - fitted >= 25) {
      calib = calibrate(out)
      fitted = out.length
    }
    const est = estimate(t.text, labels[t.id] ?? null, out, prev, calib)
    const target = prev ? out[prev.i] : undefined
    const fix = prev ? amendOf(est.rel, prev) : null
    if (prev && target && fix) out[prev.i] = { ...target, ...fix }
    const power = powerOf(tier, levelOf(t.effort), lagOf(t.model))
    const learned = isLearned(est)
    if (learned) out.push(sampleOf(t.id, est, power, t.steps))
    last.set(t.session, { ...prevOf(est, power), i: learned ? out.length - 1 : (prev?.i ?? -1) })
  }
  return out
}
