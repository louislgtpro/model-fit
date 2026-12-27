# model-fit

A Claude Code mod that checks every prompt before it reaches Claude. A small model reads the request in context, in any language, and the mod works out the cheapest model and effort that will handle it well. When the setting you selected does not fit, the request is held before Claude starts working on it, with the setting to use instead.

A setting can fail to fit in three ways:

- **Too high:** you burn usage limits for nothing.
- **Too low:** the answer is likely to fail.
- **Less polished:** the setting can do the task, but a stronger model would give a better result.

## What you see

When the setting does not fit, the request is held and a message explains why:

```
model-fit held this request before it reached Claude. Opus 5.6 · xhigh is more than this request needs
(difficulty 8/100, very simple): Haiku · low would do it for about 98 % less of your limits.
Switch with /model haiku and /effort low, then send it with /fit send. /fit send alone sends it unchanged.
```

- `/fit send` sends the held request, with whatever setting is now selected.
- Your text also comes back in the prompt box (as a suggestion: press Tab), so submitting it again unchanged sends it as is.
- A request is held once: the second time, it always goes through.

A line above the prompt shows the last analysis:

```
Opus 5.6 · xhigh   difficulty 8/100 (very simple)   ⏸ held · ▼ too high → Haiku · low (≈ −98 % of limits)
Sonnet 5.6 · medium  difficulty 41/100 (moderate)   ✓ consistent
Haiku 5.5 · low    difficulty 70/100 (complex)      ▲ too low → Sonnet · high
Sonnet 5.5 · medium  difficulty 37/100 (simple) · very high quality demand   ▲ less polished result → Sonnet 5.6 · xhigh
```

Commands:

- `/fit` shows the details of the last analysis: what the small model understood, the estimated difficulty, the quality demand and the expected number of model requests, the chance that the current setting meets the request, the verdict, and the state of your personal calibration.
- `/fit off` turns the mod off, and `/fit on` turns it back on.
- `/fit learn` replays the learning over your past sessions. It also runs automatically on first start and after an update that changes the rules.

Only prompts you type are checked. The mod ignores notifications, messages from other sessions, scheduled tasks, slash commands and prompts typed while Claude is working, and it never holds anything in a non-interactive run (`claude -p`).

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

## How it decides

The mod combines three sources: a small model that understands the request, local rules, and your own history.

### 1. Reading the request

Before the request is sent, Claude Haiku 5.5 (effort low) reads it together with your previous prompt and the end of Claude's last reply. Haiku costs about 1/40 of an Opus request. It returns:

- **Difficulty (0 to 100):** the reasoning power a correct and complete result needs, on a scale anchored by examples (renaming is trivial, a bug with a clear error is moderate, a subtle concurrency bug is hard).
- **Quality demand (0 to 1):** how much a stronger model would improve a result that a smaller one can already produce. It is high for design, interfaces, writing, architecture and creative work, and zero for closed tasks with one right answer (fixing a bug, renaming, committing).
- **Expected model requests:** how many tool round trips the turn will likely take.
- **The relation to the previous turn:**
  - a new task;
  - a go-ahead ("yes, do M3"), rated as the work it approves;
  - a report that the previous answer failed;
  - a complaint that its result lacks quality.
- **A confidence**, and a few English keywords that let requests in different languages match each other.

The request is never truncated in the middle. A very long one keeps its start and its end. If Haiku does not answer within 8 seconds, or is unavailable, the local rules take over.

### 2. Local rules

Rules on the text (French and English) give a second opinion and the fallback. They look at:

- what the request asks for: building, refactoring, debugging, security, performance, a broad scope, a request for rigour;
- its shape: lists, cited files, pasted code, length.

Other signals lower the score: renaming, translation, simple questions.

### 3. Personal calibration

Your history teaches the mod how much power your requests really need. Each past turn records three things:

- what the reading and the rules said;
- the power of the setting that was used;
- whether your next message came back to it because it failed.

From these, the mod fits an item-response model, the same family of models used to calibrate exam questions. A setting of power P meets a request that needs N with probability σ((P − N) / 6), with a floor and a ceiling for outcomes that have nothing to do with power. N is a weighted sum of the reading's difficulty and the rules', and the weights are learned:

- A turn that passed on a weak setting lowers the need of similar requests.
- A retry on a strong setting raises it, but only weakly, since a retry can also come from a misunderstood request.
- A turn that passed on a strong setting proves little either way.

The fit starts from "the reading counts for 85 %, the rules for 15 %". A short history barely moves it. The more often you use smaller settings, the more it learns about what they can handle.

### 4. Similar requests

Up to five past requests that share keywords with the new one weigh up to 70 % of its difficulty, quality demand and expected volume. The reading's English keywords make a request in French match one in Spanish.

Past turns keep what was learned from their outcome:

- **Difficulty:** it rises after a retry, by at most 20 points, and never exceeds the power of a setting that was enough.
- **Quality demand:** it rises after a complaint. Otherwise, on open-ended tasks only, it moves halfway toward what your chosen setting offered. Your choice of model counts there, and only there.

### 5. Chance of success and cost

For each of the 20 model × effort combinations, the mod computes:

- **the chance that it meets the request.** The quality demand raises the need by up to 40 points. The less certain the estimate (a low confidence, no similar requests), the wider the margin.
- **the cost of the turn at API prices,** prompt cache included.

The prompt cache matters. In a long conversation, the first request on a different model rewrites the whole context into that model's cache, and the next request that needs your current model rewrites it again. A detour to a cheaper model therefore pays twice, there and back, and for a short turn it costs more than staying put. The mod then recommends lowering the effort instead, which keeps the cache. It only suggests another model when a long turn on a short context makes the detour worth it. At the start of a session, no cache is lost yet and no way back is charged.

The recommended setting is the cheapest one with at least an 80 % chance of meeting the request.

### 6. Verdict

- **Too low:** the current setting has less than a 30 % chance of handling the difficulty.
- **Less polished result:** it can handle the difficulty, but has less than a 30 % chance of meeting the quality demand.
- **Too high:** it costs at least twice as much as the recommended setting, and the savings exceed one Sonnet request.
- Otherwise, **consistent**.

Any verdict other than consistent holds the request.

**The advisor.** If you set an advisor model (the `advisorModel` setting of Claude Code), the working model consults a stronger one on substantial requests. The mod reads that setting before each verdict. On a request of difficulty 15 or more, it counts the advisor as lifting your current setting by up to 40 % of the gap to the advisor's power, so Sonnet with a Fable advisor is no longer called too low for a request that Sonnet alone could not handle. `/fit` says when the advisor was counted. The mod never counts on the advisor to recommend a weaker model, so it adds no "too high" verdicts.

The starting tables sit at the top of [`hooks/fit.ts`](hooks/fit.ts):

| | Haiku 5.5 | Sonnet 5.6 | Opus 5.6 | Fable 5.2 |
|---|---|---|---|---|
| Power at effort medium | 30 | 76 | 90 | 92 |
| Input price, $ per million tokens | 0.10 | 2 | 4 | 8 |
| Cache read, share of the input price | 0.1 | 0.05 | 0.05 | 0.025 |

| Effort | low | medium | high | xhigh | max |
|---|---|---|---|---|---|
| Power bonus | −8 | 0 | +4 | +6 | +7 |
| Tokens spent (high = 1) | 0.5 | 0.75 | 1 | 1.5 | 2.5 |

Costs follow API list prices: output at 5× input, cache reads as in the table, cache writes at 2× (one-hour cache). Power values and per-effort spend are starting estimates, meant to be tuned in this file.

**Model generations.** The table gives the newest generation of each model. Sonnet 5.6 and Opus 5.6 (21 December 2026) are priced like the 5.5 models, and Anthropic's launch benchmarks put them well above: at the same effort, Sonnet 5.6 reaches the level of Opus 5.5 or beyond, and Opus 5.6 is 14 points above Opus 5.5 on the Artificial Analysis index and above Fable 5.2 on nearly every published benchmark. The powers above follow those figures, cautiously: Fable stays slightly higher for what the benchmarks do not measure, such as writing and design, and Opus 5.6 at effort high already outranks Fable at effort medium for half the price. An older model keeps its former power: Sonnet 5.5 and Opus 5.5 are rated 60 and 78, so they are judged as before, and when the advice is to move to the newest generation of the same model, the message names the version (`Sonnet 5.6 · xhigh`). The settings that the mod recommends are always the newest generation.

## Data and privacy

- **What is sent:** each prompt you type is sent to Claude Haiku before it goes out, together with your previous prompt and the end of Claude's last reply. The mod does this through your own Claude Code session, to the same provider your prompts already go to. These calls count toward your usage, at about 1/40 of an Opus request each.
- **The first import:** on first start, and on each `/fit learn`, the mod reads your session transcripts in the background, from the `projects` folder of the Claude Code configuration directory. It only decodes your prompts and the text of the replies, never tool results. Up to 1,500 past prompts are then sent to Haiku in batches of eight, once each. This costs a few cents at API prices.
- **What is kept, per request:**
  - at most 16 of its own keywords and 8 English keywords from the reading;
  - the estimates (numbers), the power of the setting used, the outcome and the turn identifier.
- **What is never kept:** the text of a request, or the reading's summary of it (which only appears in `/fit` during the session).
- **Limits:** at most 2,000 requests recovered from past sessions and 2,000 learned since.
- **Where it lives:** the mod's own storage, a JSON file in the Claude Code configuration directory.
- Uninstalling the mod stops everything. `/fit off` stops the reading, the gate and live learning.

## Known limits

- **The local rules read French and English only.** The small model understands requests in any language, but the rules still count for part of every verdict: about 15 % of the difficulty and 30 % of the quality demand. In another language that share mostly stays silent, so an open-ended request is rated a little lower. When the small model is unavailable, such a request is judged on its shape alone (length, lists, files, pasted code), and failures or complaints in it are not detected.
- **Savings are approximate.** Your subscription does not necessarily count usage in proportion to API prices, so the percentage of savings is an order of magnitude.
- **Failures are detected from your next message.** A failure counts only if that message comes back to the turn. A follow-up can also come from a misunderstood request, which is why the calibration allows for retries unrelated to power.
- **Quality demand is inferred, not measured:** nothing compares the answers of two models. Always using the strongest model raises the demand learned for open-ended tasks.
- **The effort is not always known in time.** The engine does not report the session's effort before the first request of a turn. The gate uses the effort of the last turn, or the one you set with `/effort`. After you change it in the `/model` picker, the next prompt may be judged with the old effort. It still goes through the second time, and the line above the prompt is corrected once the turn starts.
- **Reading adds a short wait.** It typically takes one to two seconds before the request is sent, and at most 8 seconds.

## Development

```
claude plugin validate .
claude plugin test .
```

- `hooks/ai.ts`: the instructions given to the small model, the prompts, and defensive parsing of its replies.
- `hooks/fit.ts`: the rules, the calibration, the estimate, the costs and the verdict, with no dependency on the engine.
- `hooks/learn.ts`: reading transcripts and replaying past sessions.
- `hooks/register.tsx`: the wiring into Claude Code. It covers the gate on prompt submission, the readings, the background import, learning at the end of each turn, the line above the prompt and `/fit`.
- `types/index.d.ts`: shared types and the mod's state contract.
- `hooks/*.test.ts(x)`: tests for the parsing, the calculation, the import, and the gate (a held request, a retry in Spanish, the fallback without the small model).

Tested with Claude Code 2.1.337.

## License

[MIT](LICENSE)
