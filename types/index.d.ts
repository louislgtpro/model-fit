export type Tier = 'haiku' | 'sonnet' | 'opus' | 'fable'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * Une demande passée. h: difficulté selon les règles seules. o: difficulté retenue d'après l'issue du tour
 * (réussi, ou repris par ta demande suivante). s: nombre de requêtes modèle du tour, son volume de travail.
 * id: le tour, pour corriger o quand ta demande suivante le reprend.
 */
export type Sample = { id?: string; w: string[]; h: number; o: number; s: number }

export type Fit = {
  model: string
  /** null = effort non communiqué par le moteur (mode auto, ou modèle sans effort). */
  effort: Effort | null
  /** Difficulté estimée de la demande, 0 à 100. Choisit le modèle. */
  d: number
  /** Volume de travail attendu, en demandes moyennes. Chiffre seulement l'économie. */
  vol: number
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
