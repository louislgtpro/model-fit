import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Fit, Sample } from '../types'
import { cap1, estimate, judge, labelOf, levelOf, nameOf, observed, tierOf } from './fit'

const last = atom({ plugin: 'model-fit', key: 'last' } as const, null)

const HISTORY = 400 // demandes gardées, tous projets confondus (le store du mod est global)
const GREEN = '#4ade80'
const AMBER = '#fbbf24'
const RED = '#f87171'

type Turn = { text: string; steps: number; estimated?: ReturnType<typeof estimate> }

const verdictText = (f: Fit) =>
  f.kind === 'ok' ? '✓ cohérent' : f.kind === 'over' ? `▼ trop élevé → ${f.best} (≈ −${f.saving} % de limites)` : `▲ insuffisant → ${f.best}`

// Analyse avant la 1re requête du tour: c'est là que le modèle et l'effort réellement envoyés sont connus.
async function analyse($: EngineInterface, t: Turn, model: string, effort: unknown, lastObserved: number | null) {
  try {
    const text = t.text.trim()
    const tier = tierOf(model)
    if (!tier || !text || text.startsWith('/') || (await $.store.get('enabled')) === false) return

    const history = ((await $.store.get('history')) ?? []) as Sample[]
    const est = estimate(text, history, lastObserved)
    const level = levelOf(effort)
    const v = judge(tier, level, est.d)
    const best = `${cap1(v.best.tier)} · ${v.best.effort}`
    const fit: Fit = { model: nameOf(model), effort: level, d: est.d, kind: v.kind, best, saving: v.saving, reasons: est.reasons }

    t.estimated = est
    await update($, last, () => fit)
    if (v.kind !== 'ok') $.ui.toast(`${v.kind === 'over' ? 'Modèle/effort trop élevés' : 'Modèle/effort insuffisants'} pour cette demande (difficulté ${est.d}/100): ${verdictText(fit)}`)
  } catch (err) {
    $.ui.log(`model-fit: ${String(err)}`, { to: 'debug' }) // l'analyse ne doit jamais gêner la demande
  }
}

async function describe($: EngineInterface) {
  const isOn = (await $.store.get('enabled')) !== false
  const history = ((await $.store.get('history')) ?? []) as Sample[]
  const { value: f } = await $.state.get({ plugin: 'model-fit', key: 'last' } as const)
  const head = `Mode fit ${isOn ? 'actif' : 'désactivé'}: ${history.length} demandes apprises.`
  if (!f) return `${head} Pas encore d'analyse dans cette session.`
  return [
    head,
    `Dernière demande: ${f.model} · ${f.effort ?? 'auto'}, difficulté ${f.d}/100 (${labelOf(f.d)}).`,
    `Verdict: ${verdictText(f)}`,
    `Signaux: ${f.reasons.length ? f.reasons.join(', ') : 'aucun'}.`,
  ].join('\n')
}

export const register: Register = on => {
  let typed: string | null = null // ce que tu as tapé, avant qu'une commande ou un skill soit développé
  let turn: Turn | null = null
  let lastObserved: number | null = null

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'fit', description: 'Détail de la dernière analyse modèle/effort; /fit on ou /fit off' })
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
      if (e.index === 0) await analyse($, turn, e.model, e.effort, lastObserved)
    }
    return yield* next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && turn) {
      const t = turn
      turn = null
      if (t.estimated && e.reason === 'answer') {
        lastObserved = observed(t.steps)
        if (t.estimated.words.length >= 2) {
          const history = ((await $.store.get('history')) ?? []) as Sample[]
          await $.store.set('history', [...history, { w: t.estimated.words, h: t.estimated.h, o: lastObserved }].slice(-HISTORY))
        }
      }
    }
    return next(e)
  })

  on('command.run', { command: 'fit' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'on' || arg === 'off') await $.store.set('enabled', arg === 'on')
    return { text: await describe($) }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const f = await read($, last)
    if (e.props.hasSurvey || !f) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const color = f.kind === 'ok' ? GREEN : f.kind === 'over' ? AMBER : RED

    return (
      <Box paddingX={1} gap={1}>
        <Text dimColor wrap="clip">{`${f.model} · ${f.effort ?? 'auto'}`}</Text>
        <Text dimColor wrap="clip">{`difficulté ${f.d}/100 (${labelOf(f.d)})`}</Text>
        <Text color={color} bold wrap="clip">{verdictText(f)}</Text>
      </Box>
    )
  })
}
