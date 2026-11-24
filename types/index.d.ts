export type Tier = 'haiku' | 'sonnet' | 'opus' | 'fable'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** Une demande passée: mots-clés, difficulté prédite par les règles seules (h), difficulté réellement observée (o). */
export type Sample = { w: string[]; h: number; o: number }

export type Fit = {
  model: string
  /** null = effort non communiqué par le moteur (mode auto, ou modèle sans effort). */
  effort: Effort | null
  /** Difficulté estimée de la demande, 0 à 100. */
  d: number
  kind: 'ok' | 'over' | 'under'
  /** Réglage le moins cher qui suffit, ex. « Sonnet · low ». */
  best: string
  /** % de limites économisé en suivant `best`; 0 sauf si kind = 'over'. */
  saving: number
  reasons: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'model-fit': { last: Fit | null }
  }
}
