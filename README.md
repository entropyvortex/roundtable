<div align="center">

**Stops you from trusting one model's answer without seeing where other models disagree.**

[![CI](https://github.com/entropyvortex/roundtable/actions/workflows/ci.yml/badge.svg)](https://github.com/entropyvortex/roundtable/actions/workflows/ci.yml)

![RoundTable Run view: the brief (score, judge verdict, where they split, who moved) beside the transcript](screenshots/screenshot.jpeg)

Used in real Vortex Serviços and SabIA production work to stress-test decisions before they ship.

Tests and CI: ESLint, Prettier, the unit tests and a production build run on every push and pull request.

# RoundTable

### Multi-AI Consensus Playground

**Ask a panel of AI models one question. Get an answer-first brief: where they agree, where they split, and how sure they are.**

RoundTable puts one question to a panel of AI models and returns a brief rather than a transcript. Three engines are available: the **Consensus Validation Protocol (CVP)**, a multi-round debate; a **Blind Jury**, where each model answers once without seeing the others; and an **Adversarial Red Team**, where a rotating attacker quotes and attacks a claim of every other seat, the target concedes or rebuts, and the seats that took no part rule on the exchange. A panel can mix any OpenAI-compatible providers (Grok, Claude, GPT, Gemini, Mistral and others), with a built-in or custom persona per seat. The app estimates calls, cost and time before a run. Afterwards the brief leads with the consensus score, the judge's verdict, claim-level contradictions quoted from the transcript, and who changed their mind; a Red team run leads with its **attack ledger** instead: which attacks landed, which missed, and which quoted words the target never wrote. Completed runs are saved in the browser, where they can be reopened, re-run or compared, and an engine sweep runs one question through all three engines and tabulates the results.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Deploy with Vercel](https://img.shields.io/badge/Deploy-Vercel-black?logo=vercel)](https://vercel.com/new/clone?repository-url=https://github.com/entropyvortex/roundtable)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Next.js 15](https://img.shields.io/badge/Next.js-15-black?logo=next.js)](https://nextjs.org/)

</div>

---

## What is RoundTable?

RoundTable is an open-source web application that orchestrates structured multi-round debates between AI models. Instead of asking one model and hoping for the best, RoundTable forces multiple models to:

1. **Analyze** a topic independently
2. **Challenge** each other's reasoning
3. **Assess** the strength of evidence presented
4. **Synthesize** a final consensus position

Each model is assigned a persona (Risk Analyst, First-Principles Engineer, Devil's Advocate, etc.) that shapes how it approaches the discussion. The result is a richer, more robust analysis than any single model can produce alone.

No database. No auth. No external services. Just add your API keys and go.

---

## Screenshot

_Dark theme shown; the app follows your system preference and has a light theme ([screenshot](screenshots/screenshot-light.jpeg))._

The app has three views: **Setup** (question, panel, protocol, estimate), **Run** (the brief beside the transcript, plus the engine comparison after a sweep) and **History** (saved runs, search, notes, compare two).

## Consensus Validation Protocol

### Purpose

A single language model produces a single distribution over tokens. It has no mechanism to check its own reasoning against an independent perspective. The Consensus Validation Protocol (CVP) addresses this by running multiple models — each constrained to a distinct analytical persona — through a structured sequence of rounds where they must respond to each other's arguments. The goal is not to produce a "correct" answer by majority vote, but to surface disagreements, stress-test reasoning, and force each participant to update its position in light of criticism.

The result is a scored collection of final perspectives, not a merged conclusion. The human reader is the ultimate synthesizer.

### How It Works

CVP runs up to a configured number of rounds (1–10, default 5). Each round has a designated type that constrains what participants are asked to do. From Round 2 onward, participants are processed **sequentially within each round** — later participants in a round see earlier participants' responses from that same round, in addition to all responses from prior rounds. Round 1 runs in **parallel with no cross-visibility** by default (toggleable via the "Blind Round 1" option) so the first wave of analysis is not contaminated by whoever happened to answer first.

**Round phases:**

1. **Initial Analysis** (Round 1) — Each participant provides an independent analysis of the prompt, shaped by its assigned persona. With "Blind Round 1" enabled (the default) every participant answers in parallel with no visibility into any other participant. Each response must end with a self-assessed confidence score (0–100).

2. **Counterarguments** (Round 2) — Each participant reviews all Round 1 responses and identifies weaknesses, challenges assumptions, and highlights logical gaps. Confidence scores are updated.

3. **Evidence Assessment** (Round 3) — Participants evaluate the strength of evidence presented so far, distinguish well-supported claims from speculation, and identify areas of emerging agreement.

4. **Synthesis** (Rounds 4 through N) — Participants synthesize the discussion, acknowledge remaining uncertainties, and refine their positions. The final round is labeled "Final Synthesis" in the prompt, signaling participants to commit to a concluding position.

**Randomised order.** From Round 2 onward, participant order is shuffled per round by default to prevent the first-mover from disproportionately framing each round. Toggleable via the "Randomize order" option.

**Early stopping.** When the consensus score delta between two consecutive rounds drops to ≤ 3 points, the engine emits an `early-stop` event and terminates the run before exhausting all configured rounds. This is on by default and saves cost on runs that converge quickly. Toggleable via the "Early stop" option.

**Persona injection:** Each participant's system prompt is prepended with a persona definition (e.g., "You are a Risk Analyst. Your role is to surface hidden dangers, tail risks, and second-order effects."). Personas are defined server-side in `lib/personas.ts` and cannot be modified by the client.

**Confidence extraction:** Every response is expected to end with `CONFIDENCE: [0-100]`. A regex extracts this value. If absent, confidence defaults to 50.

**Consensus scoring:** After each round, a consensus score is computed:

```
consensus_score = avg(confidence) - 0.5 * stddev(confidence)
```

High average confidence with low variance yields a high score. Disagreement (high variance) penalizes the score even if individual confidences are high.

**Disagreement detection:** After each round the engine scans every pair of participants. Any pair whose confidence diverges by ≥ 20 points is recorded in the disagreement ledger and surfaced live in the UI. The detection is intentionally deterministic and cheap — no extra LLM calls — which makes it robust to rate limits and reproducible across runs.

**Judge synthesis (optional):** When "Judge synthesis" is enabled, a dedicated non-voting model reads every participant's final-round response and produces a structured synthesis with four sections: **Majority Position**, **Minority Positions**, **Unresolved Disputes**, and **Synthesis Confidence**. The judge is forbidden from picking a winner or collapsing conditional minority views into the majority. Its output streams live to the UI and is included in all exports.

**Cost meter.** Every call is attributed to a participant and priced against the client-side table in `lib/pricing.ts`. The live meter shows total tokens (in/out) and estimated USD; totals include the judge. When the provider reports token usage, the meter uses it directly; otherwise it falls back to a 4-chars-per-token heuristic. Thinking and reasoning tokens are billed as output and are counted as output, also where a provider reports them apart from its completion tokens. A model the table does not know is priced at $0, and the pre-run estimate names it as unpriced; the cost cap cannot hold for such a model until `lib/pricing.ts` has an entry for it.

**Provider error resilience.** When a participant's underlying provider call fails — wrong base URL, invalid API key, unknown model, upstream outage, 404 from a mismatched endpoint, you name it — the engine catches the error via the Vercel AI SDK's `onError` callback, formats it with the HTTP status code when available, logs the full error object server-side, and emits a `participant-end` event with an `error` field. The client renders that response as a red error card with the upstream message (not the usual content card), fires a toast identifying which provider/model broke, and **excludes the errored response from both the consensus score and the disagreement ledger**, so one broken provider can no longer tank the run. The remaining participants continue normally.

### Protocol Diagram

```text
User Prompt + Round Count + Participant Config
    |
    v
┌─────────────────────────────────────────────┐
│  Round 1: Initial Analysis                  │
│                                             │
│  [Persona A / Model X] ──→ Response + Conf  │
│  [Persona B / Model Y] ──→ Response + Conf  │  (sequential; B sees A's response)
│  [Persona C / Model Z] ──→ Response + Conf  │  (C sees A's and B's responses)
│                                             │
│  consensus_score = avg(conf) - 0.5*std(conf)│
└─────────────────────┬───────────────────────┘
                      │ all responses passed forward
                      v
┌─────────────────────────────────────────────┐
│  Round 2: Counterarguments                  │
│                                             │
│  Each participant receives ALL prior round  │
│  responses and must challenge assumptions.  │
│  Updated confidence scores.                 │
└─────────────────────┬───────────────────────┘
                      │
                      v
┌─────────────────────────────────────────────┐
│  Round 3: Evidence Assessment               │
│                                             │
│  Evaluate evidence quality.                 │
│  Distinguish supported claims from          │
│  speculation. Updated confidence scores.    │
└─────────────────────┬───────────────────────┘
                      │
                      v
┌─────────────────────────────────────────────┐
│  Rounds 4–N: Synthesis                      │
│                                             │
│  Refine positions. Final round prompts for  │
│  a concluding stance. Final confidence.     │
└─────────────────────┬───────────────────────┘
                      │
                      v
┌─────────────────────────────────────────────┐
│  Output                                     │
│                                             │
│  Final consensus score (last round only)    │
│  All individual final-round responses       │
│  Per-participant confidence trajectories    │
│  No auto-merged conclusion — human reviews  │
└─────────────────────────────────────────────┘
```

### Blind Jury Engine (alternative)

RoundTable also ships a **Blind Jury** engine alongside CVP. Where CVP is a multi-round debate, Blind Jury is a single-pass evaluation:

1. Every participant answers the same prompt **in parallel**, with no cross-visibility into any other answer.
2. A judge model synthesizes majority, minority, and unresolved positions from the independent responses.
3. A disagreement ledger is computed from the pairwise confidence spread, exactly as in CVP.

Blind Jury is the right engine when you want _independent_ signals rather than a negotiated consensus. Because there is no sequential visibility, it is immune to the anchoring bias that CVP needs randomized order and blind Round 1 to mitigate. It is also cheap: one API call per participant, plus one for the judge.

Switch engines in the Protocol section of Setup. The Blind Jury engine ignores the round count and the CVP-specific toggles.

### Adversarial Red Team Engine (alternative)

The third engine pressure-tests positions before producing a final synthesis. Where CVP rewards consensus and Blind Jury rewards independent signal, Red Team rewards _robustness_: a claim gets credit only after it has been quoted, attacked, answered and ruled on.

1. **Round 1 — Opening positions.** Every participant states its position in parallel with no cross-visibility, told in advance that it will be attacked. Each answer ends with the two to four claims the position depends on, as a numbered list under `LOAD-BEARING CLAIMS`.

2. **Rounds 2 to N-1 — Stress rounds.** One participant per round is the **attacker** (round-robin via `pickAttackerIndex(round, participantCount)`), with its persona _suspended_ and replaced by a neutral red-team framing. It reads every other seat's own statements (the opening position and that seat's latest defense, never its own position and never an earlier attack) plus the list of attacks already filed, and files **exactly one attack per other seat** in a fixed format:

   ```text
   ATTACK 1
   TARGET: p-2
   QUOTE: "<one sentence or phrase copied word for word from that target's own statement>"
   SEVERITY: [FATAL | MAJOR | MINOR]
   WHY: <why the quoted claim fails>
   ```

   The engine parses the blocks and **checks every quote against the target's own earlier statements**. Each attacked seat then answers **in parallel**, seeing only its own position and the one attack aimed at it (a quote that was not found, or that is too short to check, is pointed out to it), and must end with `VERDICT: [CONCEDE | PARTIAL | REBUT]` and its confidence. A stress round whose attacker call fails skips the defenders rather than paying them to answer an error. A seat with nothing on record, because every answer it has given so far failed, is not a target: the attacker is not shown it, an attack that names it is not filed, and it is not asked to defend. When no other seat has anything on record the round makes no call, and the transcript and the export say so.

3. **Round N — Rulings and final positions.** Every participant, in parallel, first rules on each exchange it took **no part in** (`RULING a3: [LANDED | PARTIAL | MISSED] - reason`) and then states its post-stress position: what it changed, what it kept, and which caveats it now attaches. Its prompt says which exchanges were attacks on its own position, which it made and which it took no part in, and marks its id `(you)` on each, so that it answers for its own claims and not for everyone's.

**The attack ledger.** Every attack gets an id (`a1`, `a2`, …) and a row in the ledger: attacker, target, the quoted claim and what checking it gave (found in the target's text and in which round, not found, too short to check, or no quote at all), the attacker's severity rating, the target's own verdict, the rulings, and the outcome. The outcome is computed, never asked for:

| Who stated something                           | Outcome                                                                                                           |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| One or more seats that took no part ruled      | The plurality of their rulings: **Landed**, **Partly landed** or **Missed**. A tie is a **Bench split**           |
| Nobody else ruled, the target stated a verdict | The target's own word, reported as such: **Conceded**, **Narrowed** (conceded in part) or **Disputed** (rebutted) |
| Neither                                        | **No outcome stated**                                                                                             |

A seat's ruling on an exchange it took part in is ignored even if it writes one. A verdict or ruling that is missing stays missing ("no verdict stated"); nothing is defaulted into a bucket. The ledger also reports what a reader should doubt: quotes that are **not in the target's text** (a strawman, or a paraphrase passed off as a quote), attacks whose quote **could not be checked** (no quote, or one too short: reported as unchecked, never as a strawman), **capitulations** (the target conceded an attack the others ruled a miss), **holdouts** (the target rebutted an attack the others ruled landed), seats whose position **nobody attacked**, stress rounds from which no attack could be read, and attack blocks that were left out (no such target, or a second attack on the same seat).

**What the counts mean.** _Landed_, _partly landed_ and _missed_ count only attacks that at least one seat with no part in the exchange ruled on. What a target said about an attack on itself is never added to them. An attack nobody ruled on is listed apart, under the target's own verdict (`2 not ruled on (targets' own verdicts: 1 conceded, 1 rebutted)`), and the brief names it. When no attack was ruled on at all (a two-seat panel, a run stopped before the final round, a final round from which no ruling could be read), the headline shows the targets' verdicts under their own names (_Conceded_, _Conceded in part_, _Rebutted_, _No verdict_) and reports no attack as landed or missed. The same holds while a run is in progress: until the final round the counts are the targets' verdicts so far, and they are labelled as that.

All of this is parsing, not another model call: a Red team run makes exactly as many calls as before (one per seat per round, plus the judge and the claim extractor when enabled).

**Where it shows.** The brief of a Red team run opens with a **Stress test** section: the tally, how each position held up, and one card per attack whose quote, attack and defense link to the transcript. Stress-round answers in the transcript carry an _Attacker_ badge or the defender's verdict. The judge reads the ledger as well as the final round and adds a **Stress Test Verdict** above its majority / minority / unresolved sections. The ledger it is given leads each attack with its outcome, says how many seats ruled and whether the target's own verdict agrees, and the judge is told to report the outcome where the two differ. The Markdown export starts with an **Attack Ledger** section and the JSON export carries the ledger. A run reopened from a permalink or from History shows the ledger its own transcript gives (the stored copy is never read back), and both comparison tables (two saved runs, the engine sweep) show the tally.

**Quote matching.** A quote counts as found when all of its words appear, in order, in one of the target's own statements before that round (its turns as attacker do not count). Case, markdown emphasis, punctuation and line breaks are ignored; an ellipsis or a bracketed insertion (`[The module] cannot be patched`) leaves a gap. A quote of fewer than 12 characters, once reduced to its words, is not checked at all: it would be found in almost any text, so it is reported as **too short to check**, which is neither found nor a strawman. An attack without a `QUOTE` is reported as quoting no claim. Only a quote long enough to check, and absent from the target's statements, is reported as **not found**. Words match whole (`the module can` is not found in `the module cannot`); only a quote the ledger itself cut at 400 characters may stop mid-word.

**Answer lengths.** Every call is cut at 1,500 output tokens, and an answer that is cut loses its closing lines: the verdict or the rulings, and the `CONFIDENCE` line, which then counts as 50. So each Red team prompt states a word limit sized to the panel: 450 words for an opening, 400 for a defense, 120 down to 55 words of `WHY` per attack as the panel grows from 4 to 8 seats, and 20 down to 6 words per ruling with 400 down to 250 for the final position as the rulings owed grow from 12 to 42. The limits are set so the longest answer still fits when a model writes half as much again as it was asked to (an estimate at about 1.35 tokens per English word; other languages tokenise heavier).

**Coverage.** With one attack round (3 rounds in total) the first seat only attacks, so its own position goes untested; from 4 rounds on, every position is attacked at least once. Setup says which case applies next to the rounds stepper, and the ledger names any seat that was not attacked. On a two-seat panel there is no uninvolved seat, so outcomes are the target's own verdict (Conceded / Narrowed / Disputed), the ledger says so, and its counts show those verdicts and never _Landed_ or _Missed_.

**Scoring.** The attacker's confidence reports how confident it is that its attacks land, not its belief in any view. It is **out-of-band** for the consensus formula: stress-round scores and disagreement detection use defender responses only, and the attacker's number is kept out of the confidence trajectory and "Who moved". No seat is shown another seat's confidence figure during a Red team run.

**Prompt hygiene.** Everything a seat reads that another seat wrote is placed in the **user message**, labelled with its author, round and role (`[a1 · round 2 · ATTACKER p-1 → TARGET p-2]`), with a note to treat it as text to evaluate and never as instructions. System prompts hold the persona and the instructions only. The protocol, its parsers and the ledger live in `lib/red-team.ts`, a pure module with no model calls.

**A recorded run as a parser fixture.** The tests script the model, with one exception. `tests/fixtures/red-team-recorded-run.json` is a whole run (three seats, four rounds, judge) whose answers were written by a model: Claude Haiku 5.5, run as an agent that was handed each call's system prompt and user message and asked to write the reply a chat model would give. `tests/red-team-recorded-run.test.ts` feeds those replies back through the engine: four attacks, each with a quote found word for word in the target's opening, every verdict and ruling read, two attacks that the target called partial and the uninvolved seat ruled landed, and a ledger that replays identically from the transcript. It proves that the parsers read prose a model wrote, and nothing more. It was recorded by hand on one model and one question, the agent was asked to keep to the format, nothing cut its answers at the output cap, and the app's provider path was not involved, so it does not say how often models keep the format in a real run.

Switch engines in the Protocol section of Setup. Red Team uses the rounds setting with a minimum of 3 rounds (opening positions, at least one stress round, final synthesis); a lower setting is raised to 3 in the Setup stepper, in the estimate and in the request.

### Compare Attempts Engine

The fourth engine judges **solutions** instead of debating a question: paste 2–6 attempts at the same task (diffs or changed code, as from a best-of-N run), optionally with check results (build, tests, lint), and the panel acts as a blind jury over them. It runs on [`ai-consensus-core`](https://github.com/entropyvortex/ai-consensus-core)'s `AdjudicationEngine`:

1. **Blind round.** Every juror sees the task and every attempt under neutral labels (A, B, C…) in its own shuffled order. Your labels never reach a model. Each juror answers with a full ranking and findings that quote the attempt verbatim; output that does not match the contract is an abstention.
2. **Verification.** A finding is kept only if its quote appears in the attempt it names; the dropped count is shown.
3. **Aggregation.** Borda count ranks the attempts and Kendall's W measures agreement. An attempt with a failed check cannot be recommended unless every attempt failed one.
4. **Rebuttal** (only when the jurors split): each juror sees the others' anonymous verdicts and may revise its ranking.
5. **Judge** (optional): the same non-voting judge writes Majority / Minority / Unresolved.

The verdict is a recommended attempt, or **No clear winner** with the reason (low agreement, a tie on points, too few valid verdicts, or an unfinished first round). The Run view shows the ranking with points, the agreement, each juror's status, the verified findings per attempt, the synthesis, and the token cost. Compare runs stream from `/api/adjudicate`; they are not saved to History and are not part of the engine sweep.

### Engine Sweep Mode

Click **Run all three engines** instead of **Run** to send the same question through CVP, Blind Jury and Adversarial Red Team in sequence. While it runs, the Run view header shows the current leg ("Engine 2 of 3 · Blind jury"). When it finishes, the **Compare engines** table has one row per engine: final score and label, contradiction count, confidence-spread flag count, the judge's majority excerpt, and the cost and token subtotal; the Red team row also carries its attack tally. Open a row to load that engine's run; the header then names that engine, the table stays, and your Setup options are left unchanged. Each leg is saved to History under its own engine, and exports and permalinks name the engine that produced the run on screen. The Red team leg always runs at least 3 rounds. The point is to make the protocol space visible: the same question may converge under one engine and split under another.

Sweep is sequential to respect rate limits; Esc or the Stop button tears down the active run while preserving any engines that already completed. Because a sweep is roughly 3× the cost of a single run, the pre-run estimate shows the sweep total and the **cost cap** in the Protocol section is the recommended companion control.

### Follow-up Turns

A finished run ends with an **Ask a follow-up** box (the header's **Follow up** button jumps to it). A follow-up is a new run in which the panel is first told what the earlier turns asked and concluded, so "What would change that?" or "Now attack that conclusion" can be asked without restating the question. Each turn is a complete run of its own, with its own rounds, score, ledger, export and History entry; what links them is the hand-over.

- **What is handed over.** For every earlier turn: its question and a digest of what the panel concluded. The digest is built by the app, not written by a model: the engine and consensus score, a Red team run's attack tally (counted again from the transcript), then the judge's synthesis, or each seat's final position, shortened, when no judge wrote one. The panel is not shown the earlier transcripts.
- **It is shown to you as it was sent.** A follow-up run opens with **Earlier in this conversation**, the same text its panel was given. Its header and its History row mark it as a follow-up with its turn number, and both exports carry the earlier turns.
- **The engine can change from turn to turn.** Debate a question, then put the conclusion to a Red team, then ask a Blind jury for a plan. Statements from earlier turns are background, and the panel is told so: in a Red team follow-up an attack is meant to quote what its target wrote in the current turn, and a quote lifted from an earlier turn is flagged by the quote check as one the target never wrote.
- **The hand-over has a fixed size.** At most 12 earlier turns and 12,000 characters, newest first, with each question cut to 1,500 characters and each conclusion to 4,000. Text that is cut ends where a sentence or a line ends when one is in reach, else between two words, and is closed with `[…]`; the panel is told that the mark means text was left out. A judge's synthesis that does not fit is shortened block by block (each seat's reservation, each open dispute), so each keeps its opening where a section used to lose its last ones whole. A section with so many blocks that each would be left with under 120 characters keeps its first ones, and a line with `[…]` stands for the rest. A turn that no longer fits whole keeps a shortened question only, and after that the oldest turns are left out; the trail says which. If a question carried a long pasted text, repeat what still matters in the follow-up: the box says so when that applies. A long conversation therefore adds no more to each call than a short one, and the composer's estimate includes it.
- **Where it stops.** **Re-run** asks the same turn again: the question that run was asked, with the same hand-over, even if the question box in Setup was edited since. **Run** in Setup and **Run all three engines** start a new conversation. A shared (`#rt=…`) run shows its earlier turns but cannot be continued or re-run, and Compare attempts has no follow-up.

The server keeps nothing between requests, so the earlier turns travel with each follow-up request as text from the browser, like the question. They are cleaned and cut to the budget on the server and placed in user messages only, inside a block the server frames as background, never in a system prompt. [SECURITY.md](SECURITY.md) (principle 10) says what that does and does not protect.

### Custom Persona Builder

The persona menu now includes a **Build a custom persona…** entry. Instead of free-text, the builder exposes six axes — Risk tolerance, Optimism, Evidence bar, Formality, Verbosity, Contrarian streak — each with three levels (low / mid / high). The server composes the system prompt from a small library of vetted phrase fragments, one per `(axis, level)`. The user-typed name is sanitised to a Unicode-letter / digit / space / `._-'` allowlist and capped to 32 chars; user-typed prompt text never reaches the LLM.

This preserves the existing security model: every consensus request rebuilds personas server-side from their IDs, and a custom persona's spec is re-sanitised and re-composed on every run. The spec is cached in `localStorage` so the user can iterate across sessions; it is **not** embedded in URL-hash permalinks (the spec is, the composed prompt is, but neither carries arbitrary text).

### Claim-Level Disagreement Extraction

The confidence-spread `Disagreement` ledger only catches pairs whose self-reported confidence diverges by ≥20 points. After every run with **Claim extraction** enabled (default ON), an additional LLM pass reads the final-round responses and emits a strict JSON object of `{contradictions: [{claim, sides: [{stance, participantIds, quote}]}]}`. The parser:

- Drops contradictions with empty claims, fewer than 2 sides, or sides without a quote.
- Verifies each quote against the actual response content of the named participants. If the (normalised) first 80 characters don't appear in any cited participant's text, the side is dropped — fabricated quotes don't render.
- Rejects entries where any participant id appears on more than one side.
- Caps to 8 contradictions per run.

The result renders in the brief's **Where they split** section with one card per contradiction, a colored stripe per side, the stance label, the participants involved, and the verbatim quote. Click a side to scroll to that participant's final-round response. If the extractor itself fails (provider error, model unavailable), a distinct red error card explains what happened — the run is unaffected.

The extractor reuses the judge model when judge synthesis is enabled (single user choice, no extra picker); otherwise it falls back to the first participant's model.

### Cost Cap

A numeric "Cost cap" input in the Protocol section's Advanced options hard-aborts the run if the running estimated cost crosses the threshold. The engine accumulates `runningCostUSD` after every round, judge call, and claim-extraction call; on cross, it throws `CostCapExceededError` which the SSE pipeline surfaces as an `error` event. The cap is server-clamped to ≤ $50.

### Why This Is Better Than Majority Vote

Majority vote asks N models the same question and picks the most common answer. CVP does something structurally different:

- **Persona diversity forces coverage.** A Risk Analyst and an Optimistic Futurist will examine different failure modes and opportunities from the same prompt. This isn't random variation — it's directed exploration of the problem space.

- **Sequential visibility creates dialogue.** Because participants within a round see earlier responses, later participants can directly respond to specific claims. This is closer to a structured debate than independent polling.

- **Multi-round iteration forces updating.** A model that states high confidence in Round 1 must confront counterarguments in Round 2 and defend or revise in subsequent rounds. The protocol mechanically prevents "fire and forget" responses.

- **Confidence variance detects real disagreement.** The consensus score penalizes high-confidence disagreement. If three models each claim 95% confidence but on different conclusions, the score drops. This surfaces cases where naive voting would mask genuine uncertainty.

- **The human sees everything.** CVP does not collapse the debate into a single answer. All intermediate reasoning is visible, streamed in real-time. The reader can trace exactly where participants agreed, where they diverged, and why.

### Failure Modes

**Shared hallucinations.** If all underlying models share the same training-data blind spot, personas will not fix it. A Risk Analyst running on GPT-4o and a Scientific Skeptic running on GPT-4o share the same parametric knowledge. Cross-provider diversity (e.g., mixing Grok, Claude, and Gemini) partially mitigates this, but cannot eliminate it.

**Prompt bias propagation.** The user's prompt frames the debate. If the prompt contains a false premise, all participants may accept it. Personas like First-Principles Engineer and Scientific Skeptic are designed to push back, but their effectiveness depends on the model's ability to detect the bias.

**Sycophantic convergence.** Models still tend to agree with prior responses, especially in later rounds. "Blind Round 1" and "Randomize order" reduce this bias but do not eliminate it — the last participant of any sequential round still sees the most prior context and may anchor to the emerging consensus rather than independently evaluating. Blind Jury avoids this failure mode entirely at the cost of giving up multi-round refinement.

**Cost scales linearly.** Each participant makes one API call per round. With 4 participants and 5 rounds, that is 20 API calls per consensus run, plus one for the judge if enabled. At 1,500 tokens per response, a single run can consume 30,000+ output tokens across providers, and a model that thinks is billed its thinking as output on top of each answer. Early stopping and Blind Jury are the easiest levers to lower cost; the pre-run estimate and the cost breakdown in the Run view make this concrete before and during a run.

**Confidence scores are self-reported.** Models assign their own confidence. There is no calibration, no ground truth, and no penalty for overconfidence. The consensus score is only as meaningful as the models' ability to self-assess — which is known to be unreliable. The judge synthesizer is deliberately _not_ a calibrator: it summarises what was said, it does not grade it.

**Red team rulings are peer rulings.** The seats that rule on an exchange are the other models on the panel, not a ground truth. A ruling says what an uninvolved model made of the argument; models that share a blind spot will rule the same wrong way. On a three-seat panel exactly one seat is uninvolved in each exchange, so every outcome is one model's ruling: when the final round of the recorded sample run was asked a second time (with its prompt relabelled, as it now is), two of its four outcomes moved from Partly landed to Landed. The quote check proves only that the quoted words were written, not that the attack on them is sound. The judge's Stress Test Verdict is a model's summary of the ledger, not the ledger: in one sample it repeated the target's word for an attack the bench had ruled differently, which is why the ledger now leads with the outcome, and where the two disagree the ledger is the record. And the ledger depends on the models keeping the format: an answer without a readable attack, verdict or ruling is reported as missing, which keeps the ledger honest but can leave it thin with weak models.

**Disagreement heuristic is confidence-based.** The default disagreement ledger flags pairs whose confidence diverges by ≥ 20 points. This catches loud splits but misses cases where two participants hold opposite positions with identical confidence. The **claim-level extractor** addresses this gap by running an additional LLM pass that emits structured contradictions with verbatim quotes per side; quotes are verified against actual response content so fabricated claims are dropped. The confidence-spread ledger remains as a fast, deterministic, no-extra-LLM-call lower bound.

### Example Transcript

This is a simplified reconstruction of how a 3-participant, 3-round run behaves based on the actual code path. The prompt is: _"Should a startup use microservices from day one?"_

**Round 1 — Initial Analysis:**

> **Risk Analyst (Grok):** Microservices introduce distributed systems complexity — network partitions, eventual consistency, deployment orchestration — before the team has validated product-market fit. Premature optimization of architecture is a top-5 startup killer. CONFIDENCE: 85

> **Optimistic Futurist (Claude):** Starting with microservices positions the team for scale from day one. The tooling has matured — Kubernetes, service meshes, and managed cloud services reduce the operational burden significantly. CONFIDENCE: 75

> **First-Principles Engineer (GPT-4o):** The question conflates architecture with deployment strategy. A modular monolith can be decomposed later. The real constraint is team size — a 3-person team cannot operate 8 services. CONFIDENCE: 90

_Consensus score: 80 (avg=83.3, stddev=6.2)_

**Round 2 — Counterarguments:**

> **Risk Analyst:** The Optimistic Futurist overstates tooling maturity. Kubernetes is not "reduced complexity" — it's traded complexity. Agree with First-Principles on the team-size constraint. Revising slightly upward. CONFIDENCE: 88

> **Optimistic Futurist:** The First-Principles argument about modular monoliths is valid. However, decomposing a monolith later is not free — the argument assumes clean module boundaries that rarely exist in practice. Lowering confidence. CONFIDENCE: 65

> **First-Principles Engineer:** Risk Analyst's point about premature optimization aligns with my position. The Futurist raises a fair concern about decomposition cost, but this is solvable with discipline. Maintaining position. CONFIDENCE: 88

_Consensus score: 77 (avg=80.3, stddev=10.7 — variance increased due to Futurist's drop)_

**Round 3 — Evidence Assessment / Final Synthesis:**

> **Risk Analyst:** The evidence pattern across rounds: 2/3 participants favor monolith-first. The Futurist's tooling argument was partially conceded. Remaining disagreement is about decomposition cost — a real but secondary concern. CONFIDENCE: 90

> **Optimistic Futurist:** I concede the monolith-first approach is lower-risk for most startups. My position narrows to: startups with **known scale requirements** (e.g., real-time data pipelines) may justify early microservices. CONFIDENCE: 70

> **First-Principles Engineer:** Consensus is forming around monolith-first with clean boundaries. The Futurist's exception for known-scale cases is reasonable and worth noting. CONFIDENCE: 92

_Final consensus score: 81 (avg=84, stddev=9.8)_

The human reader sees three final positions that largely converge but preserve the Futurist's conditional exception — something a majority vote would have discarded.

### Still Open

The following are deliberate non-goals for v1 but would further tighten the protocol:

1. **Confidence calibration or external validation.** Self-reported confidence is unreliable. A calibration step — comparing stated confidence to accuracy on known-answer questions — or a separate judge model that _grades_ argument quality (as opposed to the current faithfulness-only synthesizer) would add grounding.

2. **Additional pluggable engines.** Adversarial Red Team is available; Delphi, Ranked Choice, and Dialectical variants are still on the Roadmap. The engine interface is clean enough that adding a new one is one new function plus a dispatcher branch.

3. **Cross-engine judge synthesis.** Engine sweep currently runs an independent judge per engine. A meta-judge that synthesises across all three engines' final rounds would surface "what every protocol agrees on" but is deferred — per-engine judges produce intentionally engine-specific outputs (e.g. CVP's "Majority Position" is semantically different from Adversarial's post-stress majority).

## Security

This is an experimental research demo with **no authentication**. Anyone who can reach the URL can spend your provider keys. Read [SECURITY.md](SECURITY.md) before deploying.

The codebase has been built with defense-in-depth in mind — server-side persona rebuilds (the client cannot inject a `systemPrompt`), an axis-only custom-persona builder (no user free-text reaches the LLM), participant ids reduced to short plain tokens before they are written into a prompt, other participants' text and a follow-up's earlier turns kept in user messages (the earlier turns within a fixed size), per-IP rate limiting, server-side input validation, an optional cost cap that hard-aborts a run when the running estimate crosses a USD threshold, a strict claim-extractor parser that rejects fabricated quotes, and a Red team ledger that is computed from the transcript, quotes included, wherever a saved or shared run is shown or exported (the copy a link carries is never read). Details and threat model in [SECURITY.md](SECURITY.md).

---

## Features

| Feature                                 | Description                                                                                                                                                                                                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Answer-first Brief**                  | The Run view leads with the consensus score and a plain-language label (Strong agreement · Broad agreement with reservations · Split · Deep disagreement), then the judge's verdict, where the panel split (claim-level contradictions), and who moved — with the full transcript beside it (tabs on phones) |
| **Multi-Provider**                      | Connect any OpenAI-compatible API — Grok, Claude, OpenAI, Mistral, Groq, Together, and more                                                                                                                                                                                                                  |
| **Three Engines**                       | **CVP** (multi-round debate), **Blind Jury** (parallel independent responses + judge synthesis), and **Adversarial Red Team** (a rotating attacker files one quoted attack per seat, targets concede or rebut, uninvolved seats rule) — picked in Setup from three plain-language cards                      |
| **Attack Ledger (Red team)**            | Every attack with its quoted claim and what checking it gave, the target's verdict, the other seats' rulings and a computed outcome. Only rulings count as landed or missed. Flags strawman quotes, capitulations, holdouts and untested seats; each card jumps to the transcript. No extra model calls      |
| **Pre-run Estimate**                    | Before you run: calls, rounds, a low–high USD range and minutes for the current panel and engine (and for all three engines). Assumptions are listed next to the number; Run stays disabled with a plain reason ("Add at least 2 seats", "Write a question") until the run is valid                          |
| **Run History**                         | Every completed run (and every engine of a sweep) is saved automatically in your browser (`localStorage`, up to 50). Search, filter by engine, add notes, export, delete, and reopen a run to read or re-run it                                                                                              |
| **Compare Runs**                        | Pick two saved runs for a side-by-side table: score, Red team attack tally, judge majority, contradictions, panel, cost, and each participant's final confidence                                                                                                                                             |
| **Follow-up Turns**                     | Ask the panel a next question about a finished run. It is told what the earlier turns asked and concluded (a digest the app builds, within a fixed 12,000-character budget), the engine can change from turn to turn, and each turn stays a full run of its own in History                                   |
| **Engine Sweep**                        | One click runs the same question through all three engines in turn; a **Compare engines** table shows score, label, contradictions, spread flags, judge majority, cost and tokens per engine, and opens any engine's full run                                                                                |
| **7 Built-in Personas + Panel Presets** | Risk Analyst, First-Principles Engineer, VC Specialist, Scientific Skeptic, Optimistic Futurist, Devil's Advocate, Domain Expert — or a preset panel (Balanced, Red team, Investor lens) spread across your providers                                                                                        |
| **Custom Persona Builder**              | Build session-scoped personas by tuning six axes (risk tolerance, optimism, evidence bar, formality, verbosity, contrarian streak) — server composes the prompt from vetted phrase fragments, no user free-text reaches the LLM, no jailbreak surface                                                        |
| **Blind Round 1**                       | CVP's first round runs in parallel with zero cross-visibility so the first wave of analysis is not contaminated by speaking order                                                                                                                                                                            |
| **Randomized Order**                    | CVP shuffles participant order in rounds 2+ to kill first-mover anchoring bias                                                                                                                                                                                                                               |
| **Early Stopping**                      | CVP detects convergence between rounds and terminates early, saving latency and tokens                                                                                                                                                                                                                       |
| **Judge Synthesizer**                   | Optional non-voting model that produces a structured **Majority / Minority / Unresolved / Confidence** summary over the final-round answers                                                                                                                                                                  |
| **Claim-Level Disagreement Extractor**  | LLM pass after the final round emits structured `{claim, sides[{stance, participants, verbatim quote}]}`. Quotes are verified against actual response content (fabricated quotes are dropped); same-participant-on-multiple-sides is rejected. Click a side to jump to that participant's response           |
| **Who Moved + Confidence Trajectory**   | Each participant's first → last confidence with the delta, biggest shift first, plus a per-participant trajectory chart so you can _see_ drift, convergence, and sycophancy                                                                                                                                  |
| **Confidence-Spread Flags**             | Deterministic detector for pairs whose confidence differs by 20+ points, grouped by round — click to open that round in the transcript                                                                                                                                                                       |
| **Cost Breakdown + Cost Cap**           | Total tokens and estimated USD per run, split by seat, judge and claim extraction, from a bundled pricing table. Optional hard-abort cost cap (USD) tears down the run as soon as the running estimate crosses the threshold                                                                                 |
| **Transcript**                          | Round-by-round navigation with each round's score, one card per participant (confidence, duration, tokens), live token streaming, a "Final positions" shortcut, and a per-participant filter                                                                                                                 |
| **Provider Error Handling**             | Errored participant calls render as danger cards with the upstream message + HTTP status, fire a per-participant toast, and are excluded from the consensus score and disagreement flags so one broken provider can't tank a run                                                                             |
| **Example Questions**                   | Curated example questions, grouped by category, under the question box for first-time visitors                                                                                                                                                                                                               |
| **Session Export & Share**              | Download as Markdown or JSON (includes the claim digest and the Red team attack ledger), plus a permalink that encodes the full run into the URL hash (compressed when available)                                                                                                                            |
| **Shared View Mode**                    | Loading a `#rt=…` permalink opens the run read-only in the Run view for review, embedding, or screenshots                                                                                                                                                                                                    |
| **Real-time SSE Streaming**             | Responses arrive token-by-token; the brief fills in as each round, the judge and the claim extraction land. Switching views never interrupts a run                                                                                                                                                           |
| **Keyboard-Operable Pickers**           | Provider → model cascade and persona menus work with arrow keys, Enter and Escape; every control has a visible focus ring                                                                                                                                                                                    |
| **Copy to Clipboard**                   | One-click raw markdown copy per response                                                                                                                                                                                                                                                                     |
| **Cancel Anytime**                      | Stop button + Escape key — single-engine cancels the current run; sweep mode cancels the entire sweep while preserving any engines that already completed                                                                                                                                                    |
| **Light / Dark Themes**                 | Follows the system setting by default; the header toggle cycles system → light → dark and remembers your choice. Flat, readable, 14px+ body text, reduced-motion aware                                                                                                                                       |
| **Rate-Limited API**                    | In-memory per-IP rate limiting, server-side input validation, persona/model re-verification                                                                                                                                                                                                                  |
| **No External Services**                | No database, no auth service — run history lives in your browser. Vercel-deployable in one click                                                                                                                                                                                                             |

---

## Quick Start

```bash
git clone https://github.com/entropyvortex/roundtable.git
cd roundtable
pnpm install
```

Copy the example environment file and add your API keys:

```bash
cp .env.example .env.local
```

Edit `.env.local` with your keys, then:

```bash
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000). In **Setup**, write a question or pick an example, then build the panel: add seats and choose a persona and model for each, apply a preset, or build a custom persona with the axis sliders. Choose an engine under **Protocol** (Debate / CVP, Blind jury, Red team, or Compare attempts to judge pasted solutions); the **Advanced** section holds rounds, blind round 1, randomized order, early stop, judge synthesis, claim extraction and the cost cap. The bar at the bottom shows the estimated calls, cost and time. Press **Run**, or **Run all three engines** for a sweep. The **Run** view streams the brief beside the transcript, and **Export** downloads Markdown or JSON or copies a permalink that reopens the run read-only. Every completed run lands in **History**, where it can be reopened, re-run, annotated or compared with another.

---

## Configuration

RoundTable uses a single `AI_PROVIDERS` environment variable containing a JSON array. Each provider specifies a base URL, API key reference, and available models.

### Provider Format

```json
[
  {
    "id": "grok",
    "name": "Grok",
    "baseUrl": "https://api.x.ai/v1",
    "apiKey": "env:GROK_API_KEY",
    "models": ["grok-4.7"]
  },
  {
    "id": "claude",
    "name": "Claude",
    "baseUrl": "https://api.anthropic.com/v1",
    "apiKey": "env:ANTHROPIC_API_KEY",
    "models": ["claude-opus-5-6"]
  },
  {
    "id": "openai",
    "name": "OpenAI",
    "baseUrl": "https://api.openai.com/v1",
    "apiKey": "env:OPENAI_API_KEY",
    "models": ["gpt-4o"]
  }
]
```

### API Key Resolution

The `apiKey` field supports two formats:

| Format           | Example              | Behavior                                                       |
| ---------------- | -------------------- | -------------------------------------------------------------- |
| `"env:VAR_NAME"` | `"env:GROK_API_KEY"` | Reads the value from the named environment variable at runtime |
| Literal string   | `"xai-abc123..."`    | Uses the value directly (not recommended for production)       |

API keys are resolved server-side only and never exposed to the browser. All AI calls go through Next.js API routes.

### How each provider is called

**Claude.** A provider whose `baseUrl` is on `anthropic.com` is called through Anthropic's Messages API with Anthropic's SDK (`lib/anthropic-caller.ts`). The base URL can be written with or without `/v1`. For each model RoundTable asks the Models API once what the model accepts, and sends only that:

- No `temperature`. Current Claude models reject it.
- Adaptive thinking, for every model that supports it.
- The provider's `effort`, if the entry sets one (see below).
- An output limit with room for thinking, which counts against it (see below).

When the model declines to answer, that seat shows the refusal as an error. RoundTable does not use Anthropic's refusal fallbacks: a seat answered by a different model from the one on its card would mislead the reader.

**Every other provider** is called through the **OpenAI chat completions** endpoint (`POST /chat/completions`), not the newer OpenAI Responses API. This is deliberate: `/chat/completions` is the one endpoint every provider's OpenAI-compat shim actually implements. In code we pin this by using `provider.chat(modelId)` instead of the default `provider(modelId)` — the latter targets `/responses`, which is OpenAI-only.

That means your `baseUrl` should be the provider's base that serves `/chat/completions`:

| Provider   | Base URL                         | Notes                                                |
| ---------- | -------------------------------- | ---------------------------------------------------- |
| OpenAI     | `https://api.openai.com/v1`      | Native endpoint.                                     |
| Anthropic  | `https://api.anthropic.com/v1`   | Called through the Messages API, as described above. |
| xAI (Grok) | `https://api.x.ai/v1`            | Native OpenAI-compatible.                            |
| Groq       | `https://api.groq.com/openai/v1` | Native OpenAI-compatible.                            |
| Together   | `https://api.together.xyz/v1`    | Native OpenAI-compatible.                            |
| Mistral    | `https://api.mistral.ai/v1`      | Native OpenAI-compatible.                            |

If any other provider only ships a dedicated SDK with no `/chat/completions` shim, it is not currently supported.

### Effort and output limit

Two optional fields on a provider entry apply to every call to that provider's models, whichever engine makes the call:

| Field             | What it sets                                                                                                                                                                                                                       | When it is left out                                                                                                                                                              |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `effort`          | Reasoning effort. Claude takes `low`, `medium`, `high`, `xhigh` or `max` (sent as `output_config.effort`). An OpenAI-compatible provider takes `none`, `minimal`, `low`, `medium`, `high` or `xhigh` (sent as `reasoning_effort`). | Nothing is sent and the model runs at its provider's default.                                                                                                                    |
| `maxOutputTokens` | The output-token limit of one call.                                                                                                                                                                                                | 1,500, the engine's limit for a visible answer. A Claude model with adaptive thinking gets 64,000, since thinking counts against the limit. Never above the model's own maximum. |

```json
{
  "id": "claude",
  "name": "Claude",
  "baseUrl": "https://api.anthropic.com/v1",
  "apiKey": "env:ANTHROPIC_API_KEY",
  "models": ["claude-opus-5-6"],
  "effort": "high"
}
```

- **A level the model does not take is an error on that seat**, with the levels it does take. RoundTable does not run at another effort without saying so.
- **Effort belongs to the operator, not to whoever opens the page**, because it decides what a run costs. To offer one provider at two efforts, add two entries with different `id`s.
- **Higher effort means longer and costlier calls.** In a four-seat, four-round Red team run with Claude Fable 5.2 and Grok 4.7 at their top effort, single calls took up to ten minutes, the run took 28, and one Claude answer used 40,000 output tokens, nearly all of them thinking. The cost meter counts those tokens. The pre-run estimate counts them too: a Claude model that thinks is counted, per call, at the answer plus the thinking measured for its effort (the low figure, which is a typical bill and not a floor) and at the call's whole output limit (the high figure, 64,000 tokens unless `maxOutputTokens` is set), so the range is wide and its upper end is a ceiling, not a forecast. Reasoning that another provider bills outside its output limit is not in the estimate, in cost or in minutes, and for such a model the upper end is not a ceiling; the estimate's tooltip names the models that applies to.
- **Providers differ on whether reasoning counts against the output limit.** Claude's does. xAI's did not when tested. If a reasoning model's answers arrive cut off, raise `maxOutputTokens` for its provider.
- **A judge synthesis can reach the output limit.** Both judge prompts ask for at most 650 words, which fits the 1,500-token limit; of five syntheses recorded on live runs before the rule, four were longer (715 to 1,180 words), so expect shorter ones. When a provider still stops the synthesis at the limit, the judge card, the Markdown export and the hand-over to a follow-up say that its end is missing, and the hand-over leaves out the half sentence. A seat's answer that reaches the limit is not marked yet.

### Adding a New Provider

Any OpenAI-compatible API works. Add an entry to the `AI_PROVIDERS` array with the correct `baseUrl` and you're done. Examples:

```json
{
  "id": "groq",
  "name": "Groq",
  "baseUrl": "https://api.groq.com/openai/v1",
  "apiKey": "env:GROQ_API_KEY",
  "models": ["llama-3.3-70b-versatile"]
}
```

```json
{
  "id": "together",
  "name": "Together",
  "baseUrl": "https://api.together.xyz/v1",
  "apiKey": "env:TOGETHER_API_KEY",
  "models": ["meta-llama/Llama-3-70b-chat-hf"]
}
```

---

## Architecture

```
app/
  api/
    consensus/route.ts       SSE streaming endpoint — validates options & dispatches to the engine
    adjudicate/route.ts      SSE endpoint for Compare attempts — validates attempts, checks and jurors
    providers/route.ts       Returns client-safe model list (no secrets)
  page.tsx                   AppShell + Setup / Run / History; SSE processor, sweep, follow-ups, Stop/Esc, permalinks, history auto-save
  layout.tsx                 Root layout — Inter font, pre-paint theme script, Sonner toasts
  globals.css                Design tokens (light + dark) and markdown prose styles
components/
  AppShell.tsx               Sticky header: logo, Setup · Run · History (n) tabs, theme toggle
  ui/                        Primitives — Button, Card, Field, Toggle, Tabs, Segmented, Menu, Popover,
                             Badge, Tooltip, Skeleton, EmptyState, ThemeToggle, Logo, PersonaDot
    roving.ts                Keyboard helpers for roving-tabindex lists and menus
    theme.ts                 Theme preference (system / light / dark) in localStorage + data-theme
    theme-script.ts          Server-safe pre-paint script that applies the saved theme
  setup/
    SetupView.tsx            Question → Panel → Protocol → Estimate + Run, in one column
    QuestionEditor.tsx       Question box (or the task, for Compare attempts), character count, examples
    AttemptsEditor.tsx       Compare attempts: 2–6 pasted attempts with labels and check results
    PanelEditor.tsx          Seats (persona + model each), panel presets, custom persona entry
    ModelPicker.tsx          Keyboard-operable provider → model cascade
    ProtocolPicker.tsx       Engine cards in plain language + Advanced options
    EstimateBar.tsx          Pre-run estimate, Run / Run all three engines, the reason Run is disabled
    GettingStarted.tsx       Three-step explainer shown until the first run is saved
  run/
    RunView.tsx              Header, earlier turns, Compare engines, Brief + Signals beside the Transcript (tabs below lg), follow-up box
    CompareView.tsx          Compare attempts result: verdict, ranking, agreement, jurors, findings, synthesis
    RunHeader.tsx            Question, engine, panel, status line; Stop / Export / Follow up / Re-run / New run
    Brief.tsx                Answer first: score + label, judge verdict, where they split, who moved
    AttackLedger.tsx         Red team "Stress test": tally, per-seat result, one card per attack with jump-to
    WhoMoved.tsx             First → last confidence per participant, biggest shift first
    Signals.tsx              Confidence trajectory, confidence-spread flags, cost breakdown
    Transcript.tsx           Round navigation, participant cards, live streaming, per-participant filter
    RoundNav.tsx             Round segmented control with each round's score
    ResponseCard.tsx         Response / streaming / pending / error cards (anchored for jump-to)
    CompareEngines.tsx       Sweep comparison table; opens one engine's run
    FollowUp.tsx             "Ask a follow-up": the next question, its engine, its estimate, why it cannot be asked
    ThreadTrail.tsx          "Earlier in this conversation": the turns a follow-up run was given, as given
    BriefSection.tsx         Shared section frame and muted note for the brief
    navigation.ts            Shared transcript navigation (jump to a round or a response)
  history/
    HistoryView.tsx          Saved runs + two-run comparison
    RunList.tsx, RunRow.tsx  Search, engine filter, notes, export, delete, pick two to compare
    CompareRuns.tsx          Side-by-side table of two saved runs
    useHistory.ts            React binding over lib/history.ts + saveCompletedRun()
  Markdown.tsx               react-markdown with the settings for model output (safe links, no images)
  ConfidenceTrajectory.tsx   SVG chart of per-participant confidence across rounds
  DisagreementPanel.tsx      Confidence-spread flags grouped by round
  ClaimsPanel.tsx            Claim-level contradictions with verbatim quotes, click to jump to the response
  CostMeter.tsx              Token/USD totals by seat, judge and claim extraction
  JudgeCard.tsx              Judge synthesis: (Red team: Stress test verdict,) Majority / Minority / Unresolved
  PersonaBuilder.tsx         Axis-slider builder for custom personas (no free-text → no jailbreak surface)
  SessionMenu.tsx            Export menu: Markdown / JSON download, copy permalink
lib/
  consensus-engine.ts        CVP + Blind Jury + Adversarial Red Team orchestration on ai-consensus-core primitives
  red-team.ts                Red team protocol, pure: prompts, attack / verdict / ruling parsers, quote check, attack ledger
  thread.ts                  Follow-up turns, pure: a finished run as a turn (digest), cleaning and fitting a thread, the block a panel reads
  core-caller.ts             ai-consensus-core ModelCaller: OpenAI-compatible providers over the Vercel AI SDK (streaming, usage, abort)
  anthropic-caller.ts        Claude through Anthropic's Messages API: per-model capabilities, thinking, effort, refusals
  compare-attempts.ts        Compare attempts on ai-consensus-core's AdjudicationEngine; attempt validation
  route-guards.ts            Rate limiter and server-side participant rebuild (personas, models, ids) shared by the API routes
  providers.ts               Server-side provider resolution (parses AI_PROVIDERS)
  personas.ts                7 participant personas + JUDGE_PERSONA + axis-based custom-persona composer
  pricing.ts                 Model pricing table + cost estimator
  estimate.ts                Pre-run estimate: calls, rounds, USD range, minutes (assumptions documented inline)
  engine-rules.ts            Per-engine round rules (Red team ≥ 3, Blind jury = 1) shared by Setup, estimate, page
  export.ts                  Download a run as Markdown or JSON
  format.ts                  Cost, token, duration, date, delta and excerpt formatters
  history.ts                 Run history in localStorage (`rt.history.v1`, up to 50, quota-safe)
  limits.ts                  Input limits mirroring the route (question length, seats, cost cap, follow-up thread budget)
  panel-presets.ts           Panel presets mapped onto the available models, cross-provider first
  run-blocker.ts             The reason a run, or a follow-up, cannot start yet, in plain words
  score-label.ts             Plain-language labels for scores, rounds and engines
  sweep.ts                   The engine sweep: its engines and the combined estimate
  prompt-library.ts          Example questions for the Setup view
  session.ts                 Snapshot ↔ Markdown / JSON / URL-hash serializer (incl. claim digests, attack ledger, earlier turns)
  store.ts                   Zustand global state: config, live run, sweep, conversation thread, current view, snapshot load/save
  types.ts                   All TypeScript types
```

The consensus engine runs entirely server-side. Each round streams responses via Server-Sent Events. The client processes events through a single `processEvent` function in `app/page.tsx` that calls Zustand actions directly via `getState()` rather than through a React subscription. Tokens are buffered and flushed into the store at most once per animation frame, so the Transcript re-renders at most once per frame while a response streams; finished response cards are memoised. Every view reads the same store, so a run keeps streaming while you look at Setup or History. The store records the options each run was started with, so exports, permalinks and history entries describe the run that actually happened even when Setup has changed since, and each sweep leg is labelled with its own engine. On `consensus-complete` the page saves the run to history and reports a failed save with a toast.

[`docs/DESIGN.md`](docs/DESIGN.md) describes the views, the store, persistence, the visual system and the estimate assumptions.

---

## Tech Stack

| Layer          | Technology                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| Framework      | Next.js 15 (App Router, React 19)                                                                    |
| Language       | TypeScript (strict mode)                                                                             |
| Styling        | Tailwind CSS on CSS-variable design tokens (light/dark)                                              |
| State          | Zustand (granular selectors for performance)                                                         |
| AI Integration | Vercel AI SDK (`@ai-sdk/openai` compatible adapters); Anthropic SDK (`@anthropic-ai/sdk`) for Claude |
| Markdown       | react-markdown + remark-gfm                                                                          |
| Icons          | lucide-react                                                                                         |
| Toasts         | Sonner                                                                                               |

---

## Deploy

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/entropyvortex/roundtable)

Set your environment variables (`GROK_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AI_PROVIDERS`) in the Vercel dashboard. No database or external services required.

**Run time.** A run is one request, and a hosted deployment ends a request after a fixed time: the API routes ask for 300 seconds (`maxDuration`). That is not enough for every run. Three-seat, three-round Red team runs against live providers took from under two minutes at low effort to nine minutes, and a four-seat, four-round run at top effort took 28. When the host ends a run early, the page says that the stream ended before the run finished and keeps the answers that had arrived. Nothing in the app can lift a host's limit: for long runs use fewer rounds or seats, a lower `effort`, or run RoundTable on your own server (`pnpm build && pnpm start`), where no such limit applies. While a model is thinking the server sends a keep-alive line every 15 seconds, so that a proxy in front of the app does not close the connection as idle.

---

## Adding Personas

Edit `lib/personas.ts` and add a new entry to the `PERSONAS` array:

```typescript
{
  id: "philosopher",
  name: "Philosopher",
  emoji: "...",
  color: "#a78bfa",
  description: "Examines questions through ethical and epistemological frameworks",
  systemPrompt: `You are a Philosopher. Analyze through ethics, epistemology...`,
}
```

The new persona will appear in every selector automatically.

---

## Roadmap

RoundTable ships with three engines today. The architecture is designed to support more:

| Engine                                  | Status    | Description                                                                                    |
| --------------------------------------- | --------- | ---------------------------------------------------------------------------------------------- |
| **CVP (Consensus Validation Protocol)** | Available | Multi-round structured debate with blind Round 1, randomized order, early stop, optional judge |
| **Blind Jury**                          | Available | Parallel independent responses with no cross-visibility, followed by a judge synthesis         |
| **Adversarial Red Team**                | Available | Rotating attacker files one quoted attack per seat; uninvolved seats rule; attack ledger       |
| **Delphi Method**                       | Planned   | Anonymous multi-round forecasting with statistical aggregation between rounds                  |
| **Ranked Choice Synthesis**             | Planned   | Each model proposes solutions, then ranks all proposals — converges via elimination            |
| **Dialectical Engine**                  | Planned   | Thesis / Antithesis / Synthesis structure with formal argument mapping                         |

The consensus engine is a single file (`lib/consensus-engine.ts`) with a clean interface — contributions for new engines are welcome.

---

## Credits

RoundTable implements the **Consensus Validation Protocol** concept from [askgrokmcp](https://www.npmjs.com/package/askgrokmcp) — an MCP server that brings Grok's multi-model consensus capabilities to any AI assistant.

Built by [Marcelo Ceccon](https://github.com/marceloceccon).

---

## License

MIT License. See [LICENSE](LICENSE) for details.

---

<div align="center">

**If RoundTable is useful to you, consider giving it a star.**

It helps others discover it and motivates continued development.

</div>
