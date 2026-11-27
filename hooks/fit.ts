// Pure logic of model-fit: difficulty of a request, power of a setting (model × effort) and verdict.
// The tables below are tunable priors. History corrects the estimated difficulty, not these tables.
import type { Effort, Sample, Tier } from '../types'

// Reasoning power at effort medium (0-100), then the bonus or penalty of each effort. Spaced so that
// each model covers a difficulty range: Haiku ≲ 28, Sonnet 30-65, Opus 60-78, Fable beyond.
const BASE: Record<Tier, number> = { haiku: 30, sonnet: 60, opus: 78, fable: 92 }
const BONUS: Record<Effort, number> = { low: -8, medium: 0, high: 4, xhigh: 6, max: 7 }
// Cost per token relative to Sonnet = 1, from API prices: Haiku 5.5 $0.10/$0.50, Sonnet 5.5 $2/$10,
// Opus 5.5 $4/$20, Fable 5.2 $8/$40 per million tokens (input/output).
const PRICE: Record<Tier, number> = { haiku: 0.05, sonnet: 1, opus: 2, fable: 4 }
// Tokens spent per effort, relative to high.
const SPEND: Record<Effort, number> = { low: 0.5, medium: 0.75, high: 1, xhigh: 1.5, max: 2.5 }

const MARGIN = 8 // targeted power above the difficulty
const SLACK = 5 // "too low" when power falls below difficulty − SLACK
const RATIO = 2 // "too high" when the setting costs at least 2× the sufficient one…
const MIN_GAIN = 0.5 // …and the savings are worth at least half an average request (no alert for trivial gains)
const JUMP = 20 // largest rise of the retained difficulty for a turn the user had to come back to
// Quality demand (0 to 1): how much a stronger setting improves the result, even when a smaller one can
// complete the task. At 1, the targeted power rises by LIFT points; from KEEN upward, effort low is ruled out.
const LIFT = 40
const KEEN = 0.5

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

export const labelOf = (d: number) => (d < 20 ? 'very simple' : d < 40 ? 'simple' : d < 60 ? 'moderate' : d < 80 ? 'complex' : 'very complex')

const cap = (t: Tier, e: Effort) => BASE[t] + BONUS[e]
const cost = (t: Tier, e: Effort) => PRICE[t] * SPEND[e]
const work = (d: number) => 0.2 + d / 50 // prior volume, in average requests (~1 around d = 40), when no similar history exists
export const powerOf = (t: Tier, e: Effort | null) => cap(t, e ?? 'medium')

/**
 * Cheapest setting whose power exceeds the difficulty by a margin, raised by the quality demand `q`;
 * at equal cost, the most powerful one.
 */
export function best(d: number, q = 0): { tier: Tier; effort: Effort } {
  const top = { tier: 'fable' as Tier, effort: 'max' as Effort } // no combination is enough: the most powerful one
  const all = TIERS.flatMap(tier => EFFORTS.map(effort => ({ tier, effort })))
  const ok = all.filter(c => cap(c.tier, c.effort) >= d + MARGIN + LIFT * q && (q < KEEN || c.effort !== 'low'))
  return ok.sort((a, b) => cost(a.tier, a.effort) - cost(b.tier, b.effort) || cap(b.tier, b.effort) - cap(a.tier, a.effort))[0] ?? top
}

/**
 * `d` and `q` pick the targeted setting; `vol` (expected volume) only says whether the savings deserve an alert.
 * "under": the setting is likely to fail. "thin": it will complete the task, with a less polished result.
 */
export function judge(tier: Tier, effort: Effort | null, d: number, vol = work(d), q = 0) {
  const e = effort ?? 'medium'
  const rec = best(d, q)
  const mine = cost(tier, e)
  const need = cost(rec.tier, rec.effort)
  const power = cap(tier, e)
  const kind: 'ok' | 'over' | 'under' | 'thin' =
    power < d - SLACK ? 'under' : power < d + LIFT * q - SLACK ? 'thin' : mine >= RATIO * need && (mine - need) * vol >= MIN_GAIN ? 'over' : 'ok'
  return { kind, best: rec, saving: kind === 'over' ? Math.min(99, Math.round(100 * (1 - need / mine))) : 0 }
}

/**
 * Difficulty to retain for a turn, from its outcome. The request count plays no part: that is volume.
 * Succeeded: the estimate moves halfway back to the rules (nothing proves a cheaper setting would have failed),
 * without exceeding the power of the setting that was enough. Retried: it rises above the power used, by at
 * most JUMP points, because a retry sometimes comes from a misunderstood request, not from a weak model.
 */
export const outcome = (h: number, d: number, power: number, failed: boolean) =>
  Math.round(failed ? clamp(Math.min(d + JUMP, Math.max(d, power) + SLACK)) : Math.min(power, (h + d) / 2))

/**
 * Quality demand to retain for a turn. `rules`: the rule-based one; `q`: the estimate; `power`: the setting used.
 * The user complained about the result ("too basic", "not detailed enough"): it rises above what that setting
 * offered. Otherwise, on an open-ended task, it moves halfway toward what the setting offered: the choice of
 * model counts, upward and downward. On a closed task (rename, commit), that choice is ignored: a correct
 * result does not get better with a stronger model.
 */
export function taste(rules: number, q: number, d: number, power: number, thin: boolean) {
  const given = clamp((power - d - MARGIN) / LIFT, 0, 1)
  return Math.round(100 * (thin ? Math.min(1, Math.max(q, given) + 0.4) : rules > 0 ? (q + given) / 2 : q)) / 100
}

// The message says the previous result lacks quality without being wrong. Read from the start of the text only.
// French and English wording: prompts are read in both languages.
const THIN = /(?<!\p{L})(?:trop (?:basique|simple|simpliste|g[eé]n[eé]rique|fade|plat|l[eé]ger|court|superficiel|banal|classique)|pas assez (?:d[eé]taill|pouss|soign|abouti|travaill|pro(?!\p{L})|original|d[eé]velopp|approfondi|ambitieu|complet|pr[eé]cis)|manque (?:de |d')(?:d[eé]tails?|profondeur|finition|soin|originalit[eé]|r[eé]flexion|ambition|pr[eé]cision)|(?:beaucoup |bien |encore )?plus (?:d[eé]taill|pouss|soign|abouti|travaill|approfondi|d[eé]velopp|ambitieu|original|premium|complet)|(?:va|aller|allez) (?:beaucoup |encore )?plus loin|peu[xt] mieux faire|b[aâ]cl|amateur|pas (?:tr[eè]s |vraiment )?(?:beau|belle|joli|terrible|convaincant|[aà] la hauteur)|moche|[çc]a (?:ne )?va pas du tout|d[eé]cevant|d[eé][çc]u|too (?:basic|generic|simple|shallow|plain|bland)|not (?:detailed|polished|good|thorough) enough|lacks? (?:detail|depth|polish)|more (?:detail|depth|polish|refined|ambitious|thorough)|go (?:much )?further|do better)/iu
export const isThin = (text: string) => THIN.test(text.trim().slice(0, 200))

// The message comes back to the previous one because it failed. Read from the start of the text only.
const RETRY = /^(?:non|no|nope)(?!\p{L})(?![\s,!.]*(?:merci|thanks|problem|worries|c'est bon|rien))|(?<!\p{L})(?:toujours pas|encore (?:une erreur|cass|faux|le m[eê]me|la m[eê]me)|m[eê]me (?:erreur|probl[eè]me|bug)|c'est (?:faux|pire|cass|pas [çc]a)|ce n'est pas (?:[çc]a|ce que)|pas ce que je|tu (?:as|t'es) (?:cass|oubli|tromp)|t'as (?:cass|oubli)|[çc]a (?:ne )?(?:marche|fonctionne) (?:toujours )?pas|still (?:not|broken|failing|the same)|same (?:error|issue|problem|bug)|you broke|that'?s (?:wrong|not it)|not what i|(?:it|this) (?:still )?doesn'?t work|j'ai (?:une|des|encore une) erreurs?|il y a (?:encore )?(?:un|une|des) (?:bug|erreur|probl[eè]me)|r[eé]essa(?:ie|yez|yer)|(?:ne )?compile (?:toujours |plus )?pas|build (?:failed|fails)|try again)/iu
export const isRetry = (text: string) => RETRY.test(text.trim().slice(0, 160))

/** Samples from before 0.2: `o` was 100·(1 − e^(−requests/18)), so volume. `s` is restored and `o` becomes neutral. */
export const upgrade = (x: Omit<Sample, 's'> & { s?: number }): Sample =>
  x.s != null ? { ...x, s: x.s } : { ...x, o: x.h, s: Math.round(-18 * Math.log(1 - Math.min(x.o, 99) / 100)) }

// (?<!\p{L}) instead of \b, which does not treat é as a letter.
const w = (src: string) => new RegExp(`(?<!\\p{L})(?:${src})`, 'giu')

// [pattern, points, label]. Positive and negative signals often overlap: positive ones are squashed by an exponential.
const SIGNALS: [RegExp, number, string][] = [
  [w(String.raw`impl[eé]ment|cr[eé]e[rsz]?(?!\p{L})|cr[eé]ation|create|construi|build|d[eé]velopp(?:e|es|er|ez)(?!\p{L})|develop(?!er|ment)|from scratch|de z[eé]ro|nouvelle?s? (?:feature|fonctionnalit[eé]|app|application|mode|plugin|syst[eè]me)`), 14, 'building'],
  [w(String.raw`ajout|add (?:a |an |the |new |support)|support(?:e|er) `), 10, 'feature addition'],
  [w(String.raw`refactor|migr(?:e|er|ation|ate)|r[eé][eé]cri|rewrite|restructur|architectur|conce(?:voir|vez|ption)|design`), 16, 'refactoring / architecture'],
  [w(String.raw`audit|s[eé]curit|security|vuln[eé]rab|race condition|concurren|deadlock|fuite m[eé]moire|memory leak|injection|authenti`), 18, 'security / concurrency'],
  [w(String.raw`optimi[sz]|performance|profil|benchmark|latence|latency`), 8, 'performance'],
  [w(String.raw`bug|erreur|error|exception|crash|stack ?trace|ne (?:marche|fonctionne) pas|doesn'?t work|not working|fail|[eé]choue|[eé]chec|r[eé]gression|pourquoi|why`), 12, 'debugging'],
  [w(String.raw`compl[eè]t|exhaustif|thorough|comprehensive|end[- ]to[- ]end|de bout en bout`), 8, 'thoroughness'],
  [w(String.raw`tous les|toutes les|tout le (?:module|projet|code|repo|backend|frontend|syst[eè]me)|toute l'(?:app|application|architecture|base)|partout|chaque|every|all (?:the )?(?:files|tests|modules|callers|projects)|across|l'ensemble|entire|whole`), 8, 'broad scope'],
  [w(String.raw`tests?(?!\p{L})|couverture|coverage`), 4, 'tests'],
  [w(String.raw`analys|compar|[eé]valu|recherch|investigat|diagnos|calcul|algorithm|strat[eé]g|optimal`), 8, 'analysis'],
  [w(String.raw`ultrathink|r[eé]fl[eé]chis|think (?:hard|deep|carefully)|en profondeur|rigoureu|soigneu|fiabilit`), 10, 'rigour requested'],
  [w(String.raw`renomm|rename|typo|faute|traduis|translate|reformat|indent|lint(?!\p{L})|import manquant|commit message|message de commit`), -16, 'micro-edit'],
  [w(String.raw`explique|explain|c'est quoi|what(?:'s| is)|qu'est-ce|r[eé]sume|summari[sz]e|montre|show me|affiche|liste|list (?:the|all)|combien|o[uù] (?:est|se trouve)|where is`), -10, 'reading / question'],
  [w(String.raw`juste|simplement|rapidement|quick|just|simple(?!\p{L})|petit|minor|mineur`), -8, 'light request'],
]

// Open-ended tasks: [pattern, share of quality demand, label]. Shares add up, to at most 1.
const OPEN: [RegExp, number, string][] = [
  [w(String.raw`design|maquette|mockup|interface|ui(?!\p{L})|ux(?!\p{L})|landing|page d'accueil|homepage|visuel|graphi|animation|typograph|palette|couleurs?(?!\p{L})|branding|logo|ic[oô]nes?(?!\p{L})|illustration|mise en page|layout|th[eè]me|esth[eé]ti|identit[eé] visuelle`), 0.6, 'design / interface'],
  [w(String.raw`r[eé]dig|r[eé]daction|[eé]cris (?:un|une|le|la|des|moi)|write (?:a|an|the|me)|article|copywriting|storytelling|slogan|pitch|discours|newsletter|pr[eé]sentation|documentation|readme`), 0.45, 'writing'],
  [w(String.raw`cr[eé]ati|original|innov|brainstorm|id[eé]es?(?!\p{L})|concept(?!ion)|imagine|invente|propose(?:[- ]moi)? (?:des|plusieurs)|naming`), 0.4, 'creativity'],
  [w(String.raw`architectur|strat[eé]g|roadmap|feuille de route|plan d'action|conce(?:voir|vez|ption)|cahier des charges|sp[eé]cifi|mod[eé]lis`), 0.4, 'architecture / strategy'],
  [w(String.raw`soign|premium|haut de gamme|pixel[- ]perfect|d[eé]taill|pouss[eé]|approfondi|niveau pro|professionnel|exigean|exceptionnel|magnifique|beau(?!\p{L})|belle(?!\p{L})|[eé]l[eé]gan|polished|refined|high[- ]end|stunning|beautiful|world[- ]class|best possible|le meilleur|la meilleure`), 0.4, 'quality level requested'],
  [w(String.raw`critique|review|relis|relecture|avis (?:sur|d'expert)|feedback|am[eé]liore|improve`), 0.3, 'review / improvement'],
]

const STOP = new Set('dans pour avec cette cela ainsi aussi faire fais être elle elles nous vous leur mais donc alors tout tous plus très comme that this with from have what when your will into'.split(' '))
const words = (s: string) => [...new Set(s.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(x => x.length >= 4 && !STOP.has(x)))].slice(0, 24)
// "Oui", "Yes, M3", "ok go ahead": the user approves what Claude proposed; those few words do not tell the size of the work.
const AFFIRM = /^(?:oui|ok|okay|go|yes|yep|d'accord|vas-y|vas y|fais[- ]le(?=\s*(?:[,!.]|$))|continue|c'est bon|parfait|top|do it|proceed|lgtm)(?![\p{L}'])/iu

function heuristic(text: string) {
  const reasons: string[] = []
  let up = 0
  let down = 0
  for (const [re, pts, why] of SIGNALS) {
    const hits = new Set(text.match(re)?.map(x => x.toLowerCase())).size // several words of one theme weigh more
    if (!hits) continue
    const score = pts * (1 + 0.4 * Math.min(2, hits - 1))
    if (pts > 0) up += score
    else down -= score
    reasons.push(`${pts > 0 ? '+' : '−'} ${why}`)
  }
  if (/\?\s*$/.test(text) && text.length < 200) {
    down += 6
    reasons.push('− short question')
  }
  const items = (text.match(/^\s*(?:[-*•]|\d+[.)])\s/gm) ?? []).length
  const files = new Set(text.match(/[\w./-]+\.(?:tsx?|jsx?|py|rs|go|java|kt|swift|rb|php|cs|cpp|c|h|md|json|ya?ml|toml|sql|sh|css|html)(?!\p{L})/giu)).size
  const code = /```|\n\s+at \S+ \(|Traceback/.test(text)
  const structure = Math.min(10, items * 2) + Math.min(6, files * 2) + (code ? 5 : 0)
  if (structure) {
    up += structure
    reasons.push('+ list, files or pasted code')
  }
  const length = clamp(6 * Math.log10(text.length / 80), 0, 14)
  if (length >= 4) reasons.push('+ long request')
  // "show", "list"… in a long specification describe the work to do, not a simple read.
  down *= clamp(1.6 - text.length / 500, 0.2, 1)

  let open = 0
  const kinds: string[] = []
  for (const [re, part, why] of OPEN) {
    if (!text.match(re)) continue
    open += part
    kinds.push(why)
  }
  // "rename logo.png", "explain this design", a display bug: a closed task on an open-ended subject stays closed,
  // or nearly. A bug fix has one right answer; a stronger model does not make it better.
  const closed = clamp(1 - down / 20, 0.2, 1) * (reasons.includes('+ debugging') ? 0.5 : 1)
  const rules = Math.round(100 * Math.min(1, open) * closed) / 100
  if (rules >= 0.2) reasons.push(`quality demand: ${kinds.join(', ')}`)
  return { h: clamp(22 + 50 * (1 - Math.exp(-up / 50)) + length - down), rules, reasons }
}

/**
 * The previous turn: its estimated difficulty and quality demand, and the ones to retain if it failed (`fail`,
 * `outcome(…, true)`) or if its result is judged too thin (`rich`, `taste(…, true)`).
 */
export type Prev = { d: number; fail: number; q: number; rich: number }

/**
 * Difficulty (0-100) of a request, its quality demand (0-1) and its expected volume. Difficulty: rules on the
 * text, corrected by the user's average bias (retained − rules, over the last 60), then blended with similar
 * requests from the history (word similarity, at most 5 neighbours, weight up to 70 %). Quality demand and
 * volume are blended the same way; volume compares the neighbours' requests with the recent average. Approvals
 * and retries continue the previous turn: their text does not describe the task, so they are not learned
 * (`words` is empty).
 */
export function estimate(text: string, history: readonly Sample[], prev: Prev | null) {
  const t = text.trim()
  const { h, rules, reasons } = heuristic(t)
  const retry = prev != null && isRetry(t)
  const thin = prev != null && !retry && isThin(t)
  if (!retry && !thin && t.length < 80 && AFFIRM.test(t)) {
    // at least 80 % of the previous turn's difficulty: a slightly generous setting beats a failure
    const d = Math.round(prev ? Math.max(h, prev.d * 0.8) : h)
    const q = Math.max(rules, prev?.q ?? 0)
    return { d, h, q, rules, vol: work(d), words: [] as string[], reasons: ['follow-up to your previous request'] }
  }

  const ws = retry || thin ? [] : words(t)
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
  let q = blend(rules, x => x.q ?? rules)
  if (retry && prev) {
    d = Math.max(d, prev.fail)
    q = Math.max(q, prev.q)
  }
  if (thin && prev) {
    // same task, to be redone better
    d = Math.max(d, prev.d)
    q = Math.max(q, prev.rich)
  }

  if (retry) reasons.push('retry: the previous request failed')
  if (thin) reasons.push('retry: the previous result was judged too thin')
  if (near.length) reasons.push(`${near.length} similar request(s) in your history`)
  if (Math.abs(bias) >= 3) reasons.push(`personal correction ${bias > 0 ? '+' : '−'}${Math.abs(Math.round(bias))}`)
  return { d: Math.round(clamp(d)), h, q: Math.round(100 * clamp(q, 0, 1)) / 100, rules, vol: Math.round(vol * 10) / 10, words: ws, reasons }
}
