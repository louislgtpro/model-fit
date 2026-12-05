export type Tier = 'haiku' | 'sonnet' | 'opus' | 'fable'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** How a message relates to the previous turn: a new task, a go-ahead, a report that it failed, a complaint about its quality. */
export type Relation = 'new' | 'continue' | 'retry' | 'polish'

/**
 * What the small model understood of a request, in any language. d: difficulty (0-100). q: quality demand (0-1).
 * v: expected model requests. r: relation to the previous turn. c: confidence (0-1). t: English keywords.
 */
export type Reading = { d: number; q: number; v: number; r: Relation; c: number; t: string[]; task?: string }

/**
 * A past request. w: its own keywords. t: English keywords from the reading (matches across languages).
 * h: difficulty from the rules. a, aq, av: difficulty, quality demand and requests from the reading.
 * p: power of the setting used. f: outcome, 0 fine, 1 retried (failed), 2 judged too thin.
 * o: difficulty retained from the outcome. s: model requests in the turn. q: retained quality demand.
 * at: when it was learned live (samples recovered from transcripts have none).
 * id: the turn, to correct o, q and f when the next prompt comes back to it.
 */
export type Sample = {
  id?: string
  w: string[]
  t?: string[]
  h: number
  a?: number
  aq?: number
  av?: number
  p?: number
  f?: 0 | 1 | 2
  o: number
  s: number
  q?: number
  at?: number
}

export type Fit = {
  model: string
  /** null = effort not reported by the engine (auto mode, or a model without effort). */
  effort: Effort | null
  /** Estimated difficulty of the request, 0 to 100. Picks the model. */
  d: number
  /** Expected model requests in the turn. Only sizes the cost. */
  steps: number
  /** Quality demand, 0 to 1: raises the targeted setting for open-ended tasks (design, writing…). */
  q: number
  /** thin: the setting will complete the task, with a less polished result. */
  kind: 'ok' | 'over' | 'under' | 'thin'
  /** Targeted setting: the cheapest one that meets the difficulty and the quality demand, e.g. "Sonnet · low". */
  best: string
  /** % of limits saved by following `best`; 0 unless kind = 'over'. */
  saving: number
  /** Estimated chance (%) that the current setting meets the request, quality demand included. */
  chance: number
  /** The advisor model (e.g. "Fable") whose help lifted the current setting on this request; absent when none did. */
  advisor?: string
  /** What the small model understood of the request, in English; absent when the local rules estimated it alone. */
  task?: string
  /** The request was held before reaching Claude. */
  held?: boolean
  reasons: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'model-fit': { last: Fit | null }
  }
}
