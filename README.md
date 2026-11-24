# model-fit

Un mod pour Claude Code qui, avant chaque demande, estime sa difficulté et te dit si le modèle et l'effort sélectionnés lui conviennent. S'ils sont trop élevés, tu brûles tes limites pour rien; s'ils sont trop faibles, tu risques une réponse bâclée et des allers-retours.

> **In short (EN):** before each prompt, model-fit scores how hard the request is (0–100), learns from how your past requests actually went, and tells you whether your current model × effort is overkill (wasting your usage limits) or too weak, with the cheapest setting that should do. UI text is in French.

## Ce que tu vois

Une ligne au-dessus du prompt, mise à jour juste avant que Claude commence à répondre:

```
Opus 5.5 · xhigh   difficulté 8/100 (très simple)   ▼ trop élevé → Haiku · low (≈ −99 % de limites)
Sonnet 5.5 · medium  difficulté 41/100 (moyenne)    ✓ cohérent
Haiku 5.5 · low    difficulté 70/100 (complexe)     ▲ insuffisant → Opus · medium
```

- En cas de verdict « trop élevé » ou « insuffisant », une notification s'affiche aussi.
- `/fit` détaille la dernière analyse: signaux repérés, verdict, nombre de demandes apprises.
- `/fit off` coupe le mode, `/fit on` le remet.

Le mod ne change jamais le modèle ni l'effort à ta place: il te dit quoi choisir, tu ajustes avec `/model` et `/effort`.

## Installation

Dans une session Claude Code ouverte dans un terminal:

```
/plugin install model-fit --marketplace louislgtpro/model-fit
```

Réponds `y` pour ajouter le marketplace, puis choisis une portée (la portée utilisateur, proposée en premier, active le mod dans toutes tes sessions).

Depuis un shell:

```
claude plugin install model-fit --marketplace louislgtpro/model-fit
```

Dans l'application de bureau, où `/plugin` ne fonctionne pas: clique sur + à côté du champ de saisie, puis Plugins, Add marketplace avec `louislgtpro/model-fit`, puis Add plugin.

Tant que le dépôt est privé, l'installation ne marche que pour les personnes qui ont accès au dépôt sur GitHub et dont la machine a déjà un identifiant git pour github.com (une clé SSH, ou `gh auth login` puis `gh auth setup-git`): l'installation n'en demande jamais.

## Comment il décide

1. **Difficulté (0 à 100).** Des règles lisent ta demande, en français comme en anglais: construction ou ajout de fonctionnalité, refonte, débogage, sécurité, performance, portée large, exhaustivité, rigueur demandée, listes, fichiers cités, code collé, longueur. D'autres signaux font baisser le score: renommage, traduction, message de commit, simple question, « juste », « rapidement ». Un « ok » ou « vas-y » reprend 80 % de la difficulté du tour précédent.
2. **Apprentissage.** À la fin de chaque tour, le mod mesure la difficulté réelle (nombre de requêtes modèle, donc d'allers-retours d'outils) et la garde. Cet historique corrige le biais moyen des règles pour toi, et les demandes ressemblantes (mots en commun) pèsent jusqu'à 70 % de l'estimation. Il est partagé entre tous tes projets.
3. **Réglage le moins cher qui suffit.** Parmi les 20 combinaisons modèle × effort, le mod garde la moins coûteuse dont la puissance dépasse la difficulté d'une marge de 8 points.
4. **Verdict.**
   - « Insuffisant » quand la puissance du réglage actuel passe 5 points sous la difficulté.
   - « Trop élevé » quand il coûte au moins 2 fois plus que le réglage suffisant et que l'économie dépasse une demi-demande moyenne: pas d'alerte pour des broutilles.
   - Sinon, « cohérent ».

Les tables de départ, en tête de [`hooks/fit.ts`](hooks/fit.ts):

| | Haiku | Sonnet | Opus | Fable |
|---|---|---|---|---|
| Puissance à effort medium | 30 | 60 | 78 | 92 |
| Coût par jeton (Sonnet = 1) | 0,05 | 1 | 2 | 4 |

| Effort | low | medium | high | xhigh | max |
|---|---|---|---|---|---|
| Bonus de puissance | −8 | 0 | +4 | +6 | +7 |
| Jetons dépensés (high = 1) | 0,5 | 0,75 | 1 | 1,5 | 2,5 |

Les coûts suivent les prix de l'API (Haiku 5.5 à 0,10 $, Sonnet 5.5 à 2 $, Opus 5.5 à 4 $, Fable 5.2 à 8 $ par million de jetons en entrée). Puissances et dépense par effort sont des estimations de départ, à ajuster dans ce fichier.

## Données et confidentialité

- Tout reste sur ta machine: le mod ne fait aucun appel réseau ni aucun appel à un modèle.
- Par demande, il garde au plus 24 mots-clés (mots de 4 lettres ou plus, hors mots courants) et deux nombres, jamais le texte complet. Seules les 400 dernières demandes sont conservées.
- Ces données sont dans le stockage propre au mod, un fichier JSON du dossier de configuration de Claude Code. Désinstaller le mod arrête la collecte; `/fit off` suspend l'analyse.

## Limites connues

- Ton abonnement ne décompte pas forcément tes limites au prorata des prix de l'API: le pourcentage économisé est un ordre de grandeur.
- Rien ne signale qu'une réponse était mauvaise. Le mod apprend combien de travail une demande a demandé, pas si le modèle a été à la hauteur.
- Les lignes qui commencent par `/` (commandes, skills) ne sont pas analysées.
- Après un `/model` ou un `/effort`, la ligne affichée reste l'ancienne jusqu'à ta demande suivante.

## Développement

```
claude plugin validate .
claude plugin test .
```

- `hooks/fit.ts`: le calcul, sans dépendance au moteur.
- `hooks/register.tsx`: le branchement sur Claude Code (analyse au début du tour, apprentissage à la fin, ligne au-dessus du prompt, `/fit`).
- `types/index.d.ts`: les types partagés et le contrat d'état du mod.
- `hooks/*.test.ts(x)`: tests du calcul et d'un tour complet simulé.

Testé avec Claude Code 2.1.330.

## Licence

[MIT](LICENSE)
