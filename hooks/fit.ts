// Pure logic of model-fit: what a request needs (difficulty, quality demand, volume), how likely each setting
// (model × effort) is to meet it, what each would cost, and the verdict. Three sources of evidence: a small model's
// reading of the request (any language), local rules on French and English text (a fallback and a second opinion), and the user's history,
// through a calibration learned from outcomes and through similar past requests.
import type { Effort, Reading, Relation, Sample, Tier } from '../types'

// Reasoning power at effort medium (0-100) of the newest generation of each model, then the bonus or penalty of
// each effort. Anchored on Anthropic's launch benchmarks of Sonnet 5.6 and Opus 5.6 (21 December 2026): at the same
// effort, Sonnet 5.6 reaches the level of Opus 5.5 or beyond (FrontierCode 2.0 at medium: 47 % against 31 %; Artificial
// Analysis index 49 against 45), and Opus 5.6 sits 14 index points above Opus 5.5 at the same price and above Fable 5.2
// on nearly every published benchmark. Fable stays a little higher for what those benchmarks do not measure (writing,
// design). Haiku ≲ 28, Sonnet 5.6 up to ~68, Opus 5.6 up to ~82, Fable beyond.
const BASE: Record<Tier, number> = { haiku: 30, sonnet: 76, opus: 90, fable: 92 }
export const LATEST: Record<Tier, string> = { haiku: '5.5', sonnet: '5.6', opus: '5.6', fable: '5.2' }
const BONUS: Record<Effort, number> = { low: -8, medium: 0, high: 4, xhigh: 6, max: 7 }
// $ per million input tokens: Haiku 5.5 $0.10, Sonnet 5.6 $2, Opus 5.6 $4, Fable 5.2 $8 (unchanged since 5.5). Output
// costs 5×, a cache write 2× (one-hour cache), a cache read READ× the input price: 0.05× on Sonnet and Opus 5.5 and
// later, 0.025× on Fable 5.2, 0.1× on Haiku.
const IN: Record<Tier, number> = { haiku: 0.1, sonnet: 2, opus: 4, fable: 8 }
const READ: Record<Tier, number> = { haiku: 0.1, sonnet: 0.05, opus: 0.05, fable: 0.025 }
// Tokens spent per effort, relative to high.
const SPEND: Record<Effort, number> = { low: 0.5, medium: 0.75, high: 1, xhigh: 1.5, max: 2.5 }
const OUT = 1200 // output tokens of one request at effort high, thinking included
const ADDED = 2000 // tokens one request adds to the context (the prompt, tool results)
export const CONTEXT = 20000 // context of a new session: system prompt and tools

const TAU = 6 // spread of the success curve: a setting 6 points above the need meets it 73 % of the time
const TARGET = 0.8 // the recommended setting meets the request with at least this chance…
const LOW = 0.3 // …and below this one, the current setting is too low
const MARGIN = Math.round(TAU * Math.log(TARGET / (1 - TARGET))) // 8 points: TARGET with no uncertainty
const RATIO = 2 // "too high" when the setting costs at least 2× the sufficient one…
const MIN_GAIN = 1 // …and the savings are worth at least one Sonnet request at effort medium
const JUMP = 20 // largest rise of the retained difficulty for a turn the user had to come back to
// Quality demand (0 to 1): how much a stronger setting improves the result, even when a smaller one can
// complete the task. At 1, the needed power rises by LIFT points; from KEEN upward, effort low is ruled out.
const LIFT = 40
const KEEN = 0.5

// The advisor: a stronger model that the working model consults (the engine's `advisorModel` setting). On a
// substantial request it lifts the current setting part of the way to the advisor's power. The mod never counts
// on it to recommend a weaker model, it only spares a setting a false "too low" alarm.
const ADVISE_LIFT = 0.4 // share of the gap to the advisor's power that the consultations make up
const ADVISE_FROM = 15 // requests under this difficulty are not worth a consultation
const ADVISE_SPAN = 25 // the lift is full from difficulty ADVISE_FROM + ADVISE_SPAN

const TIERS = Object.keys(BASE) as Tier[]
const EFFORTS = Object.keys(BONUS) as Effort[]
type Setting = { tier: Tier; effort: Effort }
const ALL: Setting[] = TIERS.flatMap(tier => EFFORTS.map(effort => ({ tier, effort })))
const clamp = (x: number, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, x))
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((n, x) => n + x, 0) / xs.length : 0)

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

/**
 * Power an older generation lacks against the newest of its tier (BASE): Sonnet 5.5 and Opus 5.5 were rated 60 and 78
 * before the 5.6 models. Only Sonnet and Opus have had a generation that mattered; the others count as current.
 */
export function lagOf(model: string) {
  const m = /(sonnet|opus)-(\d)(?:-(\d{1,2})(?!\d))?/i.exec(model)
  if (!m) return 0
  const v = Number(m[2]) * 10 + Number(m[3] ?? 0)
  return m[1]?.toLowerCase() === 'sonnet' ? (v >= 56 ? 0 : v >= 55 ? 16 : 20) : v >= 56 ? 0 : v >= 55 ? 12 : 16
}
const work = (d: number) => 0.2 + d / 50 // prior volume, in average requests (~1 around d = 40), with no reading
export const powerOf = (t: Tier, e: Effort | null, lag = 0) => cap(t, e ?? 'medium') - lag

/**
 * Estimated cost of a turn in dollars at API prices. Each request reads the context from the cache and writes what
 * it adds; the first request on another model than the current one writes the whole context to that model's cache,
 * which can cost more than the turn itself in a long conversation. A switch is rarely one way: the next request
 * that needs the current model rewrites the whole context again, at that model's price, so a detour counts twice.
 * `context`: the tokens the last request read, 0 before the first one, when no model has a cache to lose yet
 * (and no way back to pay for).
 */
export function turnCost(t: Tier, e: Effort, steps: number, context: number, current: Tier | null) {
  const request = Math.max(CONTEXT, context) * READ[t] + ADDED * 2 + OUT * SPEND[e] * 5
  const detour = t === current || current === null || context === 0 ? 0 : (context + steps * ADDED) * (2 - READ[current]) * IN[current]
  const move = t === current ? 0 : context * (2 - READ[t]) * IN[t]
  return (Math.max(1, steps) * request * IN[t] + move + detour) / 1e6
}

const reach = (d: number) => clamp((d - ADVISE_FROM) / ADVISE_SPAN, 0, 1)

/** Power of a setting with the advisor's help on a request of difficulty `d`: unchanged unless the advisor is stronger. */
function boosted(t: Tier, e: Effort, d: number, advisor: Tier | null, lag = 0) {
  const own = cap(t, e) - lag
  const top = advisor ? cap(advisor, 'medium') : 0
  return top > own ? own + ADVISE_LIFT * (top - own) * reach(d) : own
}

/**
 * Verdict for the current setting, and the cheapest setting that meets the request with a TARGET chance.
 * The chance that a setting of power P meets a need N is σ((P − N) / spread), where spread grows with the
 * uncertainty of the estimate (`sd`): an unsure estimate asks for a wider margin and raises fewer alerts.
 * `d` and `q` set the need; `steps` and `context` only set the costs.
 * "under": the setting is likely to fail. "thin": it will complete the task, with a less polished result.
 * `advisor`: the tier of the advisor model, if one is set: it lifts the current setting, not the settings it is compared to.
 * `lag`: the power the current model lacks against the newest of its tier (lagOf); the settings compared to are the newest.
 */
export function decide(tier: Tier, effort: Effort | null, est: { d: number; q: number; sd: number; steps: number }, context = 0, advisor: Tier | null = null, lag = 0) {
  const e = effort ?? 'medium'
  const spread = Math.hypot(TAU, est.sd)
  const chance = (power: number, need: number) => 1 / (1 + Math.exp(-(power - need) / spread))
  const need = est.d + LIFT * est.q
  const price = (c: Setting) => turnCost(c.tier, c.effort, est.steps, context, tier)
  const fits = ALL.filter(c => chance(cap(c.tier, c.effort), need) >= TARGET && (est.q < KEEN || c.effort !== 'low'))
  const best = fits.sort((a, b) => price(a) - price(b) || cap(b.tier, b.effort) - cap(a.tier, a.effort))[0] ?? { tier: 'fable', effort: 'max' }
  const mineP = boosted(tier, e, est.d, advisor, lag)
  const mine = price({ tier, effort: e })
  const cheap = price(best)
  const unit = turnCost('sonnet', 'medium', 1, context, 'sonnet')
  const kind: 'ok' | 'over' | 'under' | 'thin' =
    chance(mineP, est.d) < LOW ? 'under' : chance(mineP, need) < LOW ? 'thin' : mine >= RATIO * cheap && mine - cheap >= MIN_GAIN * unit ? 'over' : 'ok'
  return { kind, best, saving: kind === 'over' ? Math.min(99, Math.round(100 * (1 - cheap / mine))) : 0, chance: Math.round(100 * chance(mineP, need)), advised: mineP > cap(tier, e) - lag ? advisor : null }
}

/**
 * The user's calibration: needed power = w0 + w1·(a − 50)/25 + w2·(h − 50)/25, with a the reading's difficulty
 * and h the rules'. Learned like an item-response model: a turn passed or was retried at the power of the setting
 * used, P(pass) = GUESS + (1 − GUESS − SLIP)·σ((power − need) / TAU). A pass on a weak setting lowers the need of
 * similar requests; a retry on a strong one raises it, weakly, since some retries come from a misunderstanding.
 * A pass on a strong setting proves little either way. Fitted by Fisher scoring under a prior centred on
 * "the reading counts for 85 %, the rules for 15 %", so a short history barely moves it.
 */
export type Calib = { w: [number, number, number]; n: number; fails: number }
const PRIOR: Calib['w'] = [50, 0.85 * 25, 0.15 * 25]
const PRIOR_SD = [6, 4, 4]
const GUESS = 0.1 // underpowered turns that still pass: the task was easier than it looked, or nobody checked
const SLIP = 0.08 // retries that have nothing to do with power
export const NEUTRAL: Calib = { w: PRIOR, n: 0, fails: 0 }

const feat = (a: number, h: number) => [1, (a - 50) / 25, (h - 50) / 25]
const dot = (w: readonly number[], x: readonly number[]) => w.reduce((n, wk, k) => n + wk * (x[k] ?? 0), 0)
export const needed = (c: Calib, a: number, h: number) => clamp(dot(c.w, feat(a, h)))

/** Solves A·x = b for a small system (Gauss with partial pivoting). */
function solve(A: number[][], b: number[]) {
  const n = b.length
  const m = A.map((row, i) => [...row, b[i] ?? 0])
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r
    ;[m[c], m[p]] = [m[p]!, m[c]!]
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const f = m[r]![c]! / m[c]![c]!
      for (let k = c; k <= n; k++) m[r]![k]! -= f * m[c]![k]!
    }
  }
  return m.map((row, i) => row[n]! / row[i]!)
}

export function calibrate(samples: readonly Sample[]): Calib {
  const data = samples.filter((x): x is Sample & { a: number; p: number } => x.a != null && x.p != null)
  let w = [...PRIOR]
  for (let it = 0; it < 30; it++) {
    const g = w.map((wk, k) => -(wk - PRIOR[k]!) / PRIOR_SD[k]! ** 2)
    const info = PRIOR_SD.map((sd, i) => PRIOR_SD.map((_, j) => (i === j ? 1 / sd ** 2 : 0)))
    for (const s of data) {
      const x = feat(s.a, s.h)
      const sig = 1 / (1 + Math.exp(-(s.p - dot(w, x)) / TAU))
      const P = GUESS + (1 - GUESS - SLIP) * sig
      const dP = (1 - GUESS - SLIP) * sig * (1 - sig)
      const r = s.f === 1 ? -dP / (1 - P) : dP / P // d log-likelihood / dz, where z = (power − need) / TAU
      const fisher = (dP * dP) / (P * (1 - P)) / TAU ** 2
      for (let i = 0; i < 3; i++) {
        g[i]! -= (r * x[i]!) / TAU
        for (let j = 0; j < 3; j++) info[i]![j]! += fisher * x[i]! * x[j]!
      }
    }
    const step = solve(info, g)
    w = w.map((wk, k) => wk + step[k]!)
    if (Math.max(...step.map(Math.abs)) < 1e-3) break
  }
  return { w: w as Calib['w'], n: data.length, fails: data.filter(x => x.f === 1).length }
}

/**
 * Difficulty to retain for a turn, from its outcome, for similar requests later. Passed: the estimate moves halfway
 * back to the prior (nothing proves a cheaper setting would have failed), without exceeding the power of the setting
 * that was enough. Retried: it rises above the power used, by at most JUMP points.
 */
export const outcome = (prior: number, d: number, power: number, failed: boolean) =>
  Math.round(failed ? clamp(Math.min(d + JUMP, Math.max(d, power) + 5)) : Math.min(power, (prior + d) / 2))

/**
 * Quality demand to retain for a turn. The user complained about the result ("too basic", "not detailed enough"):
 * it rises above what the setting used offered. Otherwise, on an open-ended task, it moves halfway toward what the
 * setting offered: the choice of model counts, upward and downward. On a closed task (rename, commit, fix), that
 * choice is ignored: a correct result does not get better with a stronger model.
 */
export function taste(open: boolean, q: number, d: number, power: number, thin: boolean) {
  const given = clamp((power - d - MARGIN) / LIFT, 0, 1)
  return Math.round(100 * (thin ? Math.min(1, Math.max(q, given) + 0.4) : open ? (q + given) / 2 : q)) / 100
}

// The message says the previous result lacks quality without being wrong. Read from the start of the text only.
// These patterns (French and English only) stand in for the reading when the small model is unavailable.
const THIN = /(?<!\p{L})(?:trop (?:basique|simple|simpliste|g[eé]n[eé]rique|fade|plat|l[eé]ger|court|superficiel|banal|classique)|pas assez (?:d[eé]taill|pouss|soign|abouti|travaill|pro(?!\p{L})|original|d[eé]velopp|approfondi|ambitieu|complet|pr[eé]cis)|manque (?:de |d')(?:d[eé]tails?|profondeur|finition|soin|originalit[eé]|r[eé]flexion|ambition|pr[eé]cision)|(?:beaucoup |bien |encore )?plus (?:d[eé]taill|pouss|soign|abouti|travaill|approfondi|d[eé]velopp|ambitieu|original|premium|complet)|(?:va|aller|allez) (?:beaucoup |encore )?plus loin|peu[xt] mieux faire|b[aâ]cl|amateur|pas (?:tr[eè]s |vraiment )?(?:beau|belle|joli|terrible|convaincant|[aà] la hauteur)|moche|[çc]a (?:ne )?va pas du tout|d[eé]cevant|d[eé][çc]u|too (?:basic|generic|simple|simplistic|shallow|plain|bland|flat|thin|short|superficial|ordinary|classic)|not (?:detailed|polished|good|thorough|professional|original|developed|ambitious|complete|precise|deep) enough|lacks? (?:detail|depth|polish|care|originality|thought|ambition|precision)|(?:much |a lot |still |even )?more (?:detail|depth|polish|refined|ambitious|thorough|developed|original|premium|complete)|go (?:much |even )?further|do better|could be (?:much )?better|sloppy|not (?:very |really )?(?:beautiful|pretty|nice|great|convincing|up to par)|not good at all|ugly|disappoint)/iu
export const isThin = (text: string) => THIN.test(text.trim().slice(0, 200))

// The message comes back to the previous one because it failed. Read from the start of the text only.
const RETRY = /^(?:non|no|nope)(?![\p{L}-])(?![\s,!.]*(?:merci|thanks|problem|worries|need|it'?s (?:fine|ok|good)|c'est bon|rien))|(?<!\p{L})(?:toujours pas|encore (?:une erreur|cass|faux|le m[eê]me|la m[eê]me)|m[eê]me (?:erreur|probl[eè]me|bug)|c'est (?:faux|pire|cass|pas [çc]a)|ce n'est pas (?:[çc]a|ce que)|pas ce que je|tu (?:as|t'es) (?:cass|oubli|tromp)|t'as (?:cass|oubli)|[çc]a (?:ne )?(?:marche|fonctionne) (?:toujours )?pas|j'ai (?:une|des|encore une) erreurs?|il y a (?:encore )?(?:un|une|des) (?:bug|erreur|probl[eè]me)|r[eé]essa(?:ie|yez|yer)|(?:ne )?compile (?:toujours |plus )?pas|still (?:not|broken|wrong|failing|the same)|(?:broken|wrong) again|same (?:error|issue|problem|bug)|you (?:broke|forgot)|you(?:'re| are) wrong|(?:that|this)(?:'?s| is) (?:wrong|worse|broken|not it)|not what i|(?:it|this) (?:still )?(?:doesn'?t|does not) work|i (?:have|get|got) (?:an |some |another |still an )?errors?|there(?:'s| is| are) (?:still )?(?:a |an |some )(?:bugs?|errors?|problems?)|(?:still )?(?:doesn'?t|does not|won'?t) compile|build (?:failed|fails)|try again)/iu
export const isRetry = (text: string) => RETRY.test(text.trim().slice(0, 160))

/** Samples from before 0.2: `o` was 100·(1 − e^(−requests/18)), so volume. `s` is restored and `o` becomes neutral. */
export const upgrade = (x: Omit<Sample, 's'> & { s?: number }): Sample =>
  x.s != null ? { ...x, s: x.s } : { ...x, o: x.h, s: Math.round(-18 * Math.log(1 - Math.min(x.o, 99) / 100)) }

// (?<!\p{L}) instead of \b, which does not treat é as a letter.
const w = (src: string) => new RegExp(`(?<!\\p{L})(?:${src})`, 'giu')

// [pattern, points, label]. Positive and negative signals often overlap: positive ones are squashed by an exponential.
const SIGNALS: [RegExp, number, string][] = [
  [w(String.raw`impl[eé]ment|cr[eé]e[rsz]?(?!\p{L})|cr[eé]ation|create|construi|build|d[eé]velopp(?:e|es|er|ez)(?!\p{L})|develop(?!er|ment)|from scratch|de z[eé]ro|nouvelle?s? (?:feature|fonctionnalit[eé]|app|application|mode|plugin|syst[eè]me)|new (?:feature|app|application|mode|plugin|system)`), 14, 'building'],
  [w(String.raw`ajout|add(?:ing)?(?!\p{L})|support(?:e|er) `), 10, 'feature addition'],
  [w(String.raw`refactor|migr(?:e|er|ation|at)|r[eé][eé]cri|rewrite|restructur|architectur|conce(?:voir|vez|ption)|design`), 16, 'refactoring / architecture'],
  [w(String.raw`audit|s[eé]curit|security|vuln[eé]rab|race condition|concurren|deadlock|fuite m[eé]moire|memory leak|injection|authenti`), 18, 'security / concurrency'],
  [w(String.raw`optimi[sz]|performance|profil|benchmark|latence|latency`), 8, 'performance'],
  [w(String.raw`bug|erreur|error|exception|crash|stack ?trace|ne (?:marche|fonctionne) pas|doesn'?t work|not working|fail|[eé]choue|[eé]chec|r[eé]gression|pourquoi|why`), 12, 'debugging'],
  [w(String.raw`compl[eè]t|exhaustif|exhaustive|thorough|comprehensive|end[- ]to[- ]end|de bout en bout`), 8, 'thoroughness'],
  [w(String.raw`tous les|toutes les|tout le (?:module|projet|code|repo|backend|frontend|syst[eè]me)|toute l'(?:app|application|architecture|base)|partout|chaque|each|every|everywhere|all (?:the )?(?:files|tests|modules|callers|projects)|across|l'ensemble|entire|whole`), 8, 'broad scope'],
  [w(String.raw`tests?(?!\p{L})|couverture|coverage`), 4, 'tests'],
  [w(String.raw`analys|analyz|compar|[eé]valu|recherch|research|investigat|diagnos|calcul|algorithm|strat[eé]g|optimal`), 8, 'analysis'],
  [w(String.raw`ultrathink|r[eé]fl[eé]chis|think (?:hard|deep|carefully)|en profondeur|in depth|rigoureu|rigorous|soigneu|careful|fiabilit|reliab`), 10, 'rigour requested'],
  [w(String.raw`renomm|rename|renaming|typo|faute|spelling|traduis|translate|reformat|indent|lint(?!\p{L})|import manquant|missing import|commit message|message de commit`), -16, 'micro-edit'],
  [w(String.raw`explique|explain|c'est quoi|what(?:'s| is)|qu'est-ce|résum|resume(?:z|[- ]moi| (?:ce|cette|le|la|les)(?!\p{L}))|summari[sz]e|montre|show me|affiche|liste(?!\p{L})|list (?:the|all)|combien|how (?:many|much)|o[uù] (?:est|se trouve)|where is`), -10, 'reading / question'],
  [w(String.raw`juste|simplement|rapidement|quick|just|simply|simple(?!\p{L})|petit|small(?!\p{L})|minor|mineur`), -8, 'light request'],
]

// Open-ended tasks: [pattern, share of quality demand, label]. Shares add up, to at most 1.
const OPEN: [RegExp, number, string][] = [
  [w(String.raw`design|maquette|mock-?up|interface|ui(?!\p{L})|ux(?!\p{L})|landing|page d'accueil|home ?page|visuel|visual|graphi(?!fy)|animation|typograph|palette|couleurs?(?!\p{L})|colou?rs?(?!\p{L})|branding|logo|ic[oô]nes?(?!\p{L})|icons?(?!\p{L})|illustration|mise en page|layout|th[eè]me|theme|esth[eé]ti|aesthetic|identit[eé] visuelle`), 0.6, 'design / interface'],
  [w(String.raw`r[eé]dig|r[eé]daction|[eé]cris (?:un|une|le|la|des|moi)|draft (?:a|an|the|me)|write (?:a|an|the|me)|writing|article|copywriting|storytelling|slogan|pitch|discours|speech|newsletter|pr[eé]sentation|documentation|readme`), 0.45, 'writing'],
  [w(String.raw`cr[eé]ati|original|innov|brainstorm|id[eé]es?(?!\p{L})|ideas?(?!\p{L})|concept(?!ion)|imagine|invent(?!or)|propose(?:[- ]moi)? (?:des|plusieurs)|(?:suggest|propose) (?:some|several)|naming`), 0.4, 'creativity'],
  [w(String.raw`architectur|strat[eé]g|roadmap|feuille de route|plan d'action|action plan|conce(?:voir|vez|ption)|cahier des charges|sp[eé]cifications?|sp[eé]cifi(?:er|ez|e(?!\p{L}))|specify|mod[eé]lis|modell?ing`), 0.4, 'architecture / strategy'],
  [w(String.raw`soign|careful|premium|haut de gamme|pixel[- ]perfect|d[eé]taill|detailed|pouss[eé]|approfondi|in[- ]depth|niveau pro|professionn?[ea]l|exigean|demanding|exceptionnel|outstanding|magnifique|gorgeous|beau(?!\p{L})|belle(?!\p{L})|beautiful|[eé]l[eé]gan|polished|refined|high[- ]end|stunning|world[- ]class|best possible|le meilleur|la meilleure|the best`), 0.4, 'quality level requested'],
  [w(String.raw`critique|review|relis|relecture|proofread|avis (?:sur|d'expert)|expert (?:opinion|view)|feedback|am[eé]liore|improve`), 0.3, 'review / improvement'],
]

const STOP = new Set('dans pour avec cette cela ainsi aussi faire fais être elle elles nous vous leur mais donc alors tout tous plus très comme that this with from have what when your will into'.split(' '))
const words = (s: string) => [...new Set(s.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(x => x.length >= 4 && !STOP.has(x)))].slice(0, 16)
// "Oui", "Yes, M3", "ok go ahead": the user approves what Claude proposed; those few words do not tell the size of the work.
const AFFIRM = /^(?:oui|ok|okay|go|yes|yep|sure|agreed|d'accord|vas-y|vas y|fais[- ]le(?=\s*(?:[,!.]|$))|continue|(?:that'?s|sounds) good|c'est bon|parfait|perfect|top(?=\s*(?:[,!.]|$))|do it|proceed|lgtm)(?![\p{L}'])/iu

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
 * The previous turn: its estimated difficulty and quality demand, and the ones to retain if it failed (`fail`) or
 * if its result is judged too thin (`rich`).
 */
export type Prev = { d: number; fail: number; q: number; rich: number }

export type Estimate = {
  /** Difficulty, 0-100. */
  d: number
  /** Difficulty from the rules alone. */
  h: number
  /** Difficulty before similar requests are blended in: the calibrated reading, or the corrected rules. */
  prior: number
  /** Uncertainty of `d`, in points. */
  sd: number
  /** Quality demand, 0-1. */
  q: number
  /** An open-ended task, where a stronger model gives a better result (design, writing, architecture…). */
  open: boolean
  /** Expected model requests. */
  steps: number
  rel: Relation
  words: string[]
  tags: string[]
  reading: Reading | null
  reasons: string[]
}

const jaccard = (mine: ReadonlySet<string>, other: readonly string[] = []) => {
  if (!mine.size || !other.length) return 0
  const common = other.filter(y => mine.has(y)).length
  return common / (mine.size + other.length - common)
}

/**
 * Difficulty (0-100) of a request, its quality demand (0-1) and its expected volume.
 * With a reading: the reading's difficulty and the rules', through the user's calibration. Without one (the small
 * model unavailable): the rules, corrected by the user's average bias over the last 60 requests. Then similar past
 * requests are blended in (shared keywords, English keywords across languages: at most 5 neighbours, weight up to
 * 70 %). A retry or a complaint about quality continues the previous turn: its text does not describe a task, so it
 * is not learned (`words` and `tags` are empty).
 */
export function estimate(text: string, reading: Reading | null, history: readonly Sample[], prev: Prev | null, calib: Calib = NEUTRAL): Estimate {
  const t = text.trim()
  const { h, rules, reasons } = heuristic(t)
  const said: Relation = reading?.r ?? (isRetry(t) ? 'retry' : isThin(t) ? 'polish' : t.length < 80 && AFFIRM.test(t) ? 'continue' : 'new')
  const rel: Relation = !prev && (said === 'retry' || said === 'polish') ? 'new' : said // nothing to come back to
  const recent = history.slice(-60)
  const avg = mean(recent.map(x => x.s)) || 3

  if (!reading && rel === 'continue') {
    // "ok", "Yes, M3": at least 80 % of the previous turn's difficulty, since these words do not tell the size of the work
    const d = Math.round(prev ? Math.max(h, prev.d * 0.8) : h)
    const q = Math.max(rules, prev?.q ?? 0)
    return { d, h, prior: d, sd: 10, q, open: q >= 0.4, steps: avg * work(d), rel, words: [], tags: [], reading, reasons: ['follow-up to your previous request'] }
  }

  const fresh = rel !== 'retry' && rel !== 'polish'
  const ws = fresh ? words(t) : []
  const tags = fresh ? (reading?.t ?? []) : []
  let prior: number
  let sd: number
  if (reading) {
    prior = needed(calib, reading.d, h)
    sd = 4 + 8 * (1 - reading.c)
    reasons.unshift(`reading: difficulty ${reading.d}, quality demand ${reading.q}, ${reading.v} request(s), ${reading.r}, confidence ${Math.round(reading.c * 100)} %`)
    if (Math.abs(prior - reading.d) >= 3) reasons.push(`personal calibration ${prior > reading.d ? '+' : '−'}${Math.abs(Math.round(prior - reading.d))}`)
  } else {
    const bias = recent.length ? (mean(recent.map(x => x.o - x.h)) * recent.length) / (recent.length + 15) : 0
    prior = clamp(h + clamp(bias, -15, 15))
    sd = 10
    if (Math.abs(bias) >= 3) reasons.push(`personal correction ${bias > 0 ? '+' : '−'}${Math.abs(Math.round(bias))}`)
  }

  const mw = new Set(ws)
  const mt = new Set(tags)
  const near = history
    .map(x => ({ x, sim: Math.max(jaccard(mw, x.w), jaccard(mt, x.t)) }))
    .filter(n => n.sim >= 0.2)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, 5)
  const mass = near.reduce((n, x) => n + x.sim, 0)
  const weight = Math.min(0.7, mass / 1.5)
  const blend = (base: number, of: (x: Sample) => number) =>
    mass ? (1 - weight) * base + weight * (near.reduce((n, { x, sim }) => n + sim * of(x), 0) / mass) : base

  let d = blend(prior, x => x.o)
  sd *= 1 - 0.4 * weight
  // the reading's request count, corrected by how far off it has been for this user
  const counted = history.filter((x): x is Sample & { av: number } => x.av != null && x.s > 0).slice(-200)
  const drift = counted.length ? (mean(counted.map(x => Math.log(x.s / x.av))) * counted.length) / (counted.length + 10) : 0
  const steps = blend(reading ? reading.v * Math.exp(clamp(drift, -1.5, 1.5)) : avg * work(d), x => x.s)
  const qPrior = reading ? 0.7 * reading.q + 0.3 * rules : rules
  let q = blend(qPrior, x => x.q ?? qPrior)
  if (rel === 'retry' && prev) {
    d = Math.max(d, prev.fail)
    q = Math.max(q, prev.q)
    reasons.push('retry: the previous request failed')
  }
  if (rel === 'polish' && prev) {
    // same task, to be redone better
    d = Math.max(d, prev.d)
    q = Math.max(q, prev.rich)
    reasons.push('retry: the previous result was judged too thin')
  }
  if (near.length) reasons.push(`${near.length} similar request(s) in your history`)
  return {
    d: Math.round(clamp(d)),
    h,
    prior,
    sd: Math.round(sd * 10) / 10,
    q: Math.round(100 * clamp(q, 0, 1)) / 100,
    open: qPrior >= 0.4,
    steps: Math.round(steps * 10) / 10,
    rel,
    words: ws,
    tags,
    reading,
    reasons,
  }
}

/** A request worth learning: its text or its reading describes a task. */
export const isLearned = (est: Estimate) => est.words.length >= 2 || est.tags.length >= 2

/** What is kept of a turn that passed: keywords, the three estimates, the setting used and the outcome. */
export function sampleOf(id: string, est: Estimate, power: number, steps: number, at?: number): Sample {
  const r = est.reading
  return {
    id,
    w: est.words,
    ...(est.tags.length ? { t: est.tags } : {}),
    h: est.h,
    ...(r ? { a: r.d, aq: r.q, av: r.v } : {}),
    p: power,
    f: 0,
    o: outcome(est.prior, est.d, power, false),
    s: steps,
    q: taste(est.open, est.q, est.d, power, false),
    ...(at != null ? { at } : {}),
  }
}

export const prevOf = (est: Estimate, power: number): Prev => ({
  d: est.d,
  fail: outcome(est.prior, est.d, power, true),
  q: est.q,
  rich: taste(est.open, est.q, est.d, power, true),
})

/** The correction a message brings to the turn before it: failed, or judged too thin. */
export const amendOf = (rel: Relation, prev: Prev): Partial<Sample> | null =>
  rel === 'retry' ? { o: prev.fail, f: 1 } : rel === 'polish' ? { q: prev.rich, f: 2 } : null
