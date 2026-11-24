import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Fit, Sample } from '../types'
import type { Prev } from './fit'
import { cap1, estimate, isRetry, judge, labelOf, levelOf, nameOf, outcome, powerOf, tierOf, upgrade } from './fit'
import type { Past } from './learn'
import { reader, train, wanted } from './learn'

const last = atom({ plugin: 'model-fit', key: 'last' } as const, null)

// Le store du mod est global: 'past' vient de tes sessions d'avant 'since' (l'import), 'history' de tout ce qui a suivi.
const HISTORY = 2000 // demandes gardées dans chacune des deux listes
const CHUNK = 4 << 20 // le plus qu'une lecture de fichier rend
const GREEN = '#4ade80'
const AMBER = '#fbbf24'
const RED = '#f87171'

/** Le tour précédent, et l'échantillon à corriger si ta demande suivante le reprend. */
type Last = Prev & { id: string }
type Turn = { text: string; steps: number; power?: number; parent?: string; estimated?: ReturnType<typeof estimate> }

const verdictText = (f: Fit) =>
  f.kind === 'ok' ? '✓ cohérent' : f.kind === 'over' ? `▼ trop élevé → ${f.best} (≈ −${f.saving} % de limites)` : `▲ insuffisant → ${f.best}`

async function loadHistory($: EngineInterface) {
  return (((await $.store.get('history')) ?? []) as Parameters<typeof upgrade>[0][]).map(upgrade)
}

async function loadAll($: EngineInterface) {
  return [...(((await $.store.get('past')) ?? []) as Sample[]), ...(await loadHistory($))]
}

// Un transcript peut peser des centaines de Mo: on le lit par tranches et on ne garde que les lignes utiles.
async function eachLine($: EngineInterface, path: string, size: number, on: (line: string) => void) {
  const enc = new TextEncoder()
  let pos = 0
  let skipping = false // au milieu d'une ligne de plus de 4 Mio (jamais une demande ni une réponse)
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
    pos += enc.encode(text.slice(0, end + 1)).length // en octets; la tranche suivante repart d'un début de ligne
  }
}

/** Apprend de toutes tes sessions d'avant 'since', tous projets confondus. Tourne en arrière-plan. */
async function learnPast($: EngineInterface) {
  try {
    const { transcriptPath } = await $.session.info()
    const root = transcriptPath.replace(/[\\/][^\\/]+[\\/][^\\/]+$/, '') // …/projects/<projet>/<session>.jsonl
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
    // les échantillons de la 0.1 (sans id) venaient de tours que l'import vient de reprendre
    await $.store.set('history', (await loadHistory($)).filter(x => x.id))
    $.ui.toast(`model-fit a appris de ${past.length} demandes passées, sur ${sessions} sessions.`)
  } catch (err) {
    $.ui.log(`model-fit: import: ${String(err)}`, { to: 'debug' })
  }
}

// Analyse avant la 1re requête du tour: c'est là que le modèle et l'effort réellement envoyés sont connus.
async function analyse($: EngineInterface, t: Turn, model: string, effort: unknown, prev: Last | null) {
  try {
    const text = t.text.trim()
    const tier = tierOf(model)
    if (!tier || !text || text.startsWith('/') || (await $.store.get('enabled')) === false) return

    if (prev && isRetry(text)) {
      // le tour repris a raté: sa difficulté retenue monte
      const history = await loadHistory($)
      if (history.some(x => x.id === prev.id)) await $.store.set('history', history.map(x => (x.id === prev.id ? { ...x, o: prev.fail } : x)))
    }

    const est = estimate(text, await loadAll($), prev)
    const level = levelOf(effort)
    const v = judge(tier, level, est.d, est.vol)
    const best = `${cap1(v.best.tier)} · ${v.best.effort}`
    const fit: Fit = { model: nameOf(model), effort: level, d: est.d, vol: est.vol, kind: v.kind, best, saving: v.saving, reasons: est.reasons }

    t.estimated = est
    t.power = powerOf(tier, level)
    t.parent = prev?.id
    await update($, last, () => fit)
    if (v.kind !== 'ok') $.ui.toast(`${v.kind === 'over' ? 'Modèle/effort trop élevés' : 'Modèle/effort insuffisants'} pour cette demande (difficulté ${est.d}/100): ${verdictText(fit)}`)
  } catch (err) {
    $.ui.log(`model-fit: ${String(err)}`, { to: 'debug' }) // l'analyse ne doit jamais gêner la demande
  }
}

async function describe($: EngineInterface) {
  const isOn = (await $.store.get('enabled')) !== false
  const past = ((await $.store.get('past')) ?? []) as Sample[]
  const history = await loadHistory($)
  const { value: f } = await $.state.get({ plugin: 'model-fit', key: 'last' } as const)
  const head = `Mode fit ${isOn ? 'actif' : 'désactivé'}: ${past.length + history.length} demandes apprises (${past.length} reprises de tes anciennes sessions, ${history.length} depuis).`
  if (!f) return `${head} Pas encore d'analyse dans cette session.`
  return [
    head,
    `Dernière demande: ${f.model} · ${f.effort ?? 'auto'}, difficulté ${f.d}/100 (${labelOf(f.d)})${f.vol ? `, volume attendu ${String(f.vol).replace('.', ',')} fois une demande moyenne` : ''}.`,
    `Verdict: ${verdictText(f)}`,
    `Signaux: ${f.reasons.length ? f.reasons.join(', ') : 'aucun'}.`,
  ].join('\n')
}

export const register: Register = on => {
  let typed: string | null = null // ce que tu as tapé, avant qu'une commande ou un skill soit développé
  let turn: Turn | null = null
  let prev: Last | null = null

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'fit', description: 'Détail de la dernière analyse modèle/effort; /fit on, /fit off, /fit learn' })
    // 1re fois: apprendre de tes anciennes sessions, sans retarder ta première demande
    if ((await $.store.get('past')) === undefined) $.clock.after(1000, () => void learnPast($))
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
        prev = null // seul le tour qui suit immédiatement peut reprendre celui-ci
        await analyse($, turn, e.model, e.effort, p)
      }
    }
    return yield* next(e)
  })

  // Deux mesures séparées: l'issue du tour (difficulté, corrigée plus tard s'il est repris) et son volume (requêtes).
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && turn) {
      const t = turn
      turn = null
      if (t.estimated && t.power != null && e.reason === 'answer') {
        const { d, h, words } = t.estimated
        const learned = words.length >= 2
        // « ok » ou une reprise ne sont pas appris: une reprise suivante corrige la demande qui décrivait la tâche
        prev = { id: learned ? e.turnId : (t.parent ?? e.turnId), d, fail: outcome(h, d, t.power, true) }
        if (learned) {
          try {
            // à partir d'ici, l'import ne reprendra plus les sessions: elles sont apprises en direct
            if ((await $.store.get('since')) == null) await $.store.set('since', await $.clock.now())
            const history = await loadHistory($)
            const sample: Sample = { id: e.turnId, w: words, h, o: outcome(h, d, t.power, false), s: t.steps }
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
      // refait l'import, avec les règles de cette version
      $.clock.after(0, () => void learnPast($))
      return { text: "Import de tes anciennes sessions lancé en arrière-plan: une notification s'affichera à la fin." }
    }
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
