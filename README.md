# model-fit

A Claude Code mod that checks, before each prompt, whether the model and effort you have selected fit the request. It estimates how hard the request is and how much a stronger model would improve the result, then tells you when your setting is too high (you burn usage limits for nothing) or too low (you risk a failed or shallow answer).

## What you see

A line above the prompt, updated just before Claude starts answering:

```
Opus 5.5 · xhigh   difficulty 8/100 (very simple)   ▼ too high → Haiku · low (≈ −99 % of limits)
Sonnet 5.5 · medium  difficulty 41/100 (moderate)   ✓ consistent
Haiku 5.5 · low    difficulty 70/100 (complex)      ▲ too low → Opus · medium
Sonnet 5.5 · medium  difficulty 37/100 (simple) · very high quality demand   ▲ less polished result → Fable · medium
```

Requests are read in both English and French.

- When the verdict is "too high", "too low" or "less polished result", a notification also appears.
- `/fit` shows details of the last analysis: detected signals, quality demand, expected volume, verdict, and how many requests have been learned.
- `/fit off` turns the mod off, `/fit on` turns it back on.
- `/fit learn` replays the learning step over your past sessions. It also runs automatically on first start and after an update that changes the rules.

The mod never changes your model or effort for you. It tells you what to pick, and you adjust with `/model` and `/effort`.

## Installation

In a Claude Code session opened in a terminal:

```
/plugin install model-fit --marketplace louislgtpro/model-fit
```

Answer `y` to add the marketplace, then choose a scope. The user scope, offered first, enables the mod in all your sessions.

From a shell:

```
claude plugin install model-fit --marketplace louislgtpro/model-fit
```

In the desktop app, where `/plugin` does not work: click + next to the input field, then Plugins, then Add marketplace with `louislgtpro/model-fit`, then Add plugin.

While the repository is private, installation only works for people who have access to the repository on GitHub and whose machine already has git credentials for github.com (an SSH key, or `gh auth login` followed by `gh auth setup-git`). Installation never asks for them.

## How it decides

1. **Difficulty (0 to 100).** Rules read your request, in French and in English: building or adding a feature, refactoring, debugging, security, performance, broad scope, thoroughness, requested rigour, lists, cited files, pasted code, length. Other signals lower the score: renaming, translation, commit messages, a simple question, words like "just" or "quickly". A short approval ("ok", "go ahead", "Yes, M3") is worth at least 80 % of the previous turn's difficulty, because those few words do not describe the size of the work they trigger.
2. **Quality demand (0 to 1).** A smaller model can complete an open-ended task and still deliver a less polished result, with less thought put into the details. Rules detect such tasks: design and interface work, writing, creative work, architecture and strategy, reviews, and explicit wording such as "polished", "premium" or "detailed". Closed tasks (renaming, committing, fixing a bug) have one right answer and get no quality demand, even on a visual subject. At full demand, the targeted power rises by 40 points, and from 0.5 upward the `low` effort is ruled out.
3. **Learning, on three separate measures.** The number of model requests in a turn measures its volume, not the reasoning it needs. A long but mechanical task should therefore never push you toward a stronger model.
   - **Difficulty, from the outcome of the turn.** If your next message comes back to the turn (for example "still broken", "that's wrong", "same error", "I get an error…", "try again", "No, …"), the retained difficulty rises above the power of the setting that was used, by at most 20 points. The follow-up itself is estimated at least at that level. Otherwise, the retained difficulty moves back toward the rule-based estimate, without exceeding the power of the setting that was enough.
   - **Quality demand, from your complaints and from the model you choose.** If your next message says the result lacks quality (for example "too basic", "not detailed enough", "go further"), the retained demand rises above what the setting used could offer, and the follow-up is estimated at that level. Otherwise, on open-ended tasks only, the retained demand moves halfway toward what your setting offered: using a strong model for design work raises it, being satisfied with a modest one lowers it. On closed tasks your choice of model is ignored, because that is where limits are wasted.
   - **Volume, from the number of model requests in the turn** (tool round-trips). It is only used to size the savings.
   - From this data, the mod corrects the average bias of the rules for you. Similar requests (shared words) weigh up to 70 % of the difficulty, quality demand and volume estimates.
   - On first start, the mod replays all your past Claude Code sessions, across every project, from the local transcripts. The model, effort and request count of each turn are read from them. After that, it learns from every turn as it happens, in all your projects, including new ones.
4. **Cheapest setting that is enough.** Among the 20 model × effort combinations, the mod keeps the cheapest one whose power exceeds the difficulty by a margin of 8 points, plus the lift from the quality demand.
5. **Verdict.**
   - "Too low" when the power of your current setting falls 5 points below the difficulty: the answer is likely to fail.
   - "Less polished result" when the setting can do the task but falls short of the difficulty raised by the quality demand.
   - "Too high" when it costs at least twice as much as the sufficient setting and the savings, multiplied by the expected volume, exceed half an average request. No alert for trivial gains, but an easy and long task can trigger one.
   - Otherwise, "consistent".

The starting tables sit at the top of [`hooks/fit.ts`](hooks/fit.ts):

| | Haiku | Sonnet | Opus | Fable |
|---|---|---|---|---|
| Power at effort medium | 30 | 60 | 78 | 92 |
| Cost per token (Sonnet = 1) | 0.05 | 1 | 2 | 4 |

| Effort | low | medium | high | xhigh | max |
|---|---|---|---|---|---|
| Power bonus | −8 | 0 | +4 | +6 | +7 |
| Tokens spent (high = 1) | 0.5 | 0.75 | 1 | 1.5 | 2.5 |

Costs follow API list prices (Haiku 5.5 at $0.10, Sonnet 5.5 at $2, Opus 5.5 at $4, Fable 5.2 at $8 per million input tokens). Power values and per-effort spend are starting estimates, meant to be tuned in this file.

## Data and privacy

- Everything stays on your machine. The mod makes no network calls and no model calls.
- On first start, and on each `/fit learn`, it reads your session transcripts in the background, from the `projects` folder of the Claude Code configuration directory. It only decodes your requests and the headers of the responses (model, effort), never tool results.
- Per request, it keeps at most 24 keywords (words of 4 letters or more, excluding common words), four numbers, and the turn identifier. It never keeps the full text. It keeps at most 2,000 requests recovered from past sessions and 2,000 learned since.
- The data lives in the mod's own storage, a JSON file in the Claude Code configuration directory. Uninstalling the mod stops collection; `/fit off` suspends the analysis and live learning.

## Known limits

- Your subscription does not necessarily count usage in proportion to API prices, so the percentage of savings is an order of magnitude, not an exact figure.
- A failed answer is only detected if you come back to it in your next message with words such as "still broken", "that's wrong" or "I get an error". A follow-up can also come from a misunderstood request rather than from a model that is too weak. The mod still counts it as a failure, hence the 20-point cap on the increase.
- Quality demand is inferred, not measured: nothing compares the answers of two models. The mod relies on the kind of task, on your complaints, and on the model you chose, so a habit of always using the strongest model raises the demand it learns for open-ended tasks.
- A successful turn does not prove that a cheaper setting would have been enough. Without a failure, the retained difficulty therefore moves back toward the rules instead of dropping lower.
- Lines starting with `/` (commands, skills) are not analysed.
- After a `/model` or `/effort` change, the displayed line keeps the old setting until your next prompt.

## Development

```
claude plugin validate .
claude plugin test .
```

- `hooks/fit.ts`: the calculation, with no dependency on the engine.
- `hooks/learn.ts`: reading transcripts and replaying past sessions.
- `hooks/register.tsx`: the wiring into Claude Code (analysis at the start of a turn, learning at the end, background import, the line above the prompt, `/fit`).
- `types/index.d.ts`: shared types and the mod's state contract.
- `hooks/*.test.ts(x)`: tests for the calculation, the import, and two simulated turns (including a follow-up).

Tested with Claude Code 2.1.330.

## License

[MIT](LICENSE)
