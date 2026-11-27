import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Fit, Sample } from '../types'
import type { Prev } from './fit'
import { cap1, estimate, isRetry, isThin, judge, labelOf, levelOf, nameOf, outcome, powerOf, taste, tierOf, upgrade } from './fit'
import type { Past } from './learn'
import { reader, train, wanted } from './learn'

const last = atom({ plugin: 'model-fit', key: 'last' } as const, null)

// The mod's store is global: 'past' comes from sessions before 'since' (the import), 'history' from everything after.
const HISTORY = 2000 // requests kept in each of the two lists
const CHUNK = 4 << 20 // the most one file read returns
const RULES = 3 // bump when the rules change: the import is redone with them
const GREEN = '#4ade80'
const AMBER = '#fbbf24'
const RED = '#f87171'

/** The previous turn, and the sample to correct if the next prompt comes back to it. */
type Last = Prev & { id: string }
type Turn = { text: string; steps: number; power?: number; parent?: string; estimated?: ReturnType<typeof estimate> }

const verdictText = (f: Fit) =>
  f.kind === 'ok'
    ? '✓ consistent'
    : f.kind === 'over'
      ? `▼ too high → ${f.best} (≈ −${f.saving} % of limits)`
      : f.kind === 'thin'
        ? `▲ less polished result → ${f.best}`
        : `▲ too low → ${f.best}`

const keenOf = (q: number) => (q < 0.2 ? '' : q < 0.5 ? 'moderate quality demand' : q < 0.8 ? 'high quality demand' : 'very high quality demand')
const TOAST = { over: 'Model/effort too high', under: 'Model/effort too low', thin: 'A stronger setting would give a more polished result' }

async function loadHistory($: EngineInterface) {
  return (((await $.store.get('history')) ?? []) as Parameters<typeof upgrade>[0][]).map(upgrade)
}

async function loadAll($: EngineInterface) {
  return [...(((await $.store.get('past')) ?? []) as Sample[]), ...(await loadHistory($))]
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

/** Learns from every session before 'since', across all projects. Runs in the background. */
async function learnPast($: EngineInterface) {
  try {
    const { transcriptPath } = await $.session.info()
    const root = transcriptPath.replace(/[\\/][^\\/]+[\\/][^\\/]+$/, '') // …/projects/<project>/<session>.jsonl
    if (!root || root === transcriptPath) return

    let since = (await $.store.get('since')) as number | undefined
    if (since == null) await $.store.set('since', (since = await $.clock.now()))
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
    const before = since
    const past = train(turns.filter(t => t.at < before)).slice(-HISTORY)
    await $.store.set('past', past)
    await $.store.set('rules', RULES)
    // samples from 0.1 (no id) came from turns the import has just replayed
    await $.store.set('history', (await loadHistory($)).filter(x => x.id))
    $.ui.toast(`model-fit learned from ${past.length} past requests across ${sessions} sessions.`)
  } catch (err) {
    $.ui.log(`model-fit: import: ${String(err)}`, { to: 'debug' })
  }
}

// Analysis before the first request of the turn: that is when the model and effort actually sent are known.
async function analyse($: EngineInterface, t: Turn, model: string, effort: unknown, prev: Last | null) {
  try {
    const text = t.text.trim()
    const tier = tierOf(model)
    if (!tier || !text || text.startsWith('/') || (await $.store.get('enabled')) === false) return

    // the previous turn failed (its retained difficulty rises) or its result was too thin (its quality demand rises)
    const fix = prev && (isRetry(text) ? { o: prev.fail } : isThin(text) ? { q: prev.rich } : null)
    if (prev && fix) {
      const history = await loadHistory($)
      if (history.some(x => x.id === prev.id)) await $.store.set('history', history.map(x => (x.id === prev.id ? { ...x, ...fix } : x)))
    }

    const est = estimate(text, await loadAll($), prev)
    const level = levelOf(effort)
    const v = judge(tier, level, est.d, est.vol, est.q)
    const best = `${cap1(v.best.tier)} · ${v.best.effort}`
    const fit: Fit = { model: nameOf(model), effort: level, d: est.d, vol: est.vol, q: est.q, kind: v.kind, best, saving: v.saving, reasons: est.reasons }

    t.estimated = est
    t.power = powerOf(tier, level)
    t.parent = prev?.id
    await update($, last, () => fit)
    if (v.kind !== 'ok') $.ui.toast(`${TOAST[v.kind]} for this request (difficulty ${est.d}/100${est.q >= 0.2 ? `, ${keenOf(est.q)}` : ''}): ${verdictText(fit)}`)
  } catch (err) {
    $.ui.log(`model-fit: ${String(err)}`, { to: 'debug' }) // the analysis must never get in the way of the request
  }
}

async function describe($: EngineInterface) {
  const isOn = (await $.store.get('enabled')) !== false
  const past = ((await $.store.get('past')) ?? []) as Sample[]
  const history = await loadHistory($)
  const { value: f } = await $.state.get({ plugin: 'model-fit', key: 'last' } as const)
  const head = `model-fit is ${isOn ? 'on' : 'off'}: ${past.length + history.length} requests learned (${past.length} recovered from past sessions, ${history.length} since).`
  if (!f) return `${head} No analysis yet in this session.`
  return [
    head,
    `Last request: ${f.model} · ${f.effort ?? 'auto'}, difficulty ${f.d}/100 (${labelOf(f.d)})${f.q >= 0.2 ? `, ${keenOf(f.q)} (${Math.round(f.q * 100)} %)` : ''}${f.vol ? `, expected volume ${f.vol}× an average request` : ''}.`,
    `Verdict: ${verdictText(f)}`,
    `Signals: ${f.reasons.length ? f.reasons.join(', ') : 'none'}.`,
  ].join('\n')
}

export const register: Register = on => {
  let typed: string | null = null // what the user typed, before a command or a skill is expanded
  let turn: Turn | null = null
  let prev: Last | null = null

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'fit', description: 'Details of the last model/effort analysis; /fit on, /fit off, /fit learn' })
    // first run, or rules changed: learn from past sessions without delaying the first prompt
    if ((await $.store.get('rules')) !== RULES) $.clock.after(1000, () => void learnPast($))
    return next(e)
  })

  on('prompt.submit', ($, e, next) => {
    if (!e.isMeta) typed = e.text
    return next(e)
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      turn = { text: typed ?? '', steps: 0 }
      typed = null
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined && turn) {
      turn.steps = e.index + 1
      if (e.index === 0) {
        const p = prev
        prev = null // only the turn that follows immediately can come back to this one
        await analyse($, turn, e.model, e.effort, p)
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
      if (t.estimated && t.power != null && e.reason === 'answer') {
        const { d, h, q, rules, words } = t.estimated
        const power = t.power
        const learned = words.length >= 2
        // an approval or a retry is not learned: a later retry corrects the prompt that described the task
        prev = { id: learned ? e.turnId : (t.parent ?? e.turnId), d, fail: outcome(h, d, power, true), q, rich: taste(rules, q, d, power, true) }
        if (learned) {
          try {
            // from here on the import no longer covers sessions: they are learned live
            if ((await $.store.get('since')) == null) await $.store.set('since', await $.clock.now())
            const history = await loadHistory($)
            const sample: Sample = { id: e.turnId, w: words, h, o: outcome(h, d, power, false), s: t.steps, q: taste(rules, q, d, power, false) }
            await $.store.set('history', [...history, sample].slice(-HISTORY))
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
    if (arg === 'on' || arg === 'off') await $.store.set('enabled', arg === 'on')
    if (arg === 'learn') {
      // redo the import, with the rules of this version
      $.clock.after(0, () => void learnPast($))
      return { text: 'Import of your past sessions started in the background: a notification will appear when it is done.' }
    }
    return { text: await describe($) }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const f = await read($, last)
    if (e.props.hasSurvey || !f) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const color = f.kind === 'ok' ? GREEN : f.kind === 'over' ? AMBER : RED
    const keen = keenOf(f.q ?? 0) // a value stored before 0.3 has no quality demand

    return (
      <Box paddingX={1} gap={1}>
        <Text dimColor wrap="clip">{`${f.model} · ${f.effort ?? 'auto'}`}</Text>
        <Text dimColor wrap="clip">{`difficulty ${f.d}/100 (${labelOf(f.d)})${keen ? ` · ${keen}` : ''}`}</Text>
        <Text color={color} bold wrap="clip">{verdictText(f)}</Text>
      </Box>
    )
  })
}
