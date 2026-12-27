# UI design notes

The interface follows one rule: the brief is the product and the transcript is the evidence. A user writes a question, picks a panel, sees what the run will cost, runs it, and reads an answer-first summary with the full transcript one click away. Every completed run is saved so it can be reopened and compared.

## Views

A single page with three views, selected by `view` in the store (`lib/store.ts`) and by the tabs in `components/AppShell.tsx`.

- **Setup** (`components/setup/`): the question, the panel (one persona and one model per seat, presets, a custom persona builder), the protocol (three engine cards and an Advanced disclosure) and a sticky estimate bar with Run and Run all three engines. `getRunBlocker` names the reason a run cannot start. `lib/engine-rules.ts` keeps the round rules identical in the stepper, the estimate and the request.
- **Run** (`components/run/`): a header (question, engine, panel, status, Stop / Export / Re-run / New run), the Compare engines table after a sweep, then the brief (score and label, judge verdict, where they split, who moved; a Red team run opens with its Stress test section) beside the transcript (round navigation, one card per participant, live streaming, participant filter). Below the `lg` breakpoint the brief, the transcript and the signals become tabs. Each pane renders once so response anchors stay unique.
- **History** (`components/history/`): saved runs with search, an engine filter, notes, export, delete, reopen, and a two-run comparison.

`app/page.tsx` owns the side effects: fetching providers, streaming `/api/consensus` into the store, the sweep loop, Stop and Escape, `#rt=` permalinks (which open the Run view read-only) and saving completed runs to history. Switching views never touches a run in flight.

## Red team ledger

`lib/red-team.ts` is the whole Red team protocol as pure functions: the prompt builders, the parsers for attack blocks, verdicts and rulings, the quote check and the ledger. The engine calls the model and nothing else; what a seat is asked and what its answer means is decided in that module, which is why it can be tested on text alone.

The ledger is the engine's own record, not a model's summary. The server sends it whole in an `attack-ledger` event after the attacks are filed, after the defenses and after the rulings; the store keeps the latest (`attackLedger`), and `components/run/AttackLedger.tsx` renders it at the top of the brief, including the in-between states of a live run (attack filed, reply being written, ruling pending). An outcome is the plurality of the rulings by seats that took no part in the exchange; without any, it is the target's own verdict under a different name (Conceded / Narrowed / Disputed), so a reader can always tell a peer ruling from a self-report. The counts keep the same line: `summarizeLedger` counts attacks by outcome, and the tally, the headline tiles and each seat's line report landed, partly landed and missed from rulings only (`isBenchOutcome`). An attack nobody ruled on is listed apart under the target's own verdict, and while no attack has been ruled on (mid-run, a two-seat panel, a final round without a readable ruling) the tiles show the targets' verdicts under their own names. Nothing is defaulted: a missing verdict or ruling is shown as missing.

A quote has four states, and `quoteCheck` is the one place that tells them apart: found in the target's text, not found, too short to check, and no quote. `Attack.quoteVerified` alone cannot do that (it is false for the last three), so every label, count and prompt line goes through `quoteCheck`. Only "not found" is flagged as a possible strawman. The length test is the matcher's own (`quoteTooShort`), so the two cannot drift.

Stress-round responses carry a `role` (`attacker` or `defender`). The transcript lists the attacker first, the response card shows the role or the defender's verdict, and the attacker's confidence (how sure it is that its attacks land) stays out of the trajectory chart and "Who moved". `SessionSnapshot.attackLedger` and `RoundResponse.role` are optional and the snapshot version is unchanged, so older permalinks and history entries load as before. The ledger a saved run carries is never read back: `ledgerFromTranscript` replays the same steps over the stored rounds wherever a saved run is shown or written (`loadSnapshot`, the Markdown and JSON exports, both comparison tables), so the ledger on screen always follows from the transcript beside it. The engine tests assert that the replay equals the live ledger in every scenario. A run saved before roles were recorded has no ledger and says so.

The engine asks for at most 1,500 output tokens per answer (a provider entry's `maxOutputTokens` replaces that, and a Claude model that thinks gets a limit that holds its thinking as well, see the README), and an answer that is cut loses its closing `CONFIDENCE` line (which then counts as 50) along with its verdict or rulings. Each Red team prompt therefore states a word limit sized to the panel (`attackWordBudget`, `finalRoundBudget`), so that the longest answers, one attack per target and one ruling per exchange, fit the cap at eight seats and ten rounds even when a model writes half as much again as it was asked to. That is an estimate at about 1.35 tokens per English word, not a guarantee; `tests/red-team.test.ts` does the arithmetic. In the final round each seat is also told which exchanges were attacks on its position, which it made and which it took no part in, because a seat that reads every exchange at once otherwise answers for other seats' claims. For the same reason the ledger text given to the judge (`formatLedgerForPrompt`) leads each attack with its outcome and says whether the target's own verdict agrees: shown the verdict first, a judge repeats the target's word for an attack the bench ruled differently. Both corrections came from reading a sampled run, and each was checked on one model only.

## State

The store keeps the Setup configuration (`options`) apart from the run it shows. `startConsensus(engine?)` records the options actually sent as `runOptions` (with the engine and the rounds that engine runs), `loadSnapshot` records the snapshot's options, and `getSnapshot()` reads `runOptions`. Exports, permalinks, the run header and history entries therefore describe the run that happened, even when Setup changed while it streamed or a sweep sent a different engine. `loadSnapshot(snapshot, { sharedView, keepOptions })` opens a run read-only (permalinks), editable (History) or without touching Setup (a Compare engines row). `runStartedAt` and `runEndedAt` give the duration shown in the header.

## Persistence

- **History**: `localStorage["rt.history.v1"]` holds a JSON array of entries (id, title, note, savedAt, engine, score, cost, snapshot), newest first, at most 50. Every access is wrapped in try/catch; when storage is full the oldest entries are dropped until the new run fits (`lib/history.ts`). An entry's id is a hash of the run's engine, question and response timestamps, so saving the same run twice replaces it (`components/history/useHistory.ts`).
- **Theme**: `localStorage["rt.theme"]` is `light` or `dark`; absent means follow the system. An inline script in `app/layout.tsx` applies it before first paint and `components/ui/theme.ts` keeps open tabs in sync.
- **Custom persona**: the builder caches its last spec under `roundtable.customPersonaSpec.v1` (`components/PersonaBuilder.tsx`).

## Visual system

- Colours are RGB triplets on `:root` (light), `:root[data-theme="dark"]` and a `prefers-color-scheme: dark` block guarded by `:root:not([data-theme="light"])` in `app/globals.css`. Tailwind exposes them as `bg`, `surface`, `surface-2`, `border`, `fg`, `fg-muted`, `accent`, `success`, `warning`, `danger` and `info`, with alpha support. The contrast ratios each pair was checked against are listed at the top of `globals.css`.
- Flat surfaces, 1px borders, 8–12px radii, shadows only on popovers. The orange accent is darkened in the light theme to keep AA contrast.
- Inter through `next/font`; 14px body text, 13px secondary, 12px only for chips; tabular numerals for scores and costs.
- Motion is opacity and transform only, at most 200ms, and off under `prefers-reduced-motion`.
- `components/ui/` holds the primitives (Button, Card, Field, Toggle, Tabs, Segmented, Menu, Popover, Badge, Tooltip, Skeleton, EmptyState, ThemeToggle, Logo). Views do not hand-roll controls. Menus and tabs are keyboard-operable and carry the matching ARIA roles.

## Estimate

`lib/estimate.ts` mirrors each engine's call pattern (parallel blind first round, sequential debate rounds, attacker then defenders in Red team and what each of them reads, the judge and claim-extraction passes) and prices it with `lib/pricing.ts`. The assumptions (tokens per answer, system prompt size, seconds per call) are constants at the top of the file and are shown in the estimate's tooltip.

What a call is billed is not always its answer, so the estimate keeps two figures apart. The **answer** (about 1,200 tokens, at most the engine's 1,500) is what later calls re-read as input. The **bill** is the answer plus, for a model that thinks, its thinking, which is billed as output once and never re-read. The server knows which models think and what limit a call goes out with: `GET /api/providers` returns, beside the model list, an output profile per model (`ModelOutputProfile`: the output limit, whether the model thinks, the provider entry's effort). A Claude model's limit comes from `claudeOutputLimit`, the function its caller builds the request with, so the estimate prices what is sent. The low figure of the range counts a thinking call at the thinking measured for its effort (`THINKING_BY_EFFORT`, means of live calls at `low`, `high` and `max`; `medium` and `xhigh` take the measured level above them). It is a typical bill, not a floor: at `max` one call thought for 950 tokens and another for 39,000, so a run with few thinking calls can land well under it. The high figure counts every call at its limit, because nothing lower bounds what a thinking call can be billed, and the cost-cap warning reads that figure. Minutes use the seconds measured per effort; a parallel group takes as long as its slowest call. The profiles live in the store beside the model list, keyed by model id; a seat does not carry one, so requests, snapshots and permalinks are unchanged.

One thing is left out on purpose: reasoning that a provider bills outside its output limit. The server cannot tell which OpenAI-compatible providers do that, so those calls are counted at their limit, in tokens and in seconds, and the tooltip names the models whose provider entry sets an effort as not fully counted. For such a model the high figure is not a ceiling. It is not a small omission: Grok 4.7 with a 1,500-token limit was billed a mean of 5,700 reasoning tokens a call at effort `xhigh` and 8,900 at `max`, and took 106 and 147 seconds a call.

The estimate was checked against four live runs with Claude Fable 5.2 at `max` and Grok 4.7 at `xhigh` or `max` on the panel:

| Run                         | Estimate               | Billed           | Estimate before      |
| --------------------------- | ---------------------- | ---------------- | -------------------- |
| Debate, 2 rounds, 3 seats   | $1.49–5.26 · 6.8 min   | $0.50 · 5.6 min  | $0.21–0.26 · 2.1 min |
| Red team, 3 rounds, 3 seats | $3.01–10.54 · 12.2 min | $4.14 · 23.2 min | $0.45–0.54 · 2.1 min |
| Blind jury, 3 seats         | $0.76–2.63 · 3.2 min   | $1.29 · 7.2 min  | $0.12–0.13 · 0.8 min |
| Red team, 4 rounds, 4 seats | $6.77–23.73 · 16.9 min | $6.87 · 27.8 min | $1.01–1.23 · 2.9 min |

"Billed" is the tokens each provider reported, at list prices. The thinking figures were taken from the Claude calls of these same runs, so this shows how well the figures fit, not how well they predict. Three of the four bills fall inside the range; the Debate cost a third of the low figure, because its two thinking calls thought far less than the mean. The minutes are still about half of what the runs took: most of the gap is the Grok seats' reasoning time, which is not counted.

## Tests

Unit tests cover every lib module and component. Page-level tests drive the whole app against a fake SSE server (`tests/helpers/page-harness.ts`): providers, a streamed run, participant and run errors, Stop and Escape, the sweep, permalinks, history and export. The Red team engine is also run end to end against a scripted model (`tests/red-team-engine.test.ts`) and fed one whole run whose answers a model wrote (`tests/fixtures/red-team-recorded-run.json`, replayed by `tests/red-team-recorded-run.test.ts`). That fixture tests the parsers on prose a model wrote; it was recorded by hand with an agent standing in for the chat model, so it is not evidence of how often models keep the format in the app.
