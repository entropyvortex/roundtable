// ─────────────────────────────────────────────────────────────
// RoundTable — Consensus Engine (Server-side)
// ─────────────────────────────────────────────────────────────
// Orchestrates multi-round, multi-AI consensus using SSE
// streaming. Dispatches between engines and wires in the
// optional Judge synthesizer and cost meter.
//
// Engines:
//   cvp          — Consensus Validation Protocol (multi-round debate)
//   blind-jury   — Parallel independent responses + judge synthesis
//   adversarial  — Adversarial Red Team: a rotating attacker files one
//                  quoted attack per other seat; the targets concede or
//                  rebut; the uninvolved seats rule in the final round.
//                  The protocol (prompts, parsers, attack ledger) is in
//                  ./red-team; this file only drives its rounds.
//
// Protocol primitives come from ai-consensus-core: the round prompts,
// confidence parsing, consensus score, disagreement detection, judge
// prompts and section parsing, the claim extractor and the cost-cap
// error. Every model call goes through the core `ModelCaller` adapter
// in ./core-caller (Vercel AI SDK). The three orchestration loops below
// stay here: Blind jury and Red team have no core equivalent, and CVP
// keeps Roundtable's 1-seat runs and trailing-marker confidence, which
// `ConsensusEngine.run()` does not offer (see the PR notes).
//
// All engines accept an optional AbortSignal and forward it to
// every provider call.
//
// A follow-up run also gets the earlier turns of its conversation
// (./thread). They are client text, so they go where the question goes
// in a user message and nowhere else: `briefing` below gives each engine
// the question as its seats read it (`ask`), and the one place the
// question enters a system prompt, the default judge's, keeps the bare
// question and reads the earlier turns in its user message.

import {
  assertWithinCostCap,
  buildJudgeSystemPrompt,
  buildJudgeUserPrompt,
  buildParticipantSystemPrompt,
  consensusScore,
  CostCapExceededError,
  detectDisagreements as coreDetectDisagreements,
  extractClaims,
  extractJudgeSection,
  extractTrailingConfidence,
  getRoundMeta as coreGetRoundMeta,
  parseClaimsJSON,
  shuffle,
  type Participant as CoreParticipant,
  type ParticipantResponse as CoreResponse,
  type TokenUsage as CoreUsage,
} from "ai-consensus-core";
import type {
  Participant,
  RoundType,
  ConsensusEvent,
  RoundResponse,
  ConsensusOptions,
  Disagreement,
  JudgeResult,
  ClaimDigest,
  RedTeamRole,
  ThreadTurn,
  TokenUsage,
} from "./types";
import { createVercelCaller } from "./core-caller";
import { ENGINE_MAX_OUTPUT_TOKENS, JUDGE_LENGTH_RULE } from "./limits";
import { findResolvedModel } from "./providers";
import { JUDGE_PERSONA } from "./personas";
import { addUsage, estimateCost, ZERO_USAGE } from "./pricing";
import { buildThreadContext, questionWithThread, sanitizeThread, turnNumber } from "./thread";
import {
  attackableSeats,
  buildAttackerSystemPrompt,
  buildAttackerUserPrompt,
  buildDefenderSystemPrompt,
  buildDefenderUserPrompt,
  buildFinalSystemPrompt,
  buildFinalUserPrompt,
  buildOpeningSystemPrompt,
  buildRedTeamJudgeUserPrompt,
  emptyLedger,
  fileAttacks,
  formatLedgerTally,
  markRoundUnparsed,
  pickAttackerIndex,
  recordDefenses,
  recordRulings,
  RED_TEAM_JUDGE_SYSTEM_PROMPT,
  rulingIdsFor,
  summarizeLedger,
} from "./red-team";

export { CostCapExceededError, parseClaimsJSON, shuffle };

const MAX_OUTPUT_TOKENS = ENGINE_MAX_OUTPUT_TOKENS;
const EARLY_STOP_DELTA_THRESHOLD = 3; // consensus score delta below this = converged

/** Throw `CostCapExceededError` when the running cost crosses the cap. */
const enforceCostCap = assertWithinCostCap;

// ── Follow-up turns ────────────────────────────────────────

/**
 * How a run reads its question. `ask` is for user messages: the earlier
 * turns, then the question (or the question alone on a first turn).
 * `context` is the earlier turns alone, null on a first turn.
 */
interface Briefing {
  context: string | null;
  ask: string;
}

function briefing(prompt: string, thread: readonly ThreadTurn[]): Briefing {
  const context = buildThreadContext(thread);
  return {
    context,
    ask: context ? questionWithThread(context, prompt, turnNumber(thread)) : prompt,
  };
}

// ── Core shape adapters ────────────────────────────────────

/**
 * Core participant for prompts. `modelId` is the display label
 * `provider/model`, so core's judge and claim prompts read exactly as
 * Roundtable's did (`Persona (Provider/model)`).
 */
function toCoreParticipant(p: Participant): CoreParticipant {
  return {
    id: p.id,
    modelId: `${p.modelInfo.providerName}/${p.modelInfo.modelId}`,
    persona: p.persona,
  };
}

/** Core response shape for prompts and stats (only the read fields matter). */
function toCoreResponse(r: RoundResponse): CoreResponse {
  return {
    participantId: r.participantId,
    modelId: "",
    personaId: "",
    round: r.roundNumber,
    phase: "initial-analysis",
    content: r.content,
    confidence: r.confidence,
    ...(r.error ? { error: r.error } : {}),
    startedAt: 0,
    completedAt: 0,
    durationMs: 0,
  };
}

/** Roundtable usage (with USD estimate) from core usage. */
function withCost(resolvedModelId: string, usage: CoreUsage | undefined): TokenUsage | undefined {
  if (!usage) return undefined;
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    estimatedCostUSD: estimateCost(resolvedModelId, usage.inputTokens, usage.outputTokens),
  };
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

// ── Round definitions and prompts (core) ───────────────────

function getRoundMeta(
  roundNumber: number,
  totalRounds: number,
): { type: RoundType; label: string } {
  const { phase, label } = coreGetRoundMeta(roundNumber, totalRounds);
  return { type: phase, label };
}

function buildRoundSystemPrompt(
  persona: string,
  roundType: RoundType,
  roundNumber: number,
  totalRounds: number,
  previousResponses: RoundResponse[],
): string {
  return buildParticipantSystemPrompt({
    personaSystemPrompt: persona,
    phase: roundType,
    round: roundNumber,
    totalRounds,
    previousResponses: previousResponses.map(toCoreResponse),
  });
}

function buildBlindJurorSystemPrompt(persona: string): string {
  return `${persona}

You are participating in a BLIND JURY. Every juror is answering the prompt independently and simultaneously. You have no visibility into other jurors' responses. Give your most complete, considered analysis now — there is no second round.

IMPORTANT: End your response with a line in exactly this format:
CONFIDENCE: [number 0-100]`;
}

function buildJudgeContext(finalResponses: RoundResponse[], participants: Participant[]): string {
  return buildJudgeUserPrompt({
    finalResponses: finalResponses.map(toCoreResponse),
    participants: participants.map(toCoreParticipant),
  });
}

// ── Extraction and scoring (core) ──────────────────────────

/** Last `CONFIDENCE: NN` marker followed by digits (0-100, default 50). */
const extractConfidence = extractTrailingConfidence;

function calculateConsensusScore(responses: RoundResponse[]): number {
  return consensusScore(responses.filter((r) => !r.error).map((r) => r.confidence));
}

/**
 * Detect disagreements in a round using a deterministic, text-free
 * heuristic: pairs of participants whose confidence scores diverge
 * by >= 20 points.
 */
export function detectDisagreements(
  round: number,
  responses: RoundResponse[],
  participants: Participant[],
): Disagreement[] {
  return coreDetectDisagreements({
    round,
    responses: responses.map(toCoreResponse),
    participants: participants.map(toCoreParticipant),
    threshold: 20,
  });
}

// ── Streaming a single participant ─────────────────────────

async function streamParticipant(
  participant: Participant,
  systemPrompt: string,
  userPrompt: string,
  round: number,
  emit: (event: ConsensusEvent) => void,
  signal?: AbortSignal,
  /** Red team stress rounds: what this seat is doing, recorded on the response. */
  role?: RedTeamRole,
): Promise<RoundResponse> {
  emit({ type: "participant-start", participantId: participant.id, round });

  const started = Date.now();
  let fullContent = "";
  let usage: TokenUsage | undefined;
  let errorMessage: string | undefined;

  const caller = createVercelCaller(() => participant.modelInfo.id);
  try {
    const result = await caller({
      participantId: participant.id,
      modelId: participant.modelInfo.modelId,
      round,
      phase: "initial-analysis",
      system: systemPrompt,
      user: userPrompt,
      temperature: 0.7,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      signal,
      onToken: (token) => {
        fullContent += token;
        emit({ type: "token", participantId: participant.id, round, token });
      },
    });
    fullContent = result.content;
    const resolved = findResolvedModel(participant.modelInfo.id);
    usage = withCost(resolved?.modelId ?? participant.modelInfo.modelId, result.usage);
  } catch (err) {
    if (isAbortError(err)) throw err;
    errorMessage = err instanceof Error ? err.message : String(err);

    // If nothing was streamed, emit a synthetic token so the UI
    // never renders an empty card. If something WAS streamed,
    // append the error to what was already shown.
    if (fullContent.length === 0) {
      fullContent = `[Error from ${participant.modelInfo.providerName} / ${participant.modelInfo.modelId}: ${errorMessage}]`;
      emit({ type: "token", participantId: participant.id, round, token: fullContent });
    } else {
      const tail = `\n\n[Error from ${participant.modelInfo.providerName} / ${participant.modelInfo.modelId}: ${errorMessage}]`;
      fullContent += tail;
      emit({ type: "token", participantId: participant.id, round, token: tail });
    }
  }

  // Errored responses have no meaningful self-reported confidence.
  // Using 0 keeps them out of the consensus score (which filters
  // `r.error`) and makes the UI render an explicit error badge.
  const confidence = errorMessage ? 0 : extractConfidence(fullContent);
  const durationMs = Date.now() - started;

  const response: RoundResponse = {
    participantId: participant.id,
    roundNumber: round,
    content: fullContent,
    confidence,
    timestamp: Date.now(),
    durationMs,
    usage,
    error: errorMessage,
    ...(role ? { role } : {}),
  };

  emit({
    type: "participant-end",
    participantId: participant.id,
    round,
    confidence,
    fullContent,
    usage,
    durationMs,
    error: errorMessage,
    ...(role ? { role } : {}),
  });

  return response;
}

// ── Judge synthesizer ──────────────────────────────────────

async function runJudge(
  judgeModelId: string,
  finalResponses: RoundResponse[],
  participants: Participant[],
  userPrompt: string,
  emit: (event: ConsensusEvent) => void,
  signal?: AbortSignal,
  /**
   * Replace the judge's prompts (Red team: a judge that reads the attack
   * ledger). `user` receives the formatted final-round responses.
   */
  brief?: { system: string; user: (finalBlock: string) => string },
  /**
   * A follow-up run's earlier turns, for the default judge. They go in
   * front of its user message; its system prompt holds `userPrompt`, the
   * bare question, as on a first turn.
   */
  threadContext?: string | null,
): Promise<JudgeResult> {
  const resolved = findResolvedModel(judgeModelId);
  if (!resolved) {
    throw new Error(`Judge model not found: ${judgeModelId}`);
  }

  emit({ type: "judge-start", modelId: resolved.modelId, providerName: resolved.providerName });

  const finalBlock = buildJudgeContext(finalResponses, participants);
  const context = brief
    ? brief.user(finalBlock)
    : threadContext
      ? `${threadContext}\n\n${finalBlock}`
      : finalBlock;
  const system = brief
    ? brief.system
    : buildJudgeSystemPrompt({
        // The persona's prompt ends with its list of rules; the length rule joins it.
        judgeSystemPrompt: `${JUDGE_PERSONA.systemPrompt}\n- ${JUDGE_LENGTH_RULE}`,
        question: userPrompt,
      });

  let content = "";
  let usage: TokenUsage | undefined;
  // True when the provider stopped the synthesis at the output limit.
  let cutOff = false;

  try {
    const caller = createVercelCaller(() => judgeModelId);
    const result = await caller({
      participantId: "judge",
      modelId: resolved.modelId,
      round: 0,
      phase: "synthesis",
      system,
      user: context,
      temperature: 0.3,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      signal,
      onToken: (token) => {
        content += token;
        emit({ type: "judge-token", token });
      },
    });
    content = result.content;
    cutOff = result.cutOff === true;
    usage = withCost(resolved.modelId, result.usage);
  } catch (err) {
    if (isAbortError(err)) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    const tail = content.length === 0 ? `[Judge error: ${msg}]` : `\n\n[Judge error: ${msg}]`;
    content += tail;
    emit({ type: "judge-token", token: tail });
  }

  const result: JudgeResult = {
    modelId: resolved.modelId,
    providerName: resolved.providerName,
    content,
    majorityPosition: extractJudgeSection(content, "Majority Position"),
    minorityPositions: extractJudgeSection(content, "Minority Positions"),
    unresolvedDisputes: extractJudgeSection(content, "Unresolved Disputes"),
    ...(brief ? { stressVerdict: extractJudgeSection(content, "Stress Test Verdict") } : {}),
    ...(cutOff ? { cutOff: true } : {}),
    usage,
  };
  emit({ type: "judge-end", result });
  return result;
}

// ── Claim-level extractor (core) ───────────────────────────

async function runClaimExtractor(
  modelId: string,
  finalResponses: RoundResponse[],
  participants: Participant[],
  emit: (event: ConsensusEvent) => void,
  signal?: AbortSignal,
): Promise<ClaimDigest | null> {
  const resolved = findResolvedModel(modelId);
  if (!resolved) {
    console.warn(`[RoundTable] Claim extractor: model not available: ${modelId}`);
    const digest: ClaimDigest = {
      modelId,
      providerName: "unknown",
      contradictions: [],
      rawContent: "",
      error: `Claim extractor model not available: ${modelId}`,
    };
    emit({ type: "claims-end", digest });
    return digest;
  }

  emit({
    type: "claims-start",
    modelId: resolved.modelId,
    providerName: resolved.providerName,
  });

  const core = await extractClaims(
    createVercelCaller(() => modelId),
    {
      modelId: resolved.modelId,
      finalResponses: finalResponses.map(toCoreResponse),
      participants: participants.map(toCoreParticipant),
      signal,
    },
  );
  const usage = withCost(resolved.modelId, core.usage);
  const digest: ClaimDigest = {
    modelId: resolved.modelId,
    providerName: resolved.providerName,
    contradictions: core.contradictions,
    rawContent: core.rawContent,
    usage,
    ...(core.error ? { error: core.error } : {}),
  };
  emit({ type: "claims-end", digest });
  return digest;
}

/**
 * Pick the model used for the claim extractor. Prefers the judge model
 * when judge synthesis is enabled (consistency, single user choice);
 * otherwise falls back to the first participant's model.
 */
function pickClaimExtractorModelId(
  options: ConsensusOptions,
  participants: Participant[],
): string | null {
  if (options.judgeEnabled && options.judgeModelId) return options.judgeModelId;
  return participants[0]?.modelInfo.id ?? null;
}

// ── CVP Engine ─────────────────────────────────────────────

/** Sum cost from a list of responses (skips errored ones — they're free). */
function sumResponseCost(responses: RoundResponse[]): number {
  return responses.reduce((acc, r) => acc + (r.usage?.estimatedCostUSD ?? 0), 0);
}

async function runCVPConsensus(
  prompt: string,
  participants: Participant[],
  options: ConsensusOptions,
  emit: (event: ConsensusEvent) => void,
  signal: AbortSignal | undefined,
  thread: readonly ThreadTurn[],
): Promise<number> {
  const { context, ask } = briefing(prompt, thread);
  const totalRounds = options.rounds;
  const allResponses: RoundResponse[] = [];
  const roundScores: number[] = [];
  let roundsCompleted = 0;
  let runningCostUSD = 0;

  for (let round = 1; round <= totalRounds; round++) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

    const { type, label } = getRoundMeta(round, totalRounds);
    emit({ type: "round-start", round, roundType: type, label });

    const previousResponses = allResponses.filter((r) => r.roundNumber < round);

    // Determine speaking order for this round
    const order =
      options.randomizeOrder && round > 1 ? shuffle(participants) : participants.slice();

    const roundResponses: RoundResponse[] = [];

    if (round === 1 && options.blindFirstRound) {
      // Parallel, no cross-visibility — each participant only sees an empty previous-context.
      const promises = order.map((participant) => {
        const systemPrompt = buildRoundSystemPrompt(
          participant.persona.systemPrompt,
          type,
          round,
          totalRounds,
          [],
        );
        return streamParticipant(participant, systemPrompt, ask, round, emit, signal);
      });
      const results = await Promise.all(promises);
      roundResponses.push(...results);
    } else {
      // Sequential — later participants see earlier ones from this round
      for (const participant of order) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

        const visibleContext = [
          ...previousResponses,
          ...roundResponses, // what earlier participants said in THIS round
        ];

        const systemPrompt = buildRoundSystemPrompt(
          participant.persona.systemPrompt,
          type,
          round,
          totalRounds,
          visibleContext,
        );

        const response = await streamParticipant(
          participant,
          systemPrompt,
          ask,
          round,
          emit,
          signal,
        );
        roundResponses.push(response);
      }
    }

    allResponses.push(...roundResponses);
    runningCostUSD += sumResponseCost(roundResponses);
    enforceCostCap(runningCostUSD, options.costCapUSD);

    const consensusScore = calculateConsensusScore(roundResponses);
    roundScores.push(consensusScore);
    emit({ type: "round-end", round, consensusScore });

    const disagreements = detectDisagreements(round, roundResponses, participants);
    if (disagreements.length > 0) {
      emit({ type: "disagreements", round, disagreements });
    }

    roundsCompleted = round;

    // Convergence check — requires at least round 2 before we can look at a delta
    if (options.earlyStop && round >= 2 && round < totalRounds) {
      const delta = Math.abs(consensusScore - roundScores[round - 2]);
      if (delta <= EARLY_STOP_DELTA_THRESHOLD) {
        const reason = `Consensus score delta ${delta.toFixed(1)} between rounds ${round - 1} and ${round} is at or below the convergence threshold (${EARLY_STOP_DELTA_THRESHOLD}).`;
        emit({ type: "early-stop", round, delta, reason });
        break;
      }
    }
  }

  const lastRoundNumber = roundsCompleted;
  const lastRoundResponses = allResponses.filter((r) => r.roundNumber === lastRoundNumber);
  const finalScore = calculateConsensusScore(lastRoundResponses);

  if (options.judgeEnabled && options.judgeModelId) {
    const judge = await runJudge(
      options.judgeModelId,
      lastRoundResponses,
      participants,
      prompt,
      emit,
      signal,
      undefined,
      context,
    );
    runningCostUSD += judge.usage?.estimatedCostUSD ?? 0;
    enforceCostCap(runningCostUSD, options.costCapUSD);
  }

  if (options.extractClaimsEnabled) {
    const claimsModelId = pickClaimExtractorModelId(options, participants);
    if (claimsModelId) {
      const digest = await runClaimExtractor(
        claimsModelId,
        lastRoundResponses,
        participants,
        emit,
        signal,
      );
      runningCostUSD += digest?.usage?.estimatedCostUSD ?? 0;
      enforceCostCap(runningCostUSD, options.costCapUSD);
    }
  }

  emit({
    type: "consensus-complete",
    finalScore,
    summary: `CVP completed ${roundsCompleted} round${roundsCompleted !== 1 ? "s" : ""} with ${participants.length} participants. Final consensus score: ${finalScore}%.`,
    roundsCompleted,
  });

  return finalScore;
}

// ── Blind Jury Engine ──────────────────────────────────────

async function runBlindJuryConsensus(
  prompt: string,
  participants: Participant[],
  options: ConsensusOptions,
  emit: (event: ConsensusEvent) => void,
  signal: AbortSignal | undefined,
  thread: readonly ThreadTurn[],
): Promise<number> {
  const { context, ask } = briefing(prompt, thread);
  let runningCostUSD = 0;

  // One and only round — parallel, no cross-visibility.
  emit({
    type: "round-start",
    round: 1,
    roundType: "initial-analysis",
    label: "Blind Jury Deliberation",
  });

  const results = await Promise.all(
    participants.map((p) =>
      streamParticipant(
        p,
        buildBlindJurorSystemPrompt(p.persona.systemPrompt),
        ask,
        1,
        emit,
        signal,
      ),
    ),
  );

  runningCostUSD += sumResponseCost(results);
  enforceCostCap(runningCostUSD, options.costCapUSD);

  const consensusScore = calculateConsensusScore(results);
  emit({ type: "round-end", round: 1, consensusScore });

  const disagreements = detectDisagreements(1, results, participants);
  if (disagreements.length > 0) {
    emit({ type: "disagreements", round: 1, disagreements });
  }

  // Blind Jury always runs the judge if a model is available.
  if (options.judgeEnabled && options.judgeModelId) {
    const judge = await runJudge(
      options.judgeModelId,
      results,
      participants,
      prompt,
      emit,
      signal,
      undefined,
      context,
    );
    runningCostUSD += judge.usage?.estimatedCostUSD ?? 0;
    enforceCostCap(runningCostUSD, options.costCapUSD);
  }

  if (options.extractClaimsEnabled) {
    const claimsModelId = pickClaimExtractorModelId(options, participants);
    if (claimsModelId) {
      const digest = await runClaimExtractor(claimsModelId, results, participants, emit, signal);
      runningCostUSD += digest?.usage?.estimatedCostUSD ?? 0;
      enforceCostCap(runningCostUSD, options.costCapUSD);
    }
  }

  emit({
    type: "consensus-complete",
    finalScore: consensusScore,
    summary: `Blind Jury reached a consensus score of ${consensusScore}% across ${participants.length} independent jurors.`,
    roundsCompleted: 1,
  });

  return consensusScore;
}

// ── Adversarial Red Team Engine ────────────────────────────

async function runAdversarialConsensus(
  prompt: string,
  participants: Participant[],
  options: ConsensusOptions,
  emit: (event: ConsensusEvent) => void,
  signal: AbortSignal | undefined,
  thread: readonly ThreadTurn[],
): Promise<number> {
  // Every Red team prompt carries the question in a user message, the
  // judge's included, so all of them read it with the earlier turns.
  const { ask } = briefing(prompt, thread);
  const totalRounds = options.rounds;
  const allResponses: RoundResponse[] = [];
  let ledger = emptyLedger();
  let runningCostUSD = 0;

  // Round 1 — initial parallel positions
  emit({
    type: "round-start",
    round: 1,
    roundType: "initial-analysis",
    label: "Initial Positions",
  });

  const r1 = await Promise.all(
    participants.map((p) =>
      streamParticipant(
        p,
        buildOpeningSystemPrompt(p.persona.systemPrompt, totalRounds),
        ask,
        1,
        emit,
        signal,
      ),
    ),
  );
  allResponses.push(...r1);
  runningCostUSD += sumResponseCost(r1);
  enforceCostCap(runningCostUSD, options.costCapUSD);
  const r1Score = calculateConsensusScore(r1);
  emit({ type: "round-end", round: 1, consensusScore: r1Score });
  const r1Disagreements = detectDisagreements(1, r1, participants);
  if (r1Disagreements.length > 0) {
    emit({ type: "disagreements", round: 1, disagreements: r1Disagreements });
  }
  let lastScore = r1Score;

  // Rounds 2..N-1 — stress rounds: one attacker files one attack per other
  // seat, then the attacked seats answer in parallel.
  // For totalRounds == 1 we are done after R1.
  // For totalRounds == 2 the only "extra" round becomes the final synthesis.
  for (let round = 2; round < totalRounds; round++) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

    const attackerIdx = pickAttackerIndex(round, participants.length);
    const attacker = participants[attackerIdx];
    // The attacker reads its targets' own statements (never its own, never
    // earlier attacks dressed up as positions) and the attacks already filed.
    const priorResponses = allResponses.slice();
    // A seat whose every answer failed has no statement on record: it is not
    // a target and is not paid to defend nothing.
    const defenders = attackableSeats(
      participants.filter((_, i) => i !== attackerIdx),
      priorResponses,
      round,
    );

    emit({
      type: "round-start",
      round,
      roundType: "counterarguments",
      label: `Stress Test — Attacker: ${attacker.persona.name}`,
    });

    if (defenders.length === 0) {
      // Nobody has said anything to attack: no call is made and the score
      // carries over unchanged.
      emit({ type: "round-end", round, consensusScore: lastScore });
      continue;
    }

    const attackerResponse = await streamParticipant(
      attacker,
      buildAttackerSystemPrompt(round, totalRounds, defenders.length),
      buildAttackerUserPrompt({ question: ask, defenders, priorResponses, ledger, round }),
      round,
      emit,
      signal,
      "attacker",
    );
    allResponses.push(attackerResponse);

    if (attackerResponse.error) {
      // Nothing to answer: skip the defenders instead of paying them to
      // reply to an error message. The score carries over unchanged.
      ledger = markRoundUnparsed(ledger, round, attacker.id);
      emit({ type: "attack-ledger", ledger });
      runningCostUSD += sumResponseCost([attackerResponse]);
      enforceCostCap(runningCostUSD, options.costCapUSD);
      emit({ type: "round-end", round, consensusScore: lastScore });
      continue;
    }

    ledger = fileAttacks(ledger, {
      round,
      attacker,
      defenders,
      content: attackerResponse.content,
      priorResponses,
    });
    emit({ type: "attack-ledger", ledger });

    // Defenders respond IN PARALLEL — each sees its own position and the
    // attack aimed at it, never another defender's reply.
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const defenderResponses = await Promise.all(
      defenders.map((defender) =>
        streamParticipant(
          defender,
          buildDefenderSystemPrompt(defender.persona.systemPrompt, round, totalRounds),
          buildDefenderUserPrompt({
            question: ask,
            defender,
            attacker,
            attack: ledger.attacks.find((a) => a.round === round && a.targetId === defender.id),
            attackerContent: attackerResponse.content,
            priorResponses,
            round,
          }),
          round,
          emit,
          signal,
          "defender",
        ),
      ),
    );
    allResponses.push(...defenderResponses);
    ledger = recordDefenses(ledger, round, defenderResponses);
    emit({ type: "attack-ledger", ledger });

    runningCostUSD += sumResponseCost([attackerResponse, ...defenderResponses]);
    enforceCostCap(runningCostUSD, options.costCapUSD);

    // The attacker's confidence measures attack-success, not belief in a
    // position, so it is OUT-OF-BAND for the consensus formula. Score
    // and disagreement detection use defender responses only on stress
    // rounds. This keeps the (avg - 0.5*stddev) interpretation
    // consistent across rounds and engines.
    const score = calculateConsensusScore(defenderResponses);
    lastScore = score;
    emit({ type: "round-end", round, consensusScore: score });
    const disagreements = detectDisagreements(round, defenderResponses, participants);
    if (disagreements.length > 0) {
      emit({ type: "disagreements", round, disagreements });
    }
  }

  // Final round — every participant in parallel: rule on the exchanges it
  // took no part in, then state its post-stress position.
  // Skip if totalRounds == 1 (everything was Round 1).
  let finalRoundResponses: RoundResponse[] = r1;
  let finalRoundNumber = 1;
  if (totalRounds >= 2) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const finalRound = totalRounds;
    emit({
      type: "round-start",
      round: finalRound,
      roundType: "synthesis",
      label: "Post-Stress Final Synthesis",
    });
    const priorResponses = allResponses.slice();
    finalRoundResponses = await Promise.all(
      participants.map((p) =>
        streamParticipant(
          p,
          buildFinalSystemPrompt(
            p.persona.systemPrompt,
            finalRound,
            totalRounds,
            rulingIdsFor(p.id, ledger),
          ),
          buildFinalUserPrompt({
            question: ask,
            participant: p,
            participants,
            priorResponses,
            ledger,
          }),
          finalRound,
          emit,
          signal,
        ),
      ),
    );
    allResponses.push(...finalRoundResponses);
    if (ledger.attacks.length > 0) {
      ledger = recordRulings(ledger, finalRoundResponses);
      emit({ type: "attack-ledger", ledger });
    }
    runningCostUSD += sumResponseCost(finalRoundResponses);
    enforceCostCap(runningCostUSD, options.costCapUSD);
    const score = calculateConsensusScore(finalRoundResponses);
    emit({ type: "round-end", round: finalRound, consensusScore: score });
    const disagreements = detectDisagreements(finalRound, finalRoundResponses, participants);
    if (disagreements.length > 0) {
      emit({ type: "disagreements", round: finalRound, disagreements });
    }
    finalRoundNumber = finalRound;
  }

  const finalScore = calculateConsensusScore(finalRoundResponses);

  if (options.judgeEnabled && options.judgeModelId) {
    // The judge of a stress test reads the ledger, not only the last round.
    const judge = await runJudge(
      options.judgeModelId,
      finalRoundResponses,
      participants,
      prompt,
      emit,
      signal,
      {
        system: RED_TEAM_JUDGE_SYSTEM_PROMPT,
        user: (finalBlock) =>
          buildRedTeamJudgeUserPrompt({ question: ask, ledger, participants, finalBlock }),
      },
    );
    runningCostUSD += judge.usage?.estimatedCostUSD ?? 0;
    enforceCostCap(runningCostUSD, options.costCapUSD);
  }

  if (options.extractClaimsEnabled) {
    const claimsModelId = pickClaimExtractorModelId(options, participants);
    if (claimsModelId) {
      const digest = await runClaimExtractor(
        claimsModelId,
        finalRoundResponses,
        participants,
        emit,
        signal,
      );
      runningCostUSD += digest?.usage?.estimatedCostUSD ?? 0;
      enforceCostCap(runningCostUSD, options.costCapUSD);
    }
  }

  const tally = formatLedgerTally(summarizeLedger(ledger, participants));
  emit({
    type: "consensus-complete",
    finalScore,
    summary: `Adversarial Red Team completed ${finalRoundNumber} round${finalRoundNumber !== 1 ? "s" : ""} with ${participants.length} participants. ${tally}. Final post-stress consensus score: ${finalScore}%.`,
    roundsCompleted: finalRoundNumber,
  });

  return finalScore;
}

// ── Public entrypoint ──────────────────────────────────────

export async function runConsensus(
  prompt: string,
  participants: Participant[],
  options: ConsensusOptions,
  emit: (event: ConsensusEvent) => void,
  signal?: AbortSignal,
  /** A follow-up run: the earlier turns of its conversation, oldest first. */
  thread?: unknown,
): Promise<void> {
  // Sanitised here too, whatever the caller did: this is where the text
  // enters prompts.
  const turns = sanitizeThread(thread);
  if (options.engine === "blind-jury") {
    await runBlindJuryConsensus(prompt, participants, options, emit, signal, turns);
  } else if (options.engine === "adversarial") {
    await runAdversarialConsensus(prompt, participants, options, emit, signal, turns);
  } else {
    await runCVPConsensus(prompt, participants, options, emit, signal, turns);
  }
}

export { pickAttackerIndex };

// ── Exports for tests ──────────────────────────────────────

export const __testing = {
  calculateConsensusScore,
  detectDisagreements,
  extractConfidence,
  extractJudgeSection,
  getRoundMeta,
  shuffle,
  buildRoundSystemPrompt,
  buildBlindJurorSystemPrompt,
  buildJudgeContext,
  pickAttackerIndex,
  parseClaimsJSON,
  pickClaimExtractorModelId,
  ZERO_USAGE,
  addUsage,
};
