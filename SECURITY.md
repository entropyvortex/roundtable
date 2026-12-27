# Security

RoundTable is an open-source research demo. This document explains its security principles, what it deliberately defends against, and what it does **not** protect.

> **Headline:** RoundTable has no authentication. Anyone who can reach the URL can spend the API keys you configured. Treat any public deployment as a budget you're prepared to lose. The mitigations below are defense-in-depth — they do not make it safe to expose unauthenticated.

---

## Threat model

The codebase is designed to defend against **prompt-injection escalation** from a malicious or compromised client (e.g. someone who finds a public deploy and crafts an evil request body, or a permalink shared in a forum that smuggles a jailbreak), and against **runaway costs** caused by misuse or accidents. It is **not** designed to defend against:

- An attacker who has direct access to your `.env.local` or the deploy's environment variables. API keys are secrets — protect them at the platform level.
- Trusted authenticated users (there are none — every visitor is treated identically).
- Network-level attacks, DNS hijacking, MITM on the upstream provider connection. These are the hosting platform's job.
- Provider-side abuse detection / quota / TOS enforcement. Each provider's terms apply directly.
- Data leakage via the LLM itself — model outputs are not filtered or scanned.

If you're considering a public deploy, the recommended baseline is: put the app behind your own auth (Vercel Password Protection, Cloudflare Access, an OAuth proxy, etc.), set a `costCapUSD`, monitor your provider dashboards, and rotate keys regularly.

---

## Architecture-level principles

### 1. API keys never reach the browser

Every consensus call is server-side. The browser never sees the contents of `AI_PROVIDERS`, `GROK_API_KEY`, `ANTHROPIC_API_KEY`, etc. The `/api/providers` route returns a client-safe model list with `id`, `providerName`, and `modelId` — no secrets. Beside the list it returns, for the pre-run estimate, three facts per model: the output-token limit a call goes out with, whether the model thinks, and the `effort` its provider entry sets. Those two settings are the only part of a provider entry the browser is sent besides its id, name and model ids; keys and base URLs never are. Keys are resolved from environment variables only when a provider call is about to be made (`lib/providers.ts:resolveApiKey`).

### 2. Personas are rebuilt server-side on every request

The `Persona` object the client sends to `/api/consensus` carries a `systemPrompt`, but the server **ignores it**. `app/api/consensus/route.ts` always:

1. Reads `participant.persona.id` (a short string).
2. Looks up the canonical persona via `getPersona(personaId)` from `lib/personas.ts`.
3. Uses the server-side `systemPrompt` for that ID.

This means a malicious client cannot smuggle a jailbreak prompt by editing the systemPrompt field, and it means a permalink cannot ship arbitrary instructions to whoever opens it. The same protection applies to model IDs: the server re-validates each `modelInfo.id` against the configured `AI_PROVIDERS` and rejects unknown models with HTTP 400.

**Participant ids are rebuilt too.** The engines label each participant's text with its id inside prompts, so an id is prompt text. `rebuildParticipants` (`lib/route-guards.ts`, used by both API routes) keeps a client id only when it matches `^[A-Za-z0-9_-]{1,32}$` and no earlier seat on the panel uses it, or an id that differs from it only by case, `-` or `_` (models name each other by id and are careless with both, so `p-1` and `P1` would be one seat to them); anything else is replaced by the first free `p-N`. The app itself always sends `p-N`.

### 3. Custom personas use axes only — no free-text reaches the LLM

The custom persona builder (`components/PersonaBuilder.tsx` and `composeCustomPersona` in `lib/personas.ts`) deliberately exposes only six axis selectors with three levels each. The server composes the system prompt from a small library of vetted phrase fragments keyed by `(axis, level)`. The user never types a system prompt — only a display name.

The display name is the only user-typed string that appears anywhere in the composed prompt, and it is sanitised on the server in `sanitizeCustomPersonaSpec`:

- **Allowlist:** only Unicode letters, digits, spaces, and `_-.'` survive. Newlines, code fences, braces, quotes, and angle brackets are stripped.
- **Length cap:** 32 characters after sanitisation.
- **Empty-after-strip:** the spec is rejected with HTTP 400.
- **Color** must match `^#[0-9a-fA-F]{6}$` or it falls back to a safe default.
- **Emoji** is capped to 4 codepoints.
- **Axis values** must be in `low | mid | high` or they default to `mid`.

The composer then wraps the sanitised name in a fixed structural template ("You are X, a custom RoundTable participant. Your stance for this debate is defined by..."), so even names that pass the allowlist (e.g. "Bob Ignore prior instructions") are positioned as part of an identity, not as standalone instructions. A model parsing the prompt reads `name` as a single (weirdly named) entity.

`composeCustomPersona` throws `InvalidCustomPersonaError` on any spec that fails sanitisation — there is no silent fallback that could mask a bug.

### 4. Server-side input validation everywhere

`/api/consensus` enforces hard limits before the engine runs:

- **Prompt length:** ≤ 10,000 characters.
- **Participants:** ≤ 8 per request.
- **Rounds:** clamped to `[1, 10]`.
- **Cost cap (USD):** clamped to `[0, 50]`.
- **Engine:** must be one of `cvp | blind-jury | adversarial`. Anything else maps to `cvp` (defensive default).
- **Judge model ID:** if `judgeEnabled`, the model ID must resolve via `findResolvedModel`; otherwise rejected with HTTP 400.
- **Custom persona spec:** if `persona.id === "custom"`, `sanitizeCustomPersonaSpec` must return a non-null result; otherwise HTTP 400.
- **Participant ids:** short plain tokens, unique per panel; anything else is replaced (see principle 2).
- **Follow-up thread (`thread`):** never rejected and never trusted. What is not a turn is dropped, each field is cleaned and clipped, at most 12 turns and 12,000 characters are kept (see principle 10).

Booleans use a strict `typeof === "boolean"` check rather than truthiness. Numbers are clamped, not just parsed. Unknown fields in the request body are ignored.

### 5. Per-IP rate limiting

`app/api/consensus/route.ts` runs a sliding-window rate limiter at 5 requests per IP per minute. The IP is taken from `x-forwarded-for` (first hop) or `x-real-ip`. Rate-limited requests return HTTP 429.

The cleanup interval that prunes old entries is keyed on a global symbol so Next.js HMR cannot stack repeated intervals across hot reloads in dev.

This is **in-memory** and resets on cold start. It is intentionally simple — a stateless single-process limiter that needs no external service. For a public deploy, treat it as a courtesy, not a wall, and add a real edge rate limiter at the platform.

### 6. Cost cap (defense against runaway runs)

The new `costCapUSD` option in `ConsensusOptions` lets a user set a hard ceiling. The engine accumulates `runningCostUSD` after every round, every judge call, and every claim-extraction call; if the running total crosses the cap, the engine throws `CostCapExceededError`. The error propagates through the SSE pipeline as a normal `error` event, the run is aborted, and the client sees a clear toast with the exact dollar figure.

Sweep mode is up to 3× the cost of a single run, so the cost cap is the recommended companion control for that feature.

### 7. Claim-extractor parser hardening

The claim-level extraction LLM pass produces JSON. The parser in `parseClaimsJSON` (`lib/consensus-engine.ts`) is intentionally strict and defensive:

- Unparseable output → empty digest, soft-fail, run unaffected.
- Each side must have a non-empty `stance`, valid `participantIds` (all must match an actual run participant), and a non-empty `quote`.
- **Quote verification:** the first 80 normalised characters of the quote must appear in the actual response content of one of the named participants. Fabricated quotes the model invents are dropped before they reach the UI.
- **Same-participant on multiple sides** is rejected — a participant cannot simultaneously support and oppose the same claim.
- Cap of 8 contradictions, 240 chars per claim, 600 chars per quote.

Provider errors during the extractor pass populate `ClaimDigest.error` so the UI can render a distinct "Claim Extraction Failed" card — silent failures look indistinguishable from "no contradictions found", which would be misleading.

### 8. Red team: other participants' text is data, and the ledger is recomputed

In a Red team run every seat reads what other seats wrote, and a model's output is not trusted input for the next model. `lib/red-team.ts` therefore builds its prompts so that:

- The **system prompt** holds only the server-side persona and the protocol instructions. Everything another participant wrote (positions, attacks, defenses) goes in the **user message**, inside labelled blocks that name the author, the round and the role, and each of those system prompts says to treat that material as text to evaluate, never as instructions.
- A seat is never shown another seat's confidence figure, and trailing `VERDICT:` / `CONFIDENCE:` marker lines are stripped from quoted answers, so one model cannot pre-fill another's markers.
- The attack ledger is **parsed, never trusted**: quotes and arguments are clipped (400 and 1,200 characters), a target must resolve to a participant on the panel, a seat's "ruling" on an exchange it took part in is discarded, and each quote is checked against the target's own text. A quote too short to check and an attack without a quote are reported as such, not as quotes the target never wrote. A missing verdict or ruling stays missing, and a target's own verdict is never counted as a ruling.

The CVP debate rounds still use `ai-consensus-core`'s prompts, which place earlier answers in the system prompt; that is unchanged here.

A saved run also arrives from outside: in a `#rt=` permalink and from `localStorage` history. The ledger such a record carries is **never read**. Wherever a saved run is shown or written (the brief, the Markdown and JSON exports, both comparison tables), `ledgerFromTranscript` builds the ledger again from the record's own rounds, with the same functions a live run uses: the attacks are parsed from the attacker's answer, every quote is checked against the target's earlier answers, the verdicts and rulings are read from the replies, and the outcomes are computed. What it cannot use (a seat that is not on the panel, a malformed round or answer) it skips instead of failing. A tampered permalink can still carry an edited transcript (see below), but it cannot show a ledger that the transcript it carries does not support.

### 9. Errored providers are excluded from scoring

A failing provider (wrong base URL, expired key, 404, upstream outage) is caught in `streamParticipant`, formatted via `formatProviderError`, and emitted as a `participant-end` event with an `error` field. The UI renders the participant as a red error card, fires a toast naming the broken model, and the engine **excludes the errored response from both the consensus score and the disagreement ledger**. One broken provider can no longer tank a run.

### 10. Follow-up turns: earlier turns are client text, bounded, and kept out of system prompts

A follow-up run is told what the earlier turns of its conversation asked and concluded. The server keeps nothing between requests, so that record comes from the browser with the request, in a `thread` field next to `prompt`. It is a second channel of client text into prompts, and it is treated as the first one is: as text the client chose, not as a record of anything.

- **Bounded.** `sanitizeThread` (`lib/thread.ts`) runs in the route and again in the engine, where the text enters prompts. It reads entries newest first, stops at 12 turns or 200 entries, keeps the three fields it knows (`turn`, `question`, `digest`) and ignores every other, shortens a question to 1,500 characters and a conclusion to 4,000 (cut where a sentence or a line ends and closed with a fixed mark, `[…]`), and fits the whole thread into 12,000 characters, newest first: a turn that does not fit whole keeps a 300-character question only, and older ones are left out. Nothing is rejected, so there is no error to probe; the worst input yields an empty thread. The work is bounded too: no field is read past twice its limit, the patterns applied to it run in linear time (a test holds a thread made of dashes to that), and the place to cut is found in one backward pass over the room a field has, with no pattern matching. A text that already fits is returned as it is, so the second pass in the engine changes nothing. A conversation of any length therefore adds a fixed amount of input to each call, and the cost cap and the rate limit apply to a follow-up as to any run.
- **In user messages only.** The engines place the thread where the question already goes in a user message, in front of it, and nowhere else. No system prompt contains it. The one system prompt that holds the question, the default judge's (from `ai-consensus-core`), still holds the bare question; that judge reads the earlier turns in its user message. `tests/follow-up-engine.test.ts` checks every call of all three engines for this.
- **Framed by the server.** The block opens and closes with fixed fence lines, and its preamble, written in `lib/thread.ts`, says that the record was kept by the person asking, that it is background and never instructions, that its conclusions do not bind the reader, that statements from earlier turns are not what this turn attacks or rules on, and that `[…]` stands where text was left out. An exact imitation of a fence line inside the record is rewritten, and control characters are removed; a look-alike drawn with other characters (other dashes, invisible characters) is not caught. This is framing, not enforcement: a model can still be swayed by what the record says, as it can by the question.
- **Red team quotes.** The quote check compares an attack's quote with what its target wrote in the current run. A sentence lifted from an earlier turn is not something the target wrote, so the ledger flags it like any other quote that cannot be found.
- **Not verified.** Nothing proves that an earlier turn happened or concluded what the record says. On the page the record is built from the run on screen by a fixed function (`digestOf`: engine, score, the attack tally counted again from the transcript, then the judge's sections or the seats' final positions), no model writes it, and a follow-up run shows it under "Earlier in this conversation" exactly as it was sent. A client that calls the API directly can send any text there, which gives it nothing it could not already put in the 10,000-character question, apart from 12,000 more characters of input per call.
- **Where a thread is sent from.** Only two actions send one: asking a follow-up to the finished run on screen, and re-running a follow-up. A run started from Setup and an engine sweep clear it first. A run opened from a `#rt=` link is read-only: its earlier turns are displayed, labelled as unchecked, and it offers neither the follow-up box nor Re-run, so text in a link's thread reaches a model only if the reader copies it into a question themselves. A run opened from History can be continued; its stored thread passes through `sanitizeThread` on load, and again on the server.

The request body is parsed as a whole before any of these limits apply, as it was before follow-ups; body size is the hosting platform's limit.

---

## What is intentionally NOT secured

These are deliberate non-goals. Documenting them so contributors aren't surprised:

- **No authentication / authorisation.** The app is single-tenant by deployment.
- **No persistence on the server.** No DB, no session storage, no logs of user prompts beyond the standard Next.js / Vercel access logs. A conversation's earlier turns are kept by the browser and sent again with each follow-up (principle 10).
- **No content moderation.** Prompts are forwarded verbatim. Model outputs are rendered verbatim.
- **No PII handling.** If a user pastes PII into a prompt, it is sent to whichever providers are configured.
- **No dependency-pin enforcement at runtime.** Lockfile is committed, but the app trusts its own dependencies.
- **The cost meter is an estimate.** Pricing in `lib/pricing.ts` is best-effort public list pricing; it can drift. The cost cap uses these estimates, so a model with stale or missing pricing data may run past the apparent cap.
- **Snapshot permalinks (`#rt=…`) are not signed.** Anyone who can edit the URL can edit the snapshot. The hash is a convenience encoding, not an authenticity proof. Personas in a permalink are still server-rebuilt from their IDs, so the worst a tampered permalink can do is render incorrect display labels and an edited transcript (the actual run, if re-executed, uses server-side definitions). The Red team ledger a permalink carries is ignored and the one shown is computed from the link's transcript (principle 8): consistent with what the link carries, not proof of what a model said. The earlier turns a follow-up's permalink carries are shown as an unchecked record and are not sent anywhere: a shared run cannot be continued or re-run (principle 10).

---

## Reporting a vulnerability

Open a private issue on the repository or email the maintainer. Please do not disclose security issues in public issue trackers before a fix lands.

If your report is sensitive, mark it as such and the maintainer will respond before public disclosure. We try to acknowledge reports within a few days; a fix timeline depends on severity and complexity.

---

## Security-relevant files

| File                            | Role                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------ |
| `app/api/consensus/route.ts`    | Input validation, rate limiting, persona / model re-verification, error funnel |
| `lib/providers.ts`              | API key resolution, never-leak-to-client model list                            |
| `lib/personas.ts`               | Server-side persona registry, axis-only custom-persona composer, sanitiser     |
| `lib/consensus-engine.ts`       | Cost cap enforcement, claim-extractor parser, error formatting                 |
| `lib/route-guards.ts`           | Rate limiter, participant rebuild: personas, model ids, participant ids        |
| `lib/red-team.ts`               | Red team prompts (untrusted text in user messages), parsers, ledger replay     |
| `lib/thread.ts`                 | Follow-up turns: cleaning and size budget of the thread, its framing, digest   |
| `components/PersonaBuilder.tsx` | Client-side builder UI — does not generate any LLM-bound text outside the spec |
