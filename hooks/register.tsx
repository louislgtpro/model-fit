import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Effort, Fit, Reading, Sample, Tier } from '../types'
import { READER, SYSTEM, batch, parseBatch, parseReading, single } from './ai'
import type { Calib, Estimate, Prev } from './fit'
import { amendOf, calibrate, cap1, decide, estimate, isLearned, labelOf, lagOf, LATEST, levelOf, nameOf, powerOf, prevOf, sampleOf, tierOf, upgrade } from './fit'
import type { Past } from './learn'
import { askOf, reader, replayable, train, unique, wanted } from './learn'

const last = atom({ plugin: 'model-fit', key: 'last' } as const, null)

// The mod's store is global: 'past' comes from transcripts before 'since' (the import), 'history' from turns after.
const HISTORY = 2000 // requests kept in each of the two lists
const CHUNK = 4 << 20 // the most one file read returns
const RULES = 6 // bump when the rules change: the import is redone with them
const BATCH = 8 // past requests per reading during the import
const LABELS = 1500 // most past requests read at one import, newest first
const READ_MS = 8000 // longest wait for the reading of a request before the local rules take over
const GREEN = '#4ade80'
const AMBER = '#fbbf24'
const RED = '#f87171'
// Who typed the prompt: the person at the terminal, in the app (an SDK host, or a socket the engine cannot stamp),
// or on the phone. Notifications, other sessions, schedules and plugins are never held.
const PEOPLE = new Set(['composer', 'bridge', 'sdk', 'unclassified'])

/** The previous turn, and the sample to correct if the next prompt comes back to it. */
type Last = Prev & { id: string }
type Turn = { text: string; steps: number; power?: number; parent?: string; est?: Estimate }
type Setting = { tier: Tier; effort: Effort }

const verdictText = (f: Fit) =>
  f.kind === 'ok'
    ? '✓ consistent'
    : f.kind === 'over'
      ? `▼ too high → ${f.best} (≈ −${f.saving} % of limits)`
      : f.kind === 'thin'
        ? `▲ less polished result → ${f.best}`
        : `▲ too low → ${f.best}`

const keenOf = (q: number) => (q < 0.2 ? '' : q < 0.5 ? 'moderate quality demand' : q < 0.8 ? 'high quality demand' : 'very high quality demand')
const settingOf = (f: Fit) => `${f.model} · ${f.effort ?? 'auto'}`

/** The reason shown when a request is held, with the commands that apply the advice. */
function holdText(f: Fit, best: Setting, tier: Tier, effort: Effort | null, older = false) {
  const level = `difficulty ${f.d}/100, ${labelOf(f.d)}`
  const why =
    f.kind === 'over'
      ? `${settingOf(f)} is more than this request needs (${level}): ${f.best} would do it for about ${f.saving} % less of your limits.`
      : f.kind === 'under'
        ? `${settingOf(f)} is likely to fail on this request (${level}; about ${f.chance} % chance of meeting it). Recommended: ${f.best}.`
        : `${settingOf(f)} would complete this request with a less polished result (${level}, ${keenOf(f.q)}). Recommended: ${f.best}.`
  const switches = [best.tier !== tier || older ? `/model ${best.tier}` : '', best.effort !== effort ? `/effort ${best.effort}` : ''].filter(Boolean)
  return `model-fit held this request before it reached Claude. ${why} Switch with ${switches.join(' and ')}, then send it with /fit send. /fit send alone sends it unchanged.`
}

async function loadHistory($: EngineInterface) {
  return (((await $.store.get('history')) ?? []) as Parameters<typeof upgrade>[0][]).map(upgrade)
}

async function loadAll($: EngineInterface) {
  return [...(((await $.store.get('past')) ?? []) as Sample[]), ...(await loadHistory($))]
}

// The calibration is refitted only when the history has grown.
let memo: { n: number; calib: Calib } | null = null
function calibrationOf(history: readonly Sample[]) {
  if (memo?.n !== history.length) memo = { n: history.length, calib: calibrate(history) }
  return memo.calib
}

// A transcript can weigh hundreds of MB: it is read in slices and only the useful lines are kept.
async function eachLine($: EngineInterface, path: string, size: number, on: (line: string) => void) {
  const enc = new TextEncoder()
  let pos = 0
  let skipping = false // inside a line longer than 4 MiB (never a prompt or a response)
  while (pos < size) {
    if (skipping) {
      const { base64 } = await $.fs.read(path, { as: 'bytes', offset: pos, length: CHUNK })
      const i = atob(base64).indexOf('\n')
      pos += i < 0 ? CHUNK : i + 1
      skipping = i < 0
      continue
    }
    const text = await $.fs.read(path, { offset: pos, length: CHUNK })
    const isLast = pos + CHUNK >= size
    const end = isLast ? text.length : text.lastIndexOf('\n')
    if (end < 0) {
      pos += CHUNK
      skipping = true
      continue
    }
    for (const line of text.slice(0, end).split('\n')) if (wanted(line)) on(line)
    if (isLast) break
    pos += enc.encode(text.slice(0, end + 1)).length // in bytes; the next slice starts at the beginning of a line
  }
}

/** Past requests the small model has not read yet, read in batches. Progress is saved as it goes. */
async function labelPast($: EngineInterface, turns: readonly Past[]) {
  const labels = ((await $.store.get('labels')) ?? {}) as Record<string, Reading>
  const todo = turns.filter(t => replayable(t) && !labels[t.id]).slice(-LABELS)
  for (let i = 0; i < todo.length; i += BATCH) {
    const group = todo.slice(i, i + BATCH)
    $.ui.status(`model-fit: reading past requests ${i}/${todo.length}`)
    const r = await $.model.complete({
      model: READER,
      system: [{ text: SYSTEM, cache: true }],
      prompt: batch(group.map(askOf)),
      maxTokens: 200 + 220 * group.length,
      effort: 'low',
      timeoutMs: 90_000,
    })
    if (!r.isAnswered) break // offline, refused or cut short: the rest is read at the next import
    parseBatch(r.text, group.length).forEach((x, k) => {
      const id = group[k]?.id
      if (!x || !id) return
      const { task: _, ...kept } = x // the summary of a request is never stored
      labels[id] = kept
    })
    if ((i / BATCH) % 5 === 4) await $.store.set('labels', labels)
  }
  $.ui.status(undefined)
  const ids = new Set(turns.map(t => t.id))
  const found = Object.fromEntries(Object.entries(labels).filter(([id]) => ids.has(id)))
  await $.store.set('labels', found)
  return found
}

let importing = false

/** Learns from every session before now, across all projects. Runs in the background. */
async function learnPast($: EngineInterface) {
  if (importing) return
  importing = true
  try {
    const { transcriptPath } = await $.session.info()
    const root = transcriptPath.replace(/[\\/][^\\/]+[\\/][^\\/]+$/, '') // …/projects/<project>/<session>.jsonl
    if (!root || root === transcriptPath) return

    const cut = await $.clock.now()
    const turns: Past[] = []
    let sessions = 0
    for (const dir of await $.fs.list(root)) {
      if (dir.kind !== 'dir') continue
      for (const f of await $.fs.list(`${root}/${dir.name}`)) {
        if (f.kind !== 'file' || !f.name.endsWith('.jsonl')) continue
        sessions++
        await eachLine($, `${root}/${dir.name}/${f.name}`, f.size, reader(turns, f.name))
      }
    }
    const all = unique(turns).filter(t => t.at < cut)
    const labels = await labelPast($, all)
    const fresh = train(all, labels)
    // samples whose transcript Claude Code has deleted since the last import are kept as they were
    const ids = new Set(fresh.map(x => x.id))
    const kept = (((await $.store.get('past')) ?? []) as Sample[]).filter(x => x.id && !ids.has(x.id))
    await $.store.set('past', [...kept, ...fresh].slice(-HISTORY))
    await $.store.set('since', cut)
    // turns learned live before the cut are in the transcripts: they have just been replayed, with their reading
    await $.store.set('history', (await loadHistory($)).filter(x => x.at != null && x.at >= cut))
    await $.store.set('rules', RULES)
    memo = null
    const read = all.filter(t => labels[t.id]).length
    $.ui.toast(`model-fit learned from ${fresh.length} past requests across ${sessions} sessions (${read} read by ${cap1(READER)}).`)
  } catch (err) {
    $.ui.log(`model-fit: import: ${String(err)}`, { to: 'debug' })
  } finally {
    importing = false
  }
}

/** The small model's reading of a request, with the previous prompt and the end of Claude's last reply. */
async function readRequest($: EngineInterface, text: string, attachments: number): Promise<Reading | null> {
  try {
    const rows = await $.session.messages({ last: 12 })
    const seen = 'deny' in rows ? [] : [...rows].reverse()
    const reply = seen.find(m => m.role === 'assistant' && m.text.trim())?.text
    const previous = seen.find(m => m.role === 'user' && m.text.trim() && !m.toolResults?.length)?.text
    const r = await $.model.complete({
      model: READER,
      system: [{ text: SYSTEM, cache: true }],
      prompt: single({ text, previous, reply, attachments }),
      maxTokens: 400,
      effort: 'low',
      timeoutMs: READ_MS,
    })
    if (!r.isAnswered) $.ui.log(`model-fit: no reading (${r.reason}), local rules used`, { to: 'debug' })
    return r.isAnswered ? parseReading(r.text) : null
  } catch (err) {
    $.ui.log(`model-fit: reading: ${String(err)}`, { to: 'debug' })
    return null
  }
}

/** The verdict for one setting, with the cost of the conversation's current context. */
async function verdict($: EngineInterface, est: Estimate, model: string, effort: Effort | null) {
  const tier = tierOf(model)
  if (!tier) return null
  const { context } = await $.session.usage()
  // the advisor model the person set, if any: it lifts a weaker setting, so it counts in the verdict
  const set = await $.settings.read({ key: 'advisorModel' }).catch(() => undefined)
  const advisor = typeof set === 'string' ? tierOf(set) : null
  const lag = lagOf(model)
  const v = decide(tier, effort, est, context.tokens ?? 0, advisor, lag)
  // an older generation of the recommended model is itself part of the advice: name the version to move to
  const older = lag > 0 && v.best.tier === tier
  const fit: Fit = {
    model: nameOf(model),
    effort,
    d: est.d,
    steps: est.steps,
    q: est.q,
    kind: v.kind,
    best: `${cap1(v.best.tier)}${older ? ` ${LATEST[tier]}` : ''} · ${v.best.effort}`,
    saving: v.saving,
    chance: v.chance,
    ...(v.advised ? { advisor: cap1(v.advised) } : {}),
    ...(est.reading?.task ? { task: est.reading.task } : {}),
    reasons: est.reasons,
  }
  return { fit, best: v.best, tier, older }
}

/** Reads the request and estimates it, before it is sent. */
async function analyse($: EngineInterface, text: string, attachments: number, prev: Last | null) {
  $.ui.status('model-fit: reading your request…')
  try {
    const reading = await readRequest($, text, attachments)
    const history = await loadAll($)
    return estimate(text, reading, history, prev, calibrationOf(history))
  } finally {
    $.ui.status(undefined)
  }
}

/** Puts a held request back within reach: as the prompt box's suggestion (Tab), else in the box if it is empty. */
async function giveBack($: EngineInterface, text: string) {
  try {
    if ((await $.prompt.suggest({ text })).isShown) return
    if (!(await $.prompt.read()).text.trim()) await $.prompt.fill({ text })
  } catch (err) {
    $.ui.log(`model-fit: give back: ${String(err)}`, { to: 'debug' })
  }
}

async function describe($: EngineInterface) {
  const isOn = (await $.store.get('enabled')) !== false
  const past = ((await $.store.get('past')) ?? []) as Sample[]
  const history = await loadHistory($)
  const all = [...past, ...history]
  const read = all.filter(x => x.a != null).length
  const c = calibrationOf(all)
  // needed power = w0 + w1·(a − 50)/25 + w2·(h − 50)/25, written in plain coefficients
  const [w0, w1, w2] = c.w
  const formula = `${(w1 / 25).toFixed(2)} × reading + ${(w2 / 25).toFixed(2)} × rules ${w0 - 2 * w1 - 2 * w2 >= 0 ? '+' : '−'} ${Math.abs(w0 - 2 * w1 - 2 * w2).toFixed(1)}`
  const { value: f } = await $.state.get({ plugin: 'model-fit', key: 'last' } as const)
  const lines = [
    `model-fit is ${isOn ? 'on' : 'off'}: ${all.length} requests learned (${past.length} from past sessions, ${history.length} since), ${read} of them read by ${cap1(READER)}.`,
    `Personal calibration from ${c.n} turns (${c.fails} retried): needed power ≈ ${formula}.`,
  ]
  if (!f) return [...lines, 'No analysis yet in this session.'].join('\n')
  return [
    ...lines,
    `Last request: ${settingOf(f)}${f.held ? ' (held)' : ''}.${f.task ? ` Understood as: ${f.task}.` : ' Estimated by the local rules alone.'}`,
    `Difficulty ${f.d}/100 (${labelOf(f.d)})${f.q >= 0.2 ? `, ${keenOf(f.q)} (${Math.round(f.q * 100)} %)` : ''}, about ${f.steps} model request(s). Chance that ${settingOf(f)} meets it: ${f.chance} %.`,
    ...(f.advisor ? [`Your ${f.advisor} advisor is counted: it lifts ${settingOf(f)} on a request this size, and its consultations are in the costs.`] : []),
    `Verdict: ${verdictText(f)}`,
    `Signals: ${f.reasons.length ? f.reasons.join('; ') : 'none'}.`,
  ].join('\n')
}

export const register: Register = on => {
  let typed: string | null = null // the request the next turn answers, when the mod read it
  let pending: { text: string; est: Estimate } | null = null // its analysis, made before it was sent
  let held: string | null = null // the request last held, sent as is if submitted again
  let effortSeen: Effort | null = null // the session's effort, as the last request carried it or /effort set it
  let turn: Turn | null = null
  let prev: Last | null = null

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'fit', description: 'Details of the last model/effort analysis; /fit send, /fit on, /fit off, /fit learn' })
    effortSeen = levelOf(await $.store.get('effort'))
    // first run, or rules changed: learn from past sessions without delaying the first prompt
    if ((await $.store.get('rules')) !== RULES) $.clock.after(1000, () => void learnPast($))
    return next(e)
  })

  // The gate: the request is read and judged before it reaches Claude, and held when the setting does not fit it.
  on('prompt.submit', async ($, e, next) => {
    if (e.isMeta || e.command) return next(e)
    const text = e.text.trim()
    if (e.origin.kind === 'plugin' && e.origin.name === 'model-fit') {
      typed = text // /fit send: already read
      return next(e)
    }
    typed = null
    if (!PEOPLE.has(e.origin.kind) || e.turnId !== undefined || !text || text.startsWith('/')) return next(e)
    try {
      if ((await $.store.get('enabled')) === false || !(await $.session.surfaces()).length) return next(e)
      typed = text
      if (held === text) {
        held = null // submitted again unchanged: the person's choice
        return next(e)
      }
      const est = await analyse($, text, e.attachments?.length ?? 0, prev)
      pending = { text, est }
      const v = await verdict($, est, await $.session.model(), effortSeen)
      if (!v) return next(e)
      if (v.fit.kind === 'ok') {
        await update($, last, () => v.fit)
        return next(e)
      }
      held = text
      await update($, last, () => ({ ...v.fit, held: true }))
      $.clock.after(100, () => void giveBack($, text))
      return { drop: holdText(v.fit, v.best, v.tier, effortSeen, v.older) }
    } catch (err) {
      $.ui.log(`model-fit: ${String(err)}`, { to: 'debug' }) // the analysis must never stop a request by accident
      return next(e)
    }
  }).catch(($, e, next) => next(e)) // a failed hook lets the request through

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      turn = { text: typed ?? '', steps: 0 }
      typed = null
    }
    return next(e)
  })

  // Before the first request of the turn: the model and effort actually sent are known, the verdict is redone with them.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined && turn) {
      turn.steps = e.index + 1
      if (e.index === 0) {
        const p = prev
        prev = null // only the turn that follows immediately can come back to this one
        const level = levelOf(e.effort)
        if (level) effortSeen = level
        const t = turn
        const tier = tierOf(e.model)
        const a = pending?.text === t.text ? pending : null
        if (a && tier) {
          try {
            // the previous turn failed (its retained difficulty rises) or its result was too thin (its quality demand rises)
            const fix = p ? amendOf(a.est.rel, p) : null
            if (p && fix) {
              const history = await loadHistory($)
              if (history.some(x => x.id === p.id)) await $.store.set('history', history.map(x => (x.id === p.id ? { ...x, ...fix } : x)))
            }
            const v = await verdict($, a.est, e.model, level)
            if (v) await update($, last, () => v.fit)
            t.est = a.est
            t.power = powerOf(tier, level, lagOf(e.model))
            t.parent = p?.id
            if (level) await $.store.set('effort', level) // where the next session starts from
          } catch (err) {
            $.ui.log(`model-fit: ${String(err)}`, { to: 'debug' })
          }
        }
      }
    }
    return yield* next(e)
  })

  // Three separate measures: the outcome of the turn (difficulty, corrected later if it is retried), the quality
  // demand (the setting used, corrected if the result is judged too thin) and the volume (requests).
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && turn) {
      const t = turn
      turn = null
      pending = null
      if (t.est && t.power != null && e.reason === 'answer') {
        const est = t.est
        const learned = isLearned(est)
        // a retry or a complaint is not learned: a later retry corrects the prompt that described the task
        prev = { id: learned ? e.turnId : (t.parent ?? e.turnId), ...prevOf(est, t.power) }
        if (learned) {
          try {
            const history = await loadHistory($)
            await $.store.set('history', [...history, sampleOf(e.turnId, est, t.power, t.steps, await $.clock.now())].slice(-HISTORY))
          } catch (err) {
            $.ui.log(`model-fit: ${String(err)}`, { to: 'debug' })
          }
        }
      }
    }
    return next(e)
  })

  on('command.run', { command: 'fit' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'send') {
      if (!held) return { text: 'No request is held.' }
      const text = held
      held = null
      $.clock.after(0, () => void $.prompt.submit({ text, asUser: true }))
      return { text: 'Sending your request.' }
    }
    if (arg === 'on' || arg === 'off') await $.store.set('enabled', arg === 'on')
    if (arg === 'learn') {
      // redo the import, with the rules of this version
      $.clock.after(0, () => void learnPast($))
      return { text: 'Import of your past sessions started in the background: a notification will appear when it is done.' }
    }
    return { text: await describe($) }
  })

  // After a switch, the held request comes back within reach.
  on('command.run', { command: 'effort' }, async ($, e, next) => {
    const r = await next(e)
    effortSeen = levelOf(e.args.trim().toLowerCase()) ?? effortSeen
    const text = held
    if (text) $.clock.after(300, () => void giveBack($, text))
    return r
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'model' }, async ($, e, next) => {
    const r = await next(e)
    const text = held
    if (text) $.clock.after(300, () => void giveBack($, text))
    return r
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const f = await read($, last)
    if (e.props.hasSurvey || !f) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const color = f.kind === 'ok' ? GREEN : f.kind === 'over' ? AMBER : RED
    const keen = keenOf(f.q ?? 0)

    return (
      <Box paddingX={1} gap={1}>
        <Text dimColor wrap="clip">{settingOf(f)}</Text>
        <Text dimColor wrap="clip">{`difficulty ${f.d}/100 (${labelOf(f.d)})${keen ? ` · ${keen}` : ''}`}</Text>
        <Text color={color} bold wrap="clip">{`${f.held ? '⏸ held · ' : ''}${verdictText(f)}`}</Text>
      </Box>
    )
  })
}
