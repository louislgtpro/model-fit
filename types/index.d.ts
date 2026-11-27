export type Tier = 'haiku' | 'sonnet' | 'opus' | 'fable'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * A past request. h: difficulty from the rules alone. o: difficulty retained from the outcome of the turn
 * (succeeded, or retried by the next prompt). s: number of model requests in the turn, its volume of work.
 * q: retained quality demand (0 to 1), absent from samples stored before 0.3.
 * id: the turn, to correct o or q when the next prompt comes back to it.
 */
export type Sample = { id?: string; w: string[]; h: number; o: number; s: number; q?: number }

export type Fit = {
  model: string
  /** null = effort not reported by the engine (auto mode, or a model without effort). */
  effort: Effort | null
  /** Estimated difficulty of the request, 0 to 100. Picks the model. */
  d: number
  /** Expected volume of work, in average requests. Only sizes the savings. */
  vol: number
  /** Quality demand, 0 to 1: raises the targeted setting for open-ended tasks (design, writing…). */
  q: number
  /** thin: the setting will complete the task, with a less polished result. */
  kind: 'ok' | 'over' | 'under' | 'thin'
  /** Targeted setting: the cheapest one that meets the difficulty and the quality demand, e.g. "Sonnet · low". */
  best: string
  /** % of limits saved by following `best`; 0 unless kind = 'over'. */
  saving: number
  reasons: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'model-fit': { last: Fit | null }
  }
}
