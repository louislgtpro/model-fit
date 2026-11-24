// Logique pure du mode « fit »: difficulté d'une demande, puissance (modèle × effort) et verdict.
// Les tables ci-dessous sont des a priori réglables. L'historique corrige la difficulté estimée, pas ces tables.
import type { Effort, Sample, Tier } from '../types'

// Puissance de raisonnement à effort medium (0-100), puis bonus/malus de l'effort. Espacées pour que
// chaque modèle couvre une plage de difficulté: Haiku ≲ 28, Sonnet 30-65, Opus 60-78, Fable au-delà.
const BASE: Record<Tier, number> = { haiku: 30, sonnet: 60, opus: 78, fable: 92 }
const BONUS: Record<Effort, number> = { low: -8, medium: 0, high: 4, xhigh: 6, max: 7 }
// Coût par jeton relatif à Sonnet = 1, d'après les prix API: Haiku 5.5 $0,10/$0,50, Sonnet 5.5 $2/$10,
// Opus 5.5 $4/$20, Fable 5.2 $8/$40 par million de jetons (entrée/sortie).
const PRICE: Record<Tier, number> = { haiku: 0.05, sonnet: 1, opus: 2, fable: 4 }
// Jetons dépensés selon l'effort, relatifs à high.
const SPEND: Record<Effort, number> = { low: 0.5, medium: 0.75, high: 1, xhigh: 1.5, max: 2.5 }

const MARGIN = 8 // puissance visée au-dessus de la difficulté
const SLACK = 5 // « insuffisant » quand la puissance passe sous difficulté − SLACK
const RATIO = 2 // « trop élevé » quand le réglage coûte au moins 2× celui qui suffit…
const MIN_GAIN = 0.5 // …et que l'économie vaut au moins une demi-demande moyenne (pas d'alerte pour des broutilles)
const JUMP = 20 // hausse maximale de la difficulté retenue pour un tour que tu as dû reprendre

const TIERS = Object.keys(BASE) as Tier[]
const EFFORTS = Object.keys(BONUS) as Effort[]
const clamp = (x: number, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, x))

export const tierOf = (model: string): Tier | null =>
  /fable|mythos/i.test(model) ? 'fable' : /opus/i.test(model) ? 'opus' : /sonnet/i.test(model) ? 'sonnet' : /haiku/i.test(model) ? 'haiku' : null

export const levelOf = (effort: unknown): Effort | null => (EFFORTS.includes(effort as Effort) ? (effort as Effort) : null)

export const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()

export const nameOf = (model: string) => {
  const m = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d+))?/i.exec(model)
  return m ? `${cap1(m[1] ?? '')} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : model
}

export const labelOf = (d: number) => (d < 20 ? 'très simple' : d < 40 ? 'simple' : d < 60 ? 'moyenne' : d < 80 ? 'complexe' : 'très complexe')

const cap = (t: Tier, e: Effort) => BASE[t] + BONUS[e]
const cost = (t: Tier, e: Effort) => PRICE[t] * SPEND[e]
const work = (d: number) => 0.2 + d / 50 // volume a priori, en demandes moyennes (~1 vers d = 40), faute d'historique proche
export const powerOf = (t: Tier, e: Effort | null) => cap(t, e ?? 'medium')

/** Réglage le moins cher dont la puissance dépasse la difficulté d'une marge; à égalité de coût, le plus puissant. */
export function best(d: number): { tier: Tier; effort: Effort } {
  const top = { tier: 'fable' as Tier, effort: 'max' as Effort } // aucune combinaison ne suffit: la plus puissante
  const all = TIERS.flatMap(tier => EFFORTS.map(effort => ({ tier, effort })))
  const ok = all.filter(c => cap(c.tier, c.effort) >= d + MARGIN)
  return ok.sort((a, b) => cost(a.tier, a.effort) - cost(b.tier, b.effort) || cap(b.tier, b.effort) - cap(a.tier, a.effort))[0] ?? top
}

/** `d` choisit le réglage suffisant; `vol` (volume attendu) dit seulement si l'économie vaut une alerte. */
export function judge(tier: Tier, effort: Effort | null, d: number, vol = work(d)) {
  const e = effort ?? 'medium'
  const rec = best(d)
  const mine = cost(tier, e)
  const need = cost(rec.tier, rec.effort)
  const kind: 'ok' | 'over' | 'under' =
    cap(tier, e) < d - SLACK ? 'under' : mine >= RATIO * need && (mine - need) * vol >= MIN_GAIN ? 'over' : 'ok'
  return { kind, best: rec, saving: kind === 'over' ? Math.min(99, Math.round(100 * (1 - need / mine))) : 0 }
}

/**
 * Difficulté à retenir pour un tour, d'après son issue. Le nombre de requêtes n'y entre pas: c'est du volume.
 * Réussi: l'estimation revient à mi-chemin des règles (rien ne prouve qu'un réglage moins cher aurait échoué),
 * sans dépasser la puissance du réglage qui a suffi. Repris: elle monte au-dessus de la puissance utilisée,
 * d'au plus JUMP points, car une reprise vient parfois d'une demande mal comprise plutôt que d'un modèle trop faible.
 */
export const outcome = (h: number, d: number, power: number, failed: boolean) =>
  Math.round(failed ? clamp(Math.min(d + JUMP, Math.max(d, power) + SLACK)) : Math.min(power, (h + d) / 2))

// Ta demande reprend la précédente parce qu'elle a raté. Lu sur le début du texte seulement.
const RETRY = /^(?:non|no|nope)(?!\p{L})(?![\s,!.]*(?:merci|thanks|problem|worries|c'est bon|rien))|(?<!\p{L})(?:toujours pas|encore (?:une erreur|cass|faux|le m[eê]me|la m[eê]me)|m[eê]me (?:erreur|probl[eè]me|bug)|c'est (?:faux|pire|cass|pas [çc]a)|ce n'est pas (?:[çc]a|ce que)|pas ce que je|tu (?:as|t'es) (?:cass|oubli|tromp)|t'as (?:cass|oubli)|[çc]a (?:ne )?(?:marche|fonctionne) (?:toujours )?pas|still (?:not|broken|failing|the same)|same (?:error|issue|problem|bug)|you broke|that'?s (?:wrong|not it)|not what i|(?:it|this) (?:still )?doesn'?t work|j'ai (?:une|des|encore une) erreurs?|il y a (?:encore )?(?:un|une|des) (?:bug|erreur|probl[eè]me)|r[eé]essa(?:ie|yez|yer)|(?:ne )?compile (?:toujours |plus )?pas|build (?:failed|fails)|try again)/iu
export const isRetry = (text: string) => RETRY.test(text.trim().slice(0, 160))

/** Échantillons d'avant la 0.2: o y valait 100·(1 − e^(−requêtes/18)), donc du volume. On rend s, et o redevient neutre. */
export const upgrade = (x: Omit<Sample, 's'> & { s?: number }): Sample =>
  x.s != null ? { ...x, s: x.s } : { ...x, o: x.h, s: Math.round(-18 * Math.log(1 - Math.min(x.o, 99) / 100)) }

// (?<!\p{L}) plutôt que \b, qui ne voit pas é comme une lettre.
const w = (src: string) => new RegExp(`(?<!\\p{L})(?:${src})`, 'giu')

// [motif, points, libellé]. Positifs et négatifs se recoupent souvent: les positifs sont écrasés par une exponentielle.
const SIGNALS: [RegExp, number, string][] = [
  [w(String.raw`impl[eé]ment|cr[eé]e[rsz]?(?!\p{L})|cr[eé]ation|create|construi|build|d[eé]velopp(?:e|es|er|ez)(?!\p{L})|develop(?!er|ment)|from scratch|de z[eé]ro|nouvelle?s? (?:feature|fonctionnalit[eé]|app|application|mode|plugin|syst[eè]me)`), 14, 'construction'],
  [w(String.raw`ajout|add (?:a |an |the |new |support)|support(?:e|er) `), 10, 'ajout de fonctionnalité'],
  [w(String.raw`refactor|migr(?:e|er|ation|ate)|r[eé][eé]cri|rewrite|restructur|architectur|conce(?:voir|vez|ption)|design`), 16, 'refonte / architecture'],
  [w(String.raw`audit|s[eé]curit|security|vuln[eé]rab|race condition|concurren|deadlock|fuite m[eé]moire|memory leak|injection|authenti`), 18, 'sécurité / concurrence'],
  [w(String.raw`optimi[sz]|performance|profil|benchmark|latence|latency`), 8, 'performance'],
  [w(String.raw`bug|erreur|error|exception|crash|stack ?trace|ne (?:marche|fonctionne) pas|doesn'?t work|not working|fail|[eé]choue|[eé]chec|r[eé]gression|pourquoi|why`), 12, 'débogage'],
  [w(String.raw`compl[eè]t|exhaustif|thorough|comprehensive|end[- ]to[- ]end|de bout en bout`), 8, 'exhaustivité'],
  [w(String.raw`tous les|toutes les|tout le (?:module|projet|code|repo|backend|frontend|syst[eè]me)|toute l'(?:app|application|architecture|base)|partout|chaque|every|all (?:the )?(?:files|tests|modules|callers|projects)|across|l'ensemble|entire|whole`), 8, 'portée large'],
  [w(String.raw`tests?(?!\p{L})|couverture|coverage`), 4, 'tests'],
  [w(String.raw`analys|compar|[eé]valu|recherch|investigat|diagnos|calcul|algorithm|strat[eé]g|optimal`), 8, 'analyse'],
  [w(String.raw`ultrathink|r[eé]fl[eé]chis|think (?:hard|deep|carefully)|en profondeur|rigoureu|soigneu|fiabilit`), 10, 'rigueur demandée'],
  [w(String.raw`renomm|rename|typo|faute|traduis|translate|reformat|indent|lint(?!\p{L})|import manquant|commit message|message de commit`), -16, 'micro-édition'],
  [w(String.raw`explique|explain|c'est quoi|what(?:'s| is)|qu'est-ce|r[eé]sume|summari[sz]e|montre|show me|affiche|liste|list (?:the|all)|combien|o[uù] (?:est|se trouve)|where is`), -10, 'lecture / question'],
  [w(String.raw`juste|simplement|rapidement|quick|just|simple(?!\p{L})|petit|minor|mineur`), -8, 'demande légère'],
]

const STOP = new Set('dans pour avec cette cela ainsi aussi faire fais être elle elles nous vous leur mais donc alors tout tous plus très comme that this with from have what when your will into'.split(' '))
const words = (s: string) => [...new Set(s.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(x => x.length >= 4 && !STOP.has(x)))].slice(0, 24)
// « Oui », « Oui, M3 », « ok vas-y »: tu valides ce que Claude propose; ces quelques mots ne disent pas la taille du travail.
const AFFIRM = /^(?:oui|ok|okay|go|yes|yep|d'accord|vas-y|vas y|fais[- ]le|continue|c'est bon|parfait|top|do it|proceed|lgtm)(?![\p{L}'])/iu

function heuristic(text: string) {
  const reasons: string[] = []
  let up = 0
  let down = 0
  for (const [re, pts, why] of SIGNALS) {
    const hits = new Set(text.match(re)?.map(x => x.toLowerCase())).size // plusieurs mots d'un même thème pèsent plus
    if (!hits) continue
    const score = pts * (1 + 0.4 * Math.min(2, hits - 1))
    if (pts > 0) up += score
    else down -= score
    reasons.push(`${pts > 0 ? '+' : '−'} ${why}`)
  }
  if (/\?\s*$/.test(text) && text.length < 200) {
    down += 6
    reasons.push('− question courte')
  }
  const items = (text.match(/^\s*(?:[-*•]|\d+[.)])\s/gm) ?? []).length
  const files = new Set(text.match(/[\w./-]+\.(?:tsx?|jsx?|py|rs|go|java|kt|swift|rb|php|cs|cpp|c|h|md|json|ya?ml|toml|sql|sh|css|html)(?!\p{L})/giu)).size
  const code = /```|\n\s+at \S+ \(|Traceback/.test(text)
  const structure = Math.min(10, items * 2) + Math.min(6, files * 2) + (code ? 5 : 0)
  if (structure) {
    up += structure
    reasons.push('+ liste, fichiers ou code collé')
  }
  const length = clamp(6 * Math.log10(text.length / 80), 0, 14)
  if (length >= 4) reasons.push('+ demande longue')
  // « affiche », « liste »… dans un long cahier des charges décrivent le travail à faire, pas une simple lecture.
  down *= clamp(1.6 - text.length / 500, 0.2, 1)
  return { h: clamp(22 + 50 * (1 - Math.exp(-up / 50)) + length - down), reasons }
}

/** Le tour précédent: sa difficulté estimée, et celle à retenir s'il a raté (`outcome(…, true)`). */
export type Prev = { d: number; fail: number }

/**
 * Difficulté 0-100 d'une demande et volume attendu. Difficulté: règles sur le texte, corrigées du biais moyen
 * constaté chez toi (retenu − règles, sur les 60 dernières), puis mélangées aux demandes proches de ton historique
 * (similarité de mots, 5 voisines au plus, poids jusqu'à 70 %). Volume: requêtes des voisines rapportées à ta
 * moyenne récente, mélangées de même à l'a priori. « ok » et les reprises continuent le tour précédent:
 * leur texte ne décrit pas la tâche, ils ne sont donc pas appris (`words` vide).
 */
export function estimate(text: string, history: readonly Sample[], prev: Prev | null) {
  const t = text.trim()
  const { h, reasons } = heuristic(t)
  const retry = prev != null && isRetry(t)
  if (!retry && t.length < 80 && AFFIRM.test(t)) {
    // au moins 80 % de la difficulté du tour précédent: mieux vaut un réglage un peu large qu'un échec
    const d = Math.round(prev ? Math.max(h, prev.d * 0.8) : h)
    return { d, h, vol: work(d), words: [] as string[], reasons: ['suite de ta demande précédente'] }
  }

  const ws = retry ? [] : words(t)
  const recent = history.slice(-60)
  const bias = recent.length ? (recent.reduce((n, x) => n + x.o - x.h, 0) / recent.length) * (recent.length / (recent.length + 15)) : 0
  const base = clamp(h + clamp(bias, -15, 15))

  const mine = new Set(ws)
  const near = history
    .map(x => {
      const common = x.w.filter(y => mine.has(y)).length
      return { ...x, sim: common / (mine.size + x.w.length - common || 1) }
    })
    .filter(x => x.sim >= 0.2)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, 5)
  const mass = near.reduce((n, x) => n + x.sim, 0)
  const weight = Math.min(0.7, mass / 1.5)
  const blend = (prior: number, of: (x: Sample) => number) =>
    mass ? (1 - weight) * prior + weight * (near.reduce((n, x) => n + x.sim * of(x), 0) / mass) : prior

  let d = blend(base, x => x.o)
  const avg = recent.reduce((n, x) => n + x.s, 0) / (recent.length || 1)
  const vol = avg > 0 ? blend(work(d), x => x.s / avg) : work(d)
  if (retry && prev) d = Math.max(d, prev.fail)

  if (retry) reasons.push('reprise: la demande précédente a raté')
  if (near.length) reasons.push(`${near.length} demande(s) proche(s) dans ton historique`)
  if (Math.abs(bias) >= 3) reasons.push(`correction personnelle ${bias > 0 ? '+' : '−'}${Math.abs(Math.round(bias))}`)
  return { d: Math.round(clamp(d)), h, vol: Math.round(vol * 10) / 10, words: ws, reasons }
}
