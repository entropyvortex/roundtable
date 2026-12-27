// ─────────────────────────────────────────────────────────────
// RoundTable — Pre-run size / cost / time estimate
// ─────────────────────────────────────────────────────────────
// Pure: no store, no network. Mirrors the call pattern of each engine
// in `lib/consensus-engine.ts` and prices it with `lib/pricing.ts`.
//
// ASSUMPTIONS (all deliberately simple; the UI labels the result "≈"):
//
// • Tokens: ~4 characters per token for the question text.
// • Every participant / judge / claims call writes an answer of ~1,200
//   output tokens ("typical"). The engine caps the answer at 1,500 tokens
//   per call (ENGINE_MAX_OUTPUT_TOKENS), which is the pessimistic figure.
//   (A Claude model that thinks is not held to 1,500: its answer shares
//   the larger limit with its thinking. Measured answers ran 600 to 2,200
//   tokens, so the figures for an answer stand.)
// • What a call is billed is not always its answer. The server sends, for
//   each model, the output limit a call goes out with and whether the model
//   thinks (`ModelOutputProfile`, from the same rule the caller applies):
//   – A model that thinks (a current Claude model) is billed its thinking
//     as output, and the thinking shares the call's limit with the answer
//     (64,000 tokens unless the provider entry sets its own). Typical: the
//     answer plus the thinking measured at the entry's effort
//     (THINKING_BY_EFFORT). Pessimistic: the limit, since nothing lower
//     bounds the bill.
//   – A model that reasons outside its limit (an xAI model): the limit
//     bounds only the answer, and the reasoning is billed as output on top
//     of it. Typical: the answer plus the reasoning measured at the
//     model's effort (REASONING_OUTSIDE_LIMIT_BY_EFFORT). Pessimistic: the
//     limit plus the most reasoning one call was seen to use. Nothing
//     bounds that reasoning, so for such a model the high figure is NOT an
//     upper bound.
//   – Any other model: typical is the answer, pessimistic is its limit
//     (1,500 unless the provider entry sets its own). Whether another
//     OpenAI-compatible provider bills reasoning outside the limit is not
//     known to the server, so such reasoning is NOT counted, in tokens or
//     in seconds; `uncountedReasoningModels` names the models whose entry
//     sets an effort.
//   – A model the server sent no profile for is counted as the second kind.
// • Each call's input = ~350 tokens of system prompt (persona + round
//   instructions + format rules) + the question + every prior response
//   the engine puts in context. A prior response costs its answer (1,200
//   typical, 1,500 pessimistic: thinking is billed once and never re-read)
//   plus ~20 tokens of "[Participant … | Confidence …]" framing. So later
//   rounds are more expensive than earlier ones.
// • Engines:
//   – Blind jury: 1 round, every participant answers once, in parallel,
//     with no shared context.
//   – Debate (CVP): participants × rounds. Round 1 is parallel with no
//     context when "blind round 1" is on; every other round is
//     sequential, so a speaker sees all earlier rounds plus, on average,
//     half of the current round ((N−1)/2 responses). Early stop can end
//     the run after round 2 at the earliest (only when rounds ≥ 3), so
//     minRounds = 2 with early stop, else the configured rounds.
//   – Red team: rounds × participants. Round 1 is parallel with no
//     context. Rounds 2…R−1 are one attacker, then the other seats in
//     parallel. A seat's position is shown as its opening plus, once it
//     has defended, its latest statement. The attacker reads the other
//     N−1 positions and one line per attack already filed; a defender
//     reads its own position and the one attack on it (the quote and the
//     argument are capped, ~450 tokens). The attacker rotates, so each
//     participant is charged the average. The final round is parallel:
//     every seat reads the N openings and every exchange (the attack and
//     the reply in full), one exchange per defender per attack round.
//   – Judge (if enabled with a model): +1 call reading the question and
//     every final-round response, plus the attack ledger on a Red team
//     run. Claim extraction (if enabled): +1 call reading the final-round
//     responses, on the judge model when the judge is on, else on the
//     first participant's model.
// • Cost range: low = minRounds at each model's typical output per call;
//   high = maxRounds at each model's limit. Models with no entry in the
//   pricing table count as $0 and are listed in `unpricedModels`.
//   The low figure is a typical bill, not a floor: thinking varies widely
//   from call to call (950 to 39,000 tokens at `max`), so a run with few
//   thinking calls can cost well under it. Of four measured runs, three
//   cost between the two figures and one, a two-round Debate, a third of
//   the low figure.
// • Time: ~25 s per call (≈1,200 tokens at ~60 tok/s plus first-token
//   latency); a call that thinks, or reasons outside its limit, takes the
//   seconds measured at its effort.
//   A parallel group costs its slowest call; sequential calls add up.
//   `estMinutes` is for maxRounds at typical output.

import { MAX_ROUNDS, MIN_ROUNDS } from "./engine-rules";
import { ENGINE_MAX_OUTPUT_TOKENS } from "./limits";
import { estimateCost, getModelPricing } from "./pricing";
import type { ConsensusOptions, ModelInfo, ModelOutputProfile } from "./types";

export const ESTIMATE_ASSUMPTIONS = {
  charsPerToken: 4,
  typicalOutputTokens: 1200,
  maxOutputTokens: ENGINE_MAX_OUTPUT_TOKENS,
  systemPromptTokens: 350,
  contextFramingTokens: 20,
  /** A Red team attack as its target reads it: quote (≤400 chars), argument (≤1,200 chars), framing. */
  attackTokens: 450,
  /** One line of the attacker's "already attacked" list: the quote and how the target answered. */
  attackListLineTokens: 130,
  secondsPerCall: 25,
} as const;

/**
 * A call that thinks, by the provider entry's effort: the output tokens billed
 * for thinking on top of the answer, and the seconds the call takes. Means of
 * live calls (seats and judges of Debate, Blind jury and Red team runs), each
 * sent with a 64,000-token limit:
 *
 * - `low`: Claude Fable 5.2, 7 calls. No thinking at all; 8 to 15 s.
 * - `high`: Claude Opus 5.6, 6 calls. About 280 tokens (100 to 630); 10 to 14 s.
 * - `max`: Claude Fable 5.2, 16 calls. 16,300 tokens (950 to 39,200); 165 s
 *   (18 to 360).
 *
 * `medium` and `xhigh` were not measured: each takes the measured level above
 * it, so it errs high. A call that thinks little is counted at the seconds of
 * any other call. One call at `max` can think for more than twice the mean:
 * the high figure of the range, which is the call's limit, covers that.
 */
export const THINKING_BY_EFFORT: Readonly<Record<string, { tokens: number; seconds: number }>> = {
  low: { tokens: 0, seconds: 25 },
  medium: { tokens: 300, seconds: 25 },
  high: { tokens: 300, seconds: 25 },
  xhigh: { tokens: 16_000, seconds: 165 },
  max: { tokens: 16_000, seconds: 165 },
};

/** No effort in the provider entry: the model's own default, which is `high` at most. */
const DEFAULT_THINKING = THINKING_BY_EFFORT.high;

/**
 * A call to a model that reasons outside its output limit (xAI), by reasoning
 * effort: the output tokens billed for reasoning on top of the answer
 * (`tokens`), the seconds the call takes, and the most reasoning one call was
 * seen to use (`most`, what the high figure counts, since no limit bounds it).
 * All measured on Grok 4.7 with a 1,500-token limit, on seats and judges of
 * Debate, Blind jury and Red team runs:
 *
 * - `low`: 3 calls. 500 tokens (200 to 960); 10 to 28 s.
 * - `high`: 12 calls at the model's default effort, which xAI's model list
 *   gives as `high`. 66 s (18 to 381). Their reasoning tokens were NOT
 *   recorded (the runs predate the meter that counts them), so `tokens` and
 *   `most` take `xhigh`'s figures and err high.
 * - `xhigh`: 17 calls. 5,700 tokens (850 to 27,100); 106 s (17 to 566).
 *
 * `medium` takes `high`'s figures; `none` and `minimal` take `low`'s. Other
 * xAI models are counted on these figures too. `max` cannot be sent to an
 * OpenAI-compatible provider (lib/core-caller.ts) and has no entry.
 */
export const REASONING_OUTSIDE_LIMIT_BY_EFFORT: Readonly<
  Record<string, { tokens: number; seconds: number; most: number }>
> = {
  none: { tokens: 500, seconds: 25, most: 1_000 },
  minimal: { tokens: 500, seconds: 25, most: 1_000 },
  low: { tokens: 500, seconds: 25, most: 1_000 },
  medium: { tokens: 5_700, seconds: 65, most: 27_000 },
  high: { tokens: 5_700, seconds: 65, most: 27_000 },
  xhigh: { tokens: 5_700, seconds: 105, most: 27_000 },
};

/** No effort known for the model: `high`, the default of xAI's current models. */
const DEFAULT_REASONING_OUTSIDE_LIMIT = REASONING_OUTSIDE_LIMIT_BY_EFFORT.high;

/** A model the server sent no profile for: the engine's limit, no thinking. */
const DEFAULT_PROFILE: ModelOutputProfile = {
  outputLimit: ESTIMATE_ASSUMPTIONS.maxOutputTokens,
  thinks: false,
};

/** How one model's calls are counted, when not at the default figures. */
export interface ModelOutputNote {
  /** Bare model id, as shown to the user. */
  modelId: string;
  thinks: boolean;
  /** True when the model's reasoning is billed on top of `outputLimit`. */
  reasonsOutsideLimit: boolean;
  effort?: string;
  /** Output tokens billed per call: the typical figure and the limit. */
  typicalOutputTokens: number;
  outputLimit: number;
  /**
   * Output tokens one call is counted at in the high figure: `outputLimit`,
   * plus the most reasoning seen on one call for a model that reasons outside
   * its limit (for which it is not a ceiling).
   */
  highOutputTokens: number;
}

export interface RunEstimate {
  /** Calls at `maxRounds`, including judge + claim extraction. */
  calls: number;
  /** Calls at `minRounds` (differs from `calls` only when early stop can fire). */
  minCalls: number;
  minRounds: number;
  maxRounds: number;
  estCostUSD: { low: number; high: number };
  /** Wall-clock minutes at `maxRounds`, one decimal. */
  estMinutes: number;
  /** Model ids with no pricing entry — they are counted as $0. */
  unpricedModels: string[];
  /** True when a cost cap is set and the high estimate is above it. */
  exceedsCostCap: boolean;
  /**
   * The models of this run whose calls are not counted at the default figures
   * (they think, they reason outside their limit, or their provider sets its
   * own output limit), one entry per model. Empty for a run counted the
   * default way throughout.
   */
  modelOutputs: ModelOutputNote[];
  /**
   * Models whose provider entry sets an effort and which neither think nor
   * are known to reason outside their limit: reasoning their provider may
   * bill outside the output limit is not in the estimate.
   */
  uncountedReasoningModels: string[];
}

/** Only `modelInfo.modelId` (pricing) and `modelInfo.id` (the output profile) are read. */
export type EstimateParticipant = {
  modelInfo: Pick<ModelInfo, "modelId"> & Partial<Pick<ModelInfo, "id">>;
};

/** Output profiles by `ModelInfo.id`, as the server sends them with the model list. */
export type OutputProfiles = Readonly<Record<string, ModelOutputProfile>>;

type Scenario = "typical" | "high";
export type EstimateOptions = Pick<
  ConsensusOptions,
  "engine" | "rounds" | "blindFirstRound" | "earlyStop" | "judgeEnabled"
> &
  Partial<Pick<ConsensusOptions, "judgeModelId" | "extractClaimsEnabled" | "costCapUSD">>;

interface PlannedCall {
  /** Id passed to the pricing lookup (may be a composite `provider:model`). */
  modelId: string;
  /** Id shown to the user in `unpricedModels`. */
  displayId: string;
  /** How the model's calls are counted. */
  profile: ModelOutputProfile;
  input: number;
  /** Output tokens billed: the answer and, for a model that thinks, the thinking. */
  output: number;
}

interface Plan {
  calls: PlannedCall[];
  /** Wall-clock seconds: a parallel group costs its slowest call, sequential calls add up. */
  seconds: number;
}

function thinkingFor(profile: ModelOutputProfile): { tokens: number; seconds: number } {
  return (profile.effort && THINKING_BY_EFFORT[profile.effort]) || DEFAULT_THINKING;
}

/** Reasoning billed on top of the limit, or null for a model that has none. */
function reasoningOutsideLimit(
  profile: ModelOutputProfile,
): { tokens: number; seconds: number; most: number } | null {
  if (!profile.reasonsOutsideLimit || profile.thinks) return null;
  return (
    (profile.effort && REASONING_OUTSIDE_LIMIT_BY_EFFORT[profile.effort]) ||
    DEFAULT_REASONING_OUTSIDE_LIMIT
  );
}

/**
 * Output tokens one call to the model is billed: the typical figure, or the
 * most it is counted at. What the limit bounds (the answer and, for a model
 * that thinks, its thinking) stops at the limit; reasoning billed outside the
 * limit is added after it.
 */
function billedOutput(profile: ModelOutputProfile, scenario: Scenario): number {
  const outside = reasoningOutsideLimit(profile);
  if (scenario === "high") return profile.outputLimit + (outside ? outside.most : 0);
  const typical =
    ESTIMATE_ASSUMPTIONS.typicalOutputTokens + (profile.thinks ? thinkingFor(profile).tokens : 0);
  return Math.min(typical, profile.outputLimit) + (outside ? outside.tokens : 0);
}

function secondsPerCall(profile: ModelOutputProfile): number {
  if (profile.thinks) return thinkingFor(profile).seconds;
  return reasoningOutsideLimit(profile)?.seconds ?? ESTIMATE_ASSUMPTIONS.secondsPerCall;
}

function clampRounds(n: number): number {
  if (!Number.isFinite(n)) return MIN_ROUNDS;
  return Math.max(MIN_ROUNDS, Math.min(MAX_ROUNDS, Math.round(n)));
}

/** Strip the `provider:` prefix from a composite judge id (`ModelInfo.id`) for display. */
function bareModelId(id: string): string {
  const i = id.indexOf(":");
  return i >= 0 ? id.slice(i + 1) : id;
}

function roundBounds(options: EstimateOptions): { minRounds: number; maxRounds: number } {
  if (options.engine === "blind-jury") return { minRounds: 1, maxRounds: 1 };
  if (options.engine === "compare-attempts") return { minRounds: 1, maxRounds: 2 };
  const rounds = clampRounds(options.rounds);
  if (options.engine === "cvp" && options.earlyStop && rounds >= 3) {
    return { minRounds: 2, maxRounds: rounds };
  }
  return { minRounds: rounds, maxRounds: rounds };
}

function planRun(
  participants: readonly EstimateParticipant[],
  options: EstimateOptions,
  rounds: number,
  scenario: Scenario,
  promptTokens: number,
  profiles: OutputProfiles,
): Plan {
  const A = ESTIMATE_ASSUMPTIONS;
  const n = participants.length;
  const base = A.systemPromptTokens + promptTokens;
  // An earlier answer as a later call reads it: the answer only, never the thinking.
  const answerTokens = scenario === "high" ? A.maxOutputTokens : A.typicalOutputTokens;
  const perResponse = answerTokens + A.contextFramingTokens;
  const profileOf = (id: string | undefined) => (id && profiles[id]) || DEFAULT_PROFILE;
  const seats = participants.map((p) => profileOf(p.modelInfo.id));
  const seatSeconds = seats.map(secondsPerCall);
  // Every seat at once takes as long as the slowest; a seat picked in turn takes the average.
  const slowestSeat = Math.max(...seatSeconds);
  const everySeatInTurn = seatSeconds.reduce((a, b) => a + b, 0);
  const calls: PlannedCall[] = [];
  let seconds = 0;

  /** One call per participant; `extraTokens` is context that is not a whole response. */
  const everyone = (contextResponses: number, extraTokens = 0) => {
    participants.forEach((p, i) => {
      calls.push({
        modelId: p.modelInfo.modelId,
        displayId: p.modelInfo.modelId,
        profile: seats[i],
        input: Math.round(base + contextResponses * perResponse + extraTokens),
        output: billedOutput(seats[i], scenario),
      });
    });
  };
  /** One call outside the panel (the judge, claim extraction). */
  const single = (id: string, displayId: string, input: number) => {
    const profile = profileOf(id);
    calls.push({
      modelId: id,
      displayId,
      profile,
      input: Math.round(input),
      output: billedOutput(profile, scenario),
    });
    seconds += secondsPerCall(profile);
  };
  // Red team: one exchange (an attack and its reply) per defender per attack round.
  const exchanges = options.engine === "adversarial" ? (n - 1) * Math.max(0, rounds - 2) : 0;

  if (options.engine === "blind-jury") {
    everyone(0);
    seconds += slowestSeat;
  } else if (options.engine === "compare-attempts") {
    // Every juror reads the task and every attempt (in the prompt length);
    // a rebuttal round adds the other jurors' verdicts.
    for (let r = 1; r <= rounds; r++) {
      everyone(r === 1 ? 0 : n - 1);
      seconds += slowestSeat;
    }
  } else if (options.engine === "adversarial") {
    everyone(0); // round 1, parallel
    seconds += slowestSeat;
    for (let r = 2; r < rounds; r++) {
      // A position is the opening plus, from the second attack round on, the latest statement.
      const blocks = r === 2 ? 1 : 2;
      // The attacker reads N−1 positions and the list of attacks so far; each of
      // the N−1 defenders reads its own position and one attack. The attacker
      // rotates, so charge each participant the average of the N calls.
      const attackerReads = (n - 1) * blocks;
      const defendersRead = (n - 1) * blocks;
      const extra = (r - 2) * (n - 1) * A.attackListLineTokens + (n - 1) * A.attackTokens;
      everyone((attackerReads + defendersRead) / n, extra / n);
      // The attacker (a seat in turn), then the defenders at once.
      seconds += everySeatInTurn / n + (n > 1 ? slowestSeat : 0);
    }
    if (rounds >= 2) {
      // Final synthesis, parallel: every opening, then every exchange.
      everyone(n + exchanges, exchanges * A.attackTokens);
      seconds += slowestSeat;
    }
  } else {
    for (let r = 1; r <= rounds; r++) {
      if (r === 1 && options.blindFirstRound) {
        everyone(0);
        seconds += slowestSeat;
      } else {
        everyone((r - 1) * n + (n - 1) / 2);
        seconds += everySeatInTurn;
      }
    }
  }

  const judgeId = options.judgeEnabled && options.judgeModelId ? options.judgeModelId : null;
  if (judgeId) {
    // A Red team judge also reads the ledger: one entry per attack.
    single(judgeId, bareModelId(judgeId), base + n * perResponse + exchanges * A.attackTokens);
  }
  if (options.extractClaimsEnabled && options.engine !== "compare-attempts") {
    const first = participants[0].modelInfo;
    const input = A.systemPromptTokens + n * perResponse;
    if (judgeId) single(judgeId, bareModelId(judgeId), input);
    else {
      // The first seat's model: priced by its bare id, profiled by its composite id.
      const profile = seats[0];
      calls.push({
        modelId: first.modelId,
        displayId: first.modelId,
        profile,
        input: Math.round(input),
        output: billedOutput(profile, scenario),
      });
      seconds += secondsPerCall(profile);
    }
  }

  return { calls, seconds };
}

function planCost(plan: Plan): number {
  return plan.calls.reduce((sum, c) => sum + estimateCost(c.modelId, c.input, c.output), 0);
}

/**
 * Estimate how many calls a run will make, what it will cost and how long
 * it will take. See the assumptions at the top of this file.
 *
 * @param participants  the panel (`modelInfo.modelId` and `modelInfo.id` are read)
 * @param options       the run options from the store
 * @param promptLength  length of the question in characters (default 0)
 * @param profiles      the output profiles the server sent with the model list
 *                      (default none: every call at the engine's figures)
 */
export function estimateRun(
  participants: readonly EstimateParticipant[],
  options: EstimateOptions,
  promptLength = 0,
  profiles: OutputProfiles = {},
): RunEstimate {
  const { minRounds, maxRounds } = roundBounds(options);
  if (participants.length === 0) {
    return {
      calls: 0,
      minCalls: 0,
      minRounds,
      maxRounds,
      estCostUSD: { low: 0, high: 0 },
      estMinutes: 0,
      unpricedModels: [],
      exceedsCostCap: false,
      modelOutputs: [],
      uncountedReasoningModels: [],
    };
  }

  const A = ESTIMATE_ASSUMPTIONS;
  const promptTokens = Math.ceil(Math.max(0, promptLength) / A.charsPerToken);
  const low = planRun(participants, options, minRounds, "typical", promptTokens, profiles);
  const high = planRun(participants, options, maxRounds, "high", promptTokens, profiles);
  const typical = planRun(participants, options, maxRounds, "typical", promptTokens, profiles);

  const unpriced = new Set<string>();
  const outputs = new Map<string, ModelOutputNote>();
  const uncountedReasoning = new Set<string>();
  for (const c of high.calls) {
    const p = getModelPricing(c.modelId);
    if (p.input === 0 && p.output === 0) unpriced.add(c.displayId);
    const { thinks, effort, outputLimit } = c.profile;
    const outside = reasoningOutsideLimit(c.profile) !== null;
    if (thinks || outside || outputLimit !== A.maxOutputTokens) {
      outputs.set(`${c.displayId}\n${thinks}\n${outside}\n${effort ?? ""}\n${outputLimit}`, {
        modelId: c.displayId,
        thinks,
        reasonsOutsideLimit: outside,
        ...(effort !== undefined ? { effort } : {}),
        typicalOutputTokens: billedOutput(c.profile, "typical"),
        outputLimit,
        highOutputTokens: billedOutput(c.profile, "high"),
      });
    }
    if (!thinks && !outside && effort !== undefined) uncountedReasoning.add(c.displayId);
  }

  const lowCost = planCost(low);
  const highCost = planCost(high);
  const cap = options.costCapUSD ?? 0;

  return {
    calls: high.calls.length,
    minCalls: low.calls.length,
    minRounds,
    maxRounds,
    estCostUSD: { low: lowCost, high: highCost },
    estMinutes: Math.round((typical.seconds / 60) * 10) / 10,
    unpricedModels: [...unpriced],
    exceedsCostCap: cap > 0 && highCost > cap,
    modelOutputs: [...outputs.values()],
    uncountedReasoningModels: [...uncountedReasoning],
  };
}

function formatCost(est: RunEstimate): string {
  const { low, high } = est.estCostUSD;
  const partial = est.unpricedModels.length > 0;
  if (high === 0 && partial) return "cost n/a";
  if (high < 0.01) return partial ? "<$0.01+" : "<$0.01";
  const lo = low.toFixed(2);
  const hi = high.toFixed(2);
  const range = lo === hi ? `~$${hi}` : `~$${lo}–${hi}`;
  return partial ? `${range}+` : range;
}

/**
 * One-line summary, e.g. `"≈ 12 calls · ~$0.40–0.90 · ~3 min"`.
 * - Calls show a range (`≈ 8–12 calls`) when early stop could end the run sooner.
 * - Cost: `<$0.01` for tiny runs; `cost n/a` when no model in the run is priced;
 *   a trailing `+` when some (but not all) models are unpriced, i.e. a lower bound.
 * - Time: `<1 min` below one minute, else rounded minutes.
 */
export function formatEstimate(est: RunEstimate): string {
  const callWord = (n: number) => (n === 1 ? "call" : "calls");
  const calls =
    est.minCalls === est.calls
      ? `≈ ${est.calls} ${callWord(est.calls)}`
      : `≈ ${est.minCalls}–${est.calls} ${callWord(est.calls)}`;
  const minutes = est.estMinutes < 1 ? "<1 min" : `~${Math.round(est.estMinutes)} min`;
  return `${calls} · ${formatCost(est)} · ${minutes}`;
}
