# Changelog

All notable changes to RoundTable are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Compare attempts engine.** A fourth engine card judges 2–6 pasted solutions to one task (with optional check results) using `ai-consensus-core`'s `AdjudicationEngine`: blind jurors under shuffled neutral labels, quote-verified findings, Borda count and Kendall's W, a rebuttal round only when the jurors split, then the judge. The Run view shows the recommended attempt or "No clear winner" with the reason, the ranking with points, agreement, juror status, findings with the dropped count, and the judge synthesis. Streams from the new `POST /api/adjudicate`. Not saved to History and not part of the engine sweep.

- **Setup, Run and History views.** The single page is now three views behind a header switch. Setup holds the question, the panel, the protocol and a pre-run estimate; Run shows the brief beside the transcript; History lists saved runs.
- **Answer-first brief.** The Run view leads with the consensus score and a plain-language label (Strong agreement, Broad agreement with reservations, Split, Deep disagreement), then the judge's majority / minority / unresolved verdict, the claim-level contradictions ("Where they split", each side linking to its quote in the transcript) and "Who moved" (first → last confidence per participant). On wide screens the transcript sits beside the brief; on narrow ones Brief / Transcript / Signals are tabs. The transcript has round navigation with per-round scores, live streaming, a "Final positions" shortcut and a per-participant filter.
- **Run history.** Every completed run, including each engine of a sweep, is saved to `localStorage` (key `rt.history.v1`, newest 50, quota-safe) with a "Saved to history" toast; a failed save is reported too. The History view searches, filters by engine, takes notes, exports, deletes and reopens runs so they can be re-run.
- **Compare runs.** Two saved runs side by side: score, judge majority, contradictions, panel, cost and each participant's final confidence.
- **Compare engines.** The engine sweep ends in a table (score and label, contradictions, spread flags, judge majority, cost, tokens). Any row opens that engine's full run while the table stays. The run header reads "Engine 2 of 3 · Blind jury" while a sweep runs.
- **Pre-run estimate.** Calls, rounds, a USD range and minutes for the configured run and for the whole sweep, with the assumptions listed beside the figure (`lib/estimate.ts`). Run stays disabled, with the reason shown, until the setup is valid.
- **Panel presets** (Balanced, Red team, Investor lens) seated across the available providers (`lib/panel-presets.ts`).
- **Plain-language engine cards** and an Advanced disclosure that explains each option in one line.
- **Light and dark themes** from CSS design tokens. The system preference applies by default; the header toggle cycles system → light → dark, is persisted in `localStorage` and applied before first paint.
- A three-step "How it works" explainer on Setup until the first run is saved (replaces the auto-dismissing onboarding overlay).
- **Adversarial Red Team engine.** Third pluggable engine alongside CVP and Blind Jury. Round 1: every seat states its position and its load-bearing claims, in parallel and blind. Stress rounds (2 to N-1): a rotating attacker, persona suspended, files exactly one attack per other seat in a fixed `ATTACK / TARGET / QUOTE / SEVERITY / WHY` format; each target answers in parallel, seeing only its own position and the attack aimed at it, and ends with `VERDICT: [CONCEDE | PARTIAL | REBUT]`. A seat with nothing on record (every answer it has given so far failed) is not a target: the attacker is not shown it, an attack that names it is not filed and it is not asked to defend. A stress round with no target makes no call, and the transcript and the export say so. Final round: every seat rules on the exchanges it took no part in (`RULING a3: [LANDED | PARTIAL | MISSED]`), then states its post-stress position. The attacker's confidence measures attack success, not belief, and is excluded from the consensus formula. `pickAttackerIndex` rotates round-robin so attacker assignments are deterministic and reproducible. Every prompt states a word limit sized to the panel (`attackWordBudget`, `finalRoundBudget`), so the longest answers fit the 1,500-token output cap and keep their closing lines, and in the final round each seat is told which exchanges were attacks on its position, which it made and which it took no part in.
- **Red team attack ledger.** The engine parses every attack, verdict and ruling into a ledger (`lib/red-team.ts`, pure, no extra model calls) and streams it as `attack-ledger` events. Each attack's quote is checked against the target's own earlier statements; a quote the target never wrote is flagged, in the ledger and to the target. An attack with no quote, or with one too short to check (under 12 characters once reduced to its words), is reported as exactly that and not as a strawman (`quoteCheck`). The outcome is computed: the plurality of the uninvolved seats' rulings (Landed / Partly landed / Missed, a tie is a Bench split), else the target's own verdict reported as such (Conceded / Narrowed / Disputed), else "No outcome stated". Missing verdicts and rulings stay missing. Counts of landed, partly landed and missed include only attacks that a seat with no part in the exchange ruled on; an attack nobody ruled on is tallied apart, under the target's own verdict. The ledger also flags capitulations (conceded, ruled a miss), holdouts (rebutted, ruled landed), seats nobody attacked, rounds from which no attack could be read and attack blocks that were left out.
- **Stress test in the brief.** A Red team run's brief opens with the ledger: the tally (rulings by uninvolved seats; while nobody has ruled, or on a two-seat panel, the targets' own verdicts under their own names), how each position held up, and one card per attack whose quote, attack and defense jump to the transcript. Stress-round answers carry an Attacker badge or the defender's verdict, and the attacker is listed first in its round. The judge of a Red team run reads the ledger, each attack leading with its outcome and a note of whether the target's own verdict agrees, and writes a **Stress Test Verdict** (`JudgeResult.stressVerdict`). The Markdown export gains an **Attack Ledger** section, and both comparison tables (Compare runs, Compare engines) show the tally.
- **`SessionSnapshot.attackLedger`** and `RoundResponse.role` (both optional; the snapshot stays `v: 1`, so older permalinks and history entries load unchanged). The stored ledger is a copy for whoever reads the raw record. Wherever a saved run is shown, exported or compared, the ledger is computed again from the run's transcript (`ledgerFromTranscript`), so it cannot say anything the transcript does not.
- Setup says how much of the panel a Red team run will test: with one attack round the first seat only attacks; from 4 rounds on every position is attacked at least once.
- **Custom persona builder (axis sliders).** A new entry in the persona menu opens a session-scoped builder with six axes — Risk tolerance, Optimism, Evidence bar, Formality, Verbosity, Contrarian streak — each with three levels. The server composes the system prompt from a small library of vetted phrase fragments keyed by `(axis, level)`. The user-typed display name is sanitised against a Unicode-letter / digit / space / `._-'` allowlist and capped to 32 chars; user-typed prompt text never reaches the LLM. The spec is cached in `localStorage` for cross-session iteration.
- **Claim-Level Disagreement Extraction.** A post-final-round LLM pass that emits structured `{contradictions: [{claim, sides: [{stance, participantIds, quote}]}]}`. The parser drops fabricated quotes by verifying each quote's first 80 normalised characters against the actual response content of the named participants. Same-participant-on-multiple-sides is rejected. Cap of 8 contradictions per run; cap of 240 chars per claim, 600 chars per quote. The extractor reuses the judge model when judge synthesis is enabled, otherwise falls back to the first participant's model. Default ON. Renders in the brief's "Where they split" section with click-to-scroll-to-response per side.
- **Engine Sweep Mode.** "Run all three engines" runs the same prompt through CVP, Blind Jury, and Adversarial Red Team sequentially and ends in the Compare engines table. Sweep cancellation tears down the active run while preserving any engines that already completed.
- **Cost cap.** A new `costCapUSD` option (in the Protocol section's Advanced options) hard-aborts a run when the running estimated cost crosses the threshold. Server-clamped to ≤ $50. The engine throws `CostCapExceededError` which the SSE pipeline surfaces as an `error` event with the exact dollar figure.
- **Markdown export now includes the claim digest.** Each contradiction renders as a sub-section with stance, participants, and verbatim quote per side.
- **`SessionSnapshot.claims`** field on the snapshot type (optional for backwards compat with older permalinks). Loading a permalink rehydrates the claim digest into the brief.
- **Claude is called through Anthropic's Messages API** (`lib/anthropic-caller.ts`, new dependency `@anthropic-ai/sdk`). A provider whose base URL is on `anthropic.com` no longer goes through the OpenAI-compatible endpoint. For each model the Models API is asked once what the model accepts, and only that is sent: adaptive thinking where it is supported, an output limit with room for thinking (64,000 by default, never above the model's own), and no `temperature`. A refusal is that seat's error; refusal fallbacks to another model are not used.
- **`effort` and `maxOutputTokens` on a provider entry** in `AI_PROVIDERS`, applied to every call to that provider's models. `effort` goes to Claude as `output_config.effort` and to an OpenAI-compatible provider as `reasoning_effort`; a level the model or the path does not take is an error on that seat that names the levels it does take. Neither field is sent to the browser.
- **Keep-alive on the event streams.** Both API routes send an SSE comment every 15 seconds, so a proxy does not close a run as idle while a model thinks.

### Changed

- **Engines run on `ai-consensus-core`.** The duplicated protocol code in `lib/consensus-engine.ts` is replaced by core: round prompts, trailing-marker confidence parsing, consensus score, disagreement detection, judge prompts and section parsing, the claim extractor and the cost-cap error. Every model call goes through a core `ModelCaller` adapter over the Vercel AI SDK (`lib/core-caller.ts`). The CVP, Blind Jury and Red Team loops stay in Roundtable; CVP and Blind Jury behave as before (same prompts, events and defaults).
- The participant rebuild and rate limiter of `/api/consensus` moved to `lib/route-guards.ts`, shared with `/api/adjudicate`; responses are unchanged.
- The pre-run estimate models the Red team call pattern as it now is (what the attacker, each defender, the final round and the judge read); the number of calls is unchanged.

- Flat, token-based design: 1px borders, 8–12px radii, no blur, glow or decorative gradients, Inter, 14px body text, visible focus rings and keyboard-operable menus. Motion is opacity and transform only and off under `prefers-reduced-motion`.
- `ConfidenceTrajectory`, `JudgeCard`, `ClaimsPanel`, `DisagreementPanel` (now "Confidence-spread flags"), `CostMeter` (now split by seat, judge and claim extraction) and `SessionMenu` are restyled for the Run view.
- The Escape key and every Stop button stop the run from any view; switching views never interrupts a run. Opening a saved run or a sweep result while a run is in flight is refused with a toast instead of silently aborting it.
- The store records the options each run was started with, engine and rounds included. Exports, permalinks, the run header and history entries describe the run that actually happened, even when Setup changed while it streamed, and each sweep leg is labelled with its own engine. Opening a Compare engines row shows that engine's run under its own name and leaves the Setup options untouched.
- A non-OK `/api/consensus` response now shows the server's error message (e.g. the rate-limit text) instead of just the HTTP status.
- The Tailwind palette is semantic (`bg`, `surface`, `surface-2`, `border`, `fg`, `fg-muted`, `accent`, `success`, `warning`, `danger`, `info`); `vitest` coverage now also counts `components/**/*.ts`.
- README hero, Screenshot, Features, Quick Start, Protocol and Architecture sections rewritten for the three engines and the new UI. The Architecture section no longer claims token events cause no re-renders: tokens are flushed at most once per animation frame, so the Transcript re-renders per frame while streaming (finished response cards are memoised).
- `extractConfidence` now matches the LAST `CONFIDENCE: NN` occurrence in a response. Models that preview their score mid-response no longer short-circuit the canonical trailing line.
- `loadSnapshot` reconstructs `usageByParticipant` from `snapshot.rounds[*].responses[*].usage` instead of resetting to `{}`. Shared-view permalinks now show correct per-participant token totals in the cost breakdown.
- `cancelConsensus` now also clears `judgeStream`, `judgeRunning`, and `claimsRunning` so a mid-judge or mid-extraction cancel can't leave stale streaming text in the UI.
- `extractUsage` no longer chains `as unknown as` casts. All field reads go through `typeof` guards, with malformed values falling cleanly through to the heuristic estimator.

### Removed

- `HeroArt`, `ResultPanel`, `MessageFlowDiagram`, `SweepResultsPanel`, `BackToTop`, `AISelector`, `ConfigPanel` and `PromptLibrary` components (replaced by the Setup / Run / History views), `public/background.jpg`, the starfield / orb / glass CSS, the legacy `arena-*` Tailwind colours and glow shadows, and the onboarding overlay.

### Security

- **Participant ids are no longer written into prompts as the client sent them.** The participant rebuild shared by `/api/consensus` and `/api/adjudicate` accepted any string as a participant id, and the consensus engines write ids into prompts, system prompts included, which made the id a second free-text field next to the question. An id is now kept only when it matches `[A-Za-z0-9_-]{1,32}` and is unique on the panel, ignoring case, `-` and `_`; anything else is replaced by the first free `p-N` (`safeParticipantId` in `lib/route-guards.ts`). The app itself always sends `p-N`.
- **Red team prompts keep other participants' text out of the system prompt.** Earlier positions, attacks and defenses were concatenated into each seat's system prompt. They are now in the user message, labelled with author, round and role, with an instruction to treat them as text to evaluate. System prompts hold the persona and the protocol instructions only.
- The Red team ledger carried by a permalink or by a `localStorage` record is never read. The ledger that is shown, exported or compared is computed from the record's own transcript with the code a live run uses (`ledgerFromTranscript`), so an edited link cannot show a ledger its transcript does not support.

### Fixed

- **No current Claude model could take a seat.** Every call carried `temperature`, which those models reject with HTTP 400. Calls to Claude no longer carry one (see Added).
- **A Claude model that thinks spent its 1,500-token output limit on thinking** and was cut off before or during the answer. It now gets a limit that holds both.
- **The cost meter priced several current models at $0 or at an older model's price**, so the cost cap did not hold for them. `lib/pricing.ts` gains entries for the current Claude and Grok models; a longer key now wins over the older family key that used to price them (`claude-haiku`, `claude-opus-4`, `grok-4`).
- **Reasoning tokens that a provider reports outside its completion tokens were not counted**, although they are billed as output (xAI). The meter now takes the provider's own total, so such a call is no longer under-priced.
- **Red team: the attacker was shown its own position, and earlier attacks, as "positions" to attack.** It now reads only the other seats' own statements, and a list of the attacks already filed so it does not repeat them.
- **Red team: defenders and the final round got every earlier answer under a bare participant id**, with no round and no role, and no seat was told which id was its own, so a seat could not tell its own position from an earlier attack. Every block now names its author, round and role, and each seat is told which participant it is.
- **Red team: the verbatim quote was demanded but never read.** Nothing parsed or checked it, the attacker made one primary attack per round (plus a list of "secondary weaknesses"), so most seats never had a claim tested, the judge saw only the final round, and no outcome was recorded anywhere. See the attack ledger above.
- **Red team: the attacker's attack-confidence was plotted as if it were belief** in the confidence trajectory and "Who moved". It is now left out of both, and no seat is shown another seat's confidence figure.
- A Red team stress round whose attacker call failed still ran every defender, with nothing to answer. The defenders are now skipped and the round keeps the previous score.
- Engine sweep results were labelled with the configured engine: the swept engine was sent to the server as a per-request override but never recorded, so every sweep snapshot, its export and its permalink claimed to be the same engine.
- The sweep ignored Red team's three-round minimum when Debate was set to one or two rounds. Shared round rules (`lib/engine-rules.ts`) now raise the count in the request, the estimate, the run header and the Setup stepper.
- A run whose stream closed without `consensus-complete` or `error` stayed "running" forever; it now fails with a toast. An `error` event mid-sweep stops the sweep instead of recording the failed engine as a result.
- Pressing Escape after a finished sweep no longer reports "Sweep cancelled".
- The module-level `setInterval` rate-limit cleanup in `app/api/consensus/route.ts` is keyed on a global symbol so Next.js HMR can no longer accumulate intervals across reloads. Vercel cold starts are unaffected.
- A test using `mockImplementation` instead of `mockImplementationOnce` was leaking a broken streamText stub into every later test in the engine suite, which would have masked confidence-extraction bugs in adversarial / claim-extraction code. Switched to scoped `mockImplementationOnce` chains.

### Tests

- The page and component suites written against the old UI (`page`, `page-consensus`, `components`, `components-extended`, `new-components`, `ai-selector-extended`) are replaced by `page-shell`, `page-run` and `page-sweep`, which drive the app against a controllable fake SSE server (`tests/helpers/page-harness.ts`). They cover providers loading and failing, a streamed run landing in the brief and transcript, participant and run errors, HTTP errors, an early stream end, Stop and Escape, streaming in the background across views, the three-engine sweep with per-engine labels and the Compare engines table, cancel and failure mid-sweep, read-only permalinks, history auto-save, reopening and re-running saved runs, New run, and export.
- New suites for every Setup, Run, History and UI component and for `estimate`, `history`, `engine-rules`, `panel-presets` and `score-label`.
- New suites for the Red team protocol: `red-team` (quote matching, the attack / verdict / ruling parsers, the ledger, its replay from a transcript, the answer-length budgets and every prompt builder, with one block per defect of the first protocol), `red-team-engine` (the engine against a scripted model: a full run with judge, a failed attacker, an attacker that ignores the format, two seats, a failed defender, no attack round), `red-team-recorded-run` (the engine fed one whole run whose answers a model wrote, kept in `tests/fixtures/red-team-recorded-run.json`: a parser fixture recorded by hand, not a measure of how often models keep the format), `run-attack-ledger` (the Stress test section in every state, roles in the transcript, the judge's stress verdict) and `route-guards` (participant ids). The page suite streams a whole Red team run through the app.
- New coverage: adversarial engine prompts and rotation, attacker-excluded scoring, parallel defenders, custom persona sanitiser and composer (including injection-shape names), claim-extractor parser (well-formed / noise / fabricated-quote / same-participant rejection), `pickClaimExtractorModelId`, engine integration end-to-end with claims, soft-fail behaviour, sweep state actions and cancellation, cost-cap enforcement and disabled defaults, `extractConfidence` last-occurrence anchoring, `loadSnapshot` usage reconstruction, API route accepting / rejecting custom persona specs, accepting the adversarial engine.

### Documentation

- Added [`docs/DESIGN.md`](docs/DESIGN.md): the views, state, persistence, visual system and estimate assumptions behind the UI.
- Added [`CHANGELOG.md`](CHANGELOG.md) (this file).
- Added [`SECURITY.md`](SECURITY.md) covering the threat model and security principles.

---

## [1.0.0] — 2026-04-15

Initial public release plus the demo-uplift features.

### Added

- **Blind Jury engine** alongside CVP — single-pass parallel responses + judge synthesis.
- **Judge synthesizer** — optional non-voting model produces structured Majority / Minority / Unresolved / Confidence sections over the final round.
- **Confidence trajectory chart** — live SVG sparkline with one line per participant.
- **Disagreement ledger** — confidence-spread heuristic flags pairs whose self-reported confidence diverges by ≥ 20 points.
- **Cost meter** with bundled pricing table for major frontier models.
- **Floating run panel** stacking cost meter + trajectory + ledger + UML message-flow diagram on xl+ screens.
- **Provider error handling** — errored participant calls render as red error cards and are excluded from the consensus score.
- **Prompt library** — 8 curated preset prompts as chips under the textarea.
- **Session export & share** — Markdown / JSON download plus URL-hash permalink (compressed via `CompressionStream` when available).
- **Shared view mode** — `#rt=…` permalinks rehydrate into a read-only viewer.
- **Real-time SSE streaming, cancel anytime, rate limiting, server-side input validation, persona/model re-verification.**
- **CVP Consensus Validation Protocol** — multi-round structured debate with blind Round 1, randomised order, and early stopping.
- **7 built-in personas** — Risk Analyst, First-Principles Engineer, VC Specialist, Scientific Skeptic, Optimistic Futurist, Devil's Advocate, Domain Expert.
- **Multi-provider OpenAI-compatible client** — Grok, Claude, OpenAI, Mistral, Groq, Together, etc.

[Unreleased]: https://github.com/entropyvortex/roundtable/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/entropyvortex/roundtable/releases/tag/v1.0.0
