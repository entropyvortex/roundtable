// ─────────────────────────────────────────────────────────────
// RoundTable — Core Type Definitions
// ─────────────────────────────────────────────────────────────

import type { AdjudicationResult, ModelCallResponse } from "ai-consensus-core";

/** Raw provider config as stored in AI_PROVIDERS env var */
export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string; // "env:VAR_NAME" or literal
  models?: string[]; // optional — if omitted, models are fetched from the provider API
  /**
   * Reasoning effort for every call to this provider's models. Sent as
   * `output_config.effort` to Claude and as `reasoning_effort` to an
   * OpenAI-compatible provider. Omitted: the provider's own default.
   */
  effort?: string;
  /**
   * Output-token limit for every call to this provider's models, in place of
   * the engine's. A provider that counts reasoning against the limit needs
   * room for both.
   */
  maxOutputTokens?: number;
}

/** How a provider's models are called: its API and the entry's optional settings. */
export type ProviderCallSettings = Pick<ResolvedModel, "api" | "effort" | "maxOutputTokens">;

/** A resolved model ready for API calls (never exposed to client) */
export interface ResolvedModel {
  providerId: string;
  providerName: string;
  modelId: string;
  baseUrl: string;
  apiKey: string; // resolved actual key
  /**
   * Set when the provider is reached through Anthropic's Messages API and
   * not through an OpenAI-compatible endpoint (decided by its base URL).
   */
  api?: "anthropic";
  /** From the provider entry; see `ProviderConfig`. */
  effort?: string;
  /** From the provider entry; see `ProviderConfig`. */
  maxOutputTokens?: number;
}

/** Client-safe model info (no secrets) */
export interface ModelInfo {
  id: string; // "provider:model" composite key
  providerId: string;
  providerName: string;
  modelId: string;
  preferred?: boolean; // true if explicitly listed in AI_PROVIDERS models array
}

/**
 * How much output one call to a model can be billed, as far as the server
 * knows (client-safe). Sent beside the model list, keyed by `ModelInfo.id`,
 * for the pre-run estimate; a seat does not carry it.
 */
export interface ModelOutputProfile {
  /** The output-token limit a call to the model goes out with. */
  outputLimit: number;
  /** True when the model thinks and its thinking counts against `outputLimit` (Claude). */
  thinks: boolean;
  /** The provider entry's `effort`, when it sets one. */
  effort?: string;
}

/** What `GET /api/providers` returns: the model list and each model's output profile. */
export interface ModelCatalog {
  models: ModelInfo[];
  /** Keyed by `ModelInfo.id`. */
  outputProfiles: Record<string, ModelOutputProfile>;
}

/** Persona definition */
export interface Persona {
  id: string;
  name: string;
  emoji: string;
  color: string;
  systemPrompt: string;
  description: string;
  /** Marks server-composed personas built from an axis spec rather than a hand-written systemPrompt. */
  custom?: boolean;
}

/**
 * Axis levels for the custom persona builder. Three levels per axis is
 * the sweet spot — enough variation to feel like real customization,
 * few enough that the composed prompt stays coherent across all
 * combinations.
 */
export type AxisLevel = "low" | "mid" | "high";

/**
 * A custom persona built from axis values rather than a free-text
 * system prompt. The server combines these axis values with vetted
 * phrase fragments to produce the actual prompt. The user never types
 * any text that reaches the LLM directly.
 */
export interface CustomPersonaSpec {
  /** Stable id — always "custom" for this version. */
  id: "custom";
  /** Display name (sanitised, capped to 32 chars). */
  name: string;
  /** Emoji glyph (capped to 4 codepoints). */
  emoji: string;
  /** Hex color string `#rrggbb`, validated server-side. */
  color: string;
  axes: {
    riskTolerance: AxisLevel;
    optimism: AxisLevel;
    evidenceBar: AxisLevel;
    formality: AxisLevel;
    verbosity: AxisLevel;
    contrarian: AxisLevel;
  };
}

/** An AI participant in the consensus process */
export interface Participant {
  id: string;
  modelInfo: ModelInfo;
  persona: Persona;
  /**
   * If `persona.id === "custom"`, this carries the axis spec the
   * server uses to compose the system prompt. The client-supplied
   * `persona.systemPrompt` is ignored either way — the server
   * rebuilds it from this spec on every request.
   */
  customPersonaSpec?: CustomPersonaSpec;
}

/** Token usage for a single AI call */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** Estimated cost in USD, based on the pricing table in lib/pricing.ts */
  estimatedCostUSD: number;
}

/** A single round's response from one AI */
export interface RoundResponse {
  participantId: string;
  roundNumber: number;
  content: string;
  confidence: number; // 0-100
  timestamp: number;
  durationMs?: number;
  usage?: TokenUsage;
  /** If the provider call failed, a short human-readable error (e.g. `Not Found (HTTP 404)`). */
  error?: string;
  /**
   * Red team stress rounds only: whether this seat attacked or defended.
   * An attacker's `confidence` is how sure it is that its attacks land, not
   * belief in a position, so charts and "Who moved" leave those answers out.
   */
  role?: RedTeamRole;
}

/** Consensus round metadata */
export interface ConsensusRound {
  number: number;
  type: RoundType;
  label: string;
  responses: RoundResponse[];
  consensusScore: number; // 0-100
  /** Set when the round's score arrived; absent for a round cut short by a stop or failure. */
  completed?: boolean;
}

export type RoundType =
  | "initial-analysis"
  | "counterarguments"
  | "evidence-assessment"
  | "synthesis";

/** Which engine to run */
export type EngineType = "cvp" | "blind-jury" | "adversarial" | "compare-attempts";

/** A detected disagreement between participants in a round */
export interface Disagreement {
  id: string; // stable: `r<N>-<pA>-<pB>`
  round: number;
  participantAId: string;
  participantBId: string;
  /** Confidence delta that flagged the divergence (0-100) */
  severity: number;
  /** Short label summarising the nature of the split */
  label: string;
}

/**
 * A model call's answer and, when the provider stopped it at the call's
 * output limit, the fact that it is cut. The core's `ModelCallResponse` has
 * no field for that; a caller that returns this is still a `ModelCaller`.
 */
export interface CallResult extends ModelCallResponse {
  cutOff?: boolean;
}

/** Judge synthesis output (non-voting final summariser) */
export interface JudgeResult {
  modelId: string;
  providerName: string;
  content: string;
  majorityPosition: string;
  minorityPositions: string;
  unresolvedDisputes: string;
  /** Red team runs only: the judge's "Stress Test Verdict" section ("" when absent). */
  stressVerdict?: string;
  /**
   * True when the provider stopped the synthesis at the call's output limit,
   * so its end is missing. Absent otherwise, and on every run saved before
   * the engine recorded it.
   */
  cutOff?: boolean;
  usage?: TokenUsage;
}

// ── Red team attack ledger ─────────────────────────────────

/** What a seat did in a Red team stress round. */
export type RedTeamRole = "attacker" | "defender";

/** The attacker's own rating of an attack. */
export type AttackSeverity = "fatal" | "major" | "minor";

/** The target's own answer to an attack (its trailing `VERDICT:` line). */
export type DefenseVerdict = "concede" | "partial" | "rebut";

/** A ruling by a seat that was neither the attacker nor the target. */
export type BenchRuling = "landed" | "partial" | "missed";

/**
 * How an attack ended, from the bench when it ruled, else from the target:
 *   landed · partial · missed — the bench's plurality ruling
 *   split                     — the bench tied
 *   conceded · narrowed       — no bench ruling; the target conceded / conceded in part
 *   disputed                  — no bench ruling; the target rebutted
 *   open                      — nobody stated an outcome
 */
export type AttackOutcome =
  | "landed"
  | "partial"
  | "missed"
  | "split"
  | "conceded"
  | "narrowed"
  | "disputed"
  | "open";

/** One attack filed in a Red team stress round. */
export interface Attack {
  /** `a1`, `a2`, … in the order the attacks were filed. */
  id: string;
  /** The stress round it was filed in. */
  round: number;
  attackerId: string;
  targetId: string;
  /** The claim the attacker quoted, as the attacker wrote it. */
  quote: string;
  /**
   * True when the quote was found in the target's own earlier statements.
   * False does not by itself mean a strawman: there may be no quote, or
   * one too short to check. `quoteCheck` in lib/red-team.ts tells them apart.
   */
  quoteVerified: boolean;
  /** The round of the target's statement the quote was found in. */
  quoteRound?: number;
  /** The attacker's rating; null when not stated. */
  severity: AttackSeverity | null;
  /** The attacker's reasoning. */
  argument: string;
  /** The target's own verdict; null when not stated (or the reply failed). */
  defense: DefenseVerdict | null;
  /** Rulings by uninvolved seats in the final round. */
  rulings: Array<{ participantId: string; ruling: BenchRuling }>;
  outcome: AttackOutcome;
}

/** Every attack of a Red team run, in order, and what could not be recorded. */
export interface AttackLedger {
  attacks: Attack[];
  /** Stress rounds whose attacker did not file a single attack in the required format. */
  unparsedRounds: Array<{ round: number; attackerId: string }>;
  /** Attack blocks dropped: no resolvable target, a target with nothing on record, or a second attack on the same target. */
  dropped: number;
}

/**
 * One claim-level contradiction extracted from a completed run. Unlike
 * the confidence-spread `Disagreement` (which only knows pairs of
 * participants whose self-reported confidence diverged), a Claim is
 * a *semantic* contradiction extracted from the actual response text.
 */
export interface ClaimContradiction {
  id: string;
  /** One-line summary of what the contradiction is about. */
  claim: string;
  /** Each "side" lists the participants that took it and a verbatim quote per side. */
  sides: Array<{
    stance: string;
    participantIds: string[];
    quote: string;
  }>;
}

/** Result of the claim-extraction LLM pass. */
export interface ClaimDigest {
  modelId: string;
  providerName: string;
  contradictions: ClaimContradiction[];
  /** Raw model output, kept for transparency / fallback rendering. */
  rawContent: string;
  /** Set when the extractor pass failed (provider error, abort, etc.). */
  error?: string;
  usage?: TokenUsage;
}

/**
 * User-configurable options for a consensus run.
 * Every field is optional on the wire — defaults are applied server-side.
 */
export interface ConsensusOptions {
  engine: EngineType;
  /** Only used when engine === "cvp" */
  rounds: number;
  /** Shuffle participant order each round (CVP only) */
  randomizeOrder: boolean;
  /** Run Round 1 in parallel with no cross-visibility (CVP only) */
  blindFirstRound: boolean;
  /** Stop early if the consensus delta between rounds falls below threshold (CVP only) */
  earlyStop: boolean;
  /** Run a non-voting judge synthesizer at the end of the run */
  judgeEnabled: boolean;
  /** Composite model id (provider:model) to use for the judge */
  judgeModelId?: string;
  /** Run a claim-level contradiction extraction pass at the end of the run */
  extractClaimsEnabled?: boolean;
  /**
   * Hard abort the run when total estimated cost crosses this USD
   * threshold. Undefined / 0 disables the cap. The engine checks
   * after every participant round and after judge / claims passes.
   */
  costCapUSD?: number;
}

/** SSE event types streamed from /api/consensus */
export type ConsensusEvent =
  | { type: "round-start"; round: number; roundType: RoundType; label: string }
  | { type: "participant-start"; participantId: string; round: number }
  | { type: "token"; participantId: string; round: number; token: string }
  | {
      type: "participant-end";
      participantId: string;
      round: number;
      confidence: number;
      fullContent: string;
      usage?: TokenUsage;
      durationMs: number;
      error?: string;
      role?: RedTeamRole;
    }
  | { type: "round-end"; round: number; consensusScore: number }
  | { type: "attack-ledger"; ledger: AttackLedger }
  | { type: "disagreements"; round: number; disagreements: Disagreement[] }
  | {
      type: "early-stop";
      round: number;
      delta: number;
      reason: string;
    }
  | { type: "judge-start"; modelId: string; providerName: string }
  | { type: "judge-token"; token: string }
  | { type: "judge-end"; result: JudgeResult }
  | { type: "claims-start"; modelId: string; providerName: string }
  | { type: "claims-end"; digest: ClaimDigest }
  | {
      type: "consensus-complete";
      finalScore: number;
      summary: string;
      roundsCompleted: number;
    }
  | { type: "error"; message: string };

// ── Compare attempts ───────────────────────────────────────

export type AttemptCheckStatus = "passed" | "failed" | "unknown";

/** A check result the user attaches to an attempt (build, tests, lint…). */
export interface AttemptCheck {
  name: string;
  status: AttemptCheckStatus;
  /** Optional output excerpt, shown to the jurors verbatim. */
  output?: string;
}

/** One pasted candidate solution in Setup. `label` is for the user only. */
export interface AttemptDraft {
  id: string;
  label: string;
  content: string;
  checks: AttemptCheck[];
}

/** Request body for /api/adjudicate */
export interface CompareRequest {
  task: string;
  attempts: Array<{ label?: string; content: string; checks?: AttemptCheck[] }>;
  participants: Participant[];
  options: Pick<ConsensusOptions, "judgeEnabled" | "judgeModelId" | "costCapUSD">;
}

/** Ids the server gives attempts, in input order: attempt-1, attempt-2, … */
export type CompareResult = AdjudicationResult;

/** SSE events streamed from /api/adjudicate */
export type CompareEvent =
  | {
      type: "compare-start";
      attempts: Array<{ id: string; label: string }>;
      jurorIds: string[];
    }
  | { type: "compare-round-start"; round: number; kind: "blind" | "rebuttal" }
  | { type: "juror-start"; jurorId: string; round: number }
  | {
      type: "juror-end";
      jurorId: string;
      round: number;
      status: "valid" | "abstained" | "cancelled";
      /** Attempt ids, best first (empty unless valid). */
      ranking: string[];
      verified: number;
      dropped: number;
      reason?: string;
      durationMs: number;
      usage?: TokenUsage;
    }
  | { type: "compare-round-end"; round: number; kendallW: number | null; votes: number }
  | { type: "judge-start"; modelId: string; providerName: string }
  | { type: "judge-token"; token: string }
  | { type: "judge-end"; result: JudgeResult }
  | { type: "compare-complete"; result: CompareResult; tokenTotal: TokenUsage }
  | { type: "error"; message: string };

/** Live and final state of a Compare attempts run. */
export interface CompareRunState {
  attempts: Array<{ id: string; label: string }>;
  jurorIds: string[];
  round: number;
  roundKind: "blind" | "rebuttal";
  /** Latest status per juror for the current round. */
  jurors: Record<
    string,
    {
      round: number;
      status: "running" | "valid" | "abstained" | "cancelled";
      reason?: string;
      verified?: number;
      dropped?: number;
    }
  >;
  kendallW: number | null;
  votes: number;
  judgeRunning: boolean;
  judgeStream: string;
  judge: JudgeResult | null;
  result: CompareResult | null;
  tokenTotal: TokenUsage | null;
}

/**
 * One earlier turn of a conversation, as the panel of a follow-up run is
 * told about it. The server keeps nothing between requests, so the page
 * sends these with the follow-up and the server cannot check them: they
 * are text supplied by the client, trimmed and placed in user messages
 * only (lib/thread.ts).
 */
export interface ThreadTurn {
  /** The turn's place in the conversation, from 1. */
  turn: number;
  /** What was asked. */
  question: string;
  /** What the panel concluded, as text. Empty when only the question is kept. */
  digest: string;
}

/** Request body for /api/consensus */
export interface ConsensusRequest {
  prompt: string;
  participants: Participant[];
  options: ConsensusOptions;
  /** A follow-up run only: the earlier turns, oldest first. */
  thread?: ThreadTurn[];
}

/** A frozen snapshot of a completed run — used for export + share links */
export interface SessionSnapshot {
  v: 1;
  prompt: string;
  engine: EngineType;
  options: ConsensusOptions;
  participants: Participant[];
  rounds: ConsensusRound[];
  finalScore: number | null;
  finalSummary: string | null;
  judge: JudgeResult | null;
  disagreements: Disagreement[];
  /** Optional — older permalinks predate the claim-extraction feature. */
  claims?: ClaimDigest | null;
  /**
   * Optional — Red team runs only: the engine's ledger as it stood when the
   * run ended, kept for whoever reads the raw record. The app does not read
   * it back: on screen, in both exports and in the comparison tables the
   * ledger is computed again from `rounds` (`ledgerFromTranscript`).
   */
  attackLedger?: AttackLedger | null;
  /**
   * Optional — a follow-up run only: the earlier turns of the conversation
   * as this run's panel was given them. Each turn of a conversation is its
   * own snapshot; this is the hand-over between them, not their transcripts.
   */
  thread?: ThreadTurn[];
  tokenTotal: TokenUsage | null;
  createdAt: number;
}

/** Top-level views of the single-page app (driven by `ArenaState.view`). */
export type AppView = "setup" | "run" | "history";

/** Options for `ArenaState.loadSnapshot`. */
export interface LoadSnapshotOptions {
  /**
   * Open the snapshot read-only (`sharedView: true`, the permalink
   * behaviour) or as an editable run the user can re-run
   * (`sharedView: false`, e.g. reopening from History). Defaults to `true`.
   */
  sharedView?: boolean;
  /**
   * Keep the store's current `options` (the user's Setup configuration)
   * instead of replacing them with `snapshot.options`. Used when opening
   * one engine's result from the Compare engines table. Defaults to `false`.
   */
  keepOptions?: boolean;
}

/** Global app state managed by Zustand */
export interface ArenaState {
  // Available models (fetched from server)
  availableModels: ModelInfo[];
  /** Beside `availableModels`: how much output a call to each model can be billed, by `ModelInfo.id`. */
  outputProfiles: Record<string, ModelOutputProfile>;
  modelsLoading: boolean;

  // Configuration
  participants: Participant[];
  prompt: string;
  options: ConsensusOptions;

  // Consensus execution state
  isRunning: boolean;
  currentRound: number;
  rounds: ConsensusRound[];
  activeStreams: Record<string, string>;
  finalScore: number | null;
  finalSummary: string | null;
  progress: number; // 0-1
  roundsCompleted: number;

  // Judge, disagreements, early stop
  disagreements: Disagreement[];
  judge: JudgeResult | null;
  judgeStream: string;
  judgeRunning: boolean;
  earlyStopped: { round: number; delta: number; reason: string } | null;
  tokenTotal: TokenUsage;
  usageByParticipant: Record<string, TokenUsage>;

  // Claim-level disagreement extraction
  claims: ClaimDigest | null;
  claimsRunning: boolean;

  /** Red team runs: every attack filed so far and how it ended; null otherwise. */
  attackLedger: AttackLedger | null;

  // Engine Sweep Mode
  sweepActive: boolean;
  sweepEngines: EngineType[];
  sweepCurrentIndex: number;
  sweepResults: SessionSnapshot[];

  /**
   * The options of the run in the store: what `startConsensus` sent (engine
   * and rounds as the engine runs them) or the loaded snapshot's. Differs
   * from `options` after a sweep leg, after Setup changes while a run
   * streams, or after a snapshot was opened with `keepOptions`. Null until
   * a run starts or loads, and after `reset`.
   */
  runOptions: ConsensusOptions | null;
  /**
   * The question the run in the store was asked: what `startConsensus` sent,
   * or the loaded snapshot's. `prompt` is Setup's box, which can be edited
   * after the run; the header, exports, permalinks, a follow-up's hand-over
   * and Re-run all read this one. Null until a run starts or loads, and
   * after `reset`.
   */
  runPrompt: string | null;
  /**
   * The earlier turns of the conversation the run in the store belongs to,
   * as its panel was (or will be) given them; empty for a first question.
   * Re-run sends it again, a follow-up extends it, a run started from Setup
   * and `reset` clear it, and a loaded snapshot brings its own.
   */
  thread: ThreadTurn[];
  /** Why the last run failed (`failConsensus`); null while running, after a normal finish or a stop. */
  runError: string | null;

  // Shared-session replay flag
  sharedView: boolean;

  // Compare attempts: the pasted candidates (Setup) and the run state
  attempts: AttemptDraft[];
  compare: CompareRunState | null;

  // Cancellation
  abortController: AbortController | null;

  // Which top-level view is showing. Only `setView` changes it — lifecycle
  // actions (start / reset / loadSnapshot) deliberately leave it alone.
  view: AppView;
  /** `Date.now()` when the current run started (`startConsensus`); null when idle/reset/loaded. */
  runStartedAt: number | null;
  /** `Date.now()` when the current run completed or was cancelled; null while running. */
  runEndedAt: number | null;

  // Actions — configuration
  /** The server's model list, with the output profiles it sent beside it (none: all cleared). */
  setAvailableModels: (
    models: ModelInfo[],
    outputProfiles?: Record<string, ModelOutputProfile>,
  ) => void;
  setModelsLoading: (loading: boolean) => void;
  addParticipant: (model: ModelInfo, persona: Persona, customSpec?: CustomPersonaSpec) => void;
  removeParticipant: (id: string) => void;
  updateParticipantPersona: (id: string, persona: Persona) => void;
  updateParticipantModel: (id: string, model: ModelInfo) => void;
  setPrompt: (prompt: string) => void;
  setRoundCount: (count: number) => void;
  setOption: <K extends keyof ConsensusOptions>(key: K, value: ConsensusOptions[K]) => void;

  // Actions — lifecycle
  /**
   * Start a run of `engine` (default: `options.engine`) asking `question`
   * (default: Setup's box); records `runOptions` and `runPrompt`.
   */
  startConsensus: (engine?: EngineType, question?: string) => AbortController;
  cancelConsensus: () => void;
  appendToken: (participantId: string, round: number, token: string) => void;
  completeParticipantRound: (
    participantId: string,
    round: number,
    confidence: number,
    fullContent: string,
    usage?: TokenUsage,
    durationMs?: number,
    error?: string,
    role?: RedTeamRole,
  ) => void;
  startRound: (round: number, type: RoundType, label: string) => void;
  endRound: (round: number, consensusScore: number) => void;
  addDisagreements: (round: number, items: Disagreement[]) => void;
  setEarlyStopped: (info: { round: number; delta: number; reason: string }) => void;
  startJudge: (modelId: string, providerName: string) => void;
  appendJudgeToken: (token: string) => void;
  completeJudge: (result: JudgeResult) => void;
  startClaims: (modelId: string, providerName: string) => void;
  completeClaims: (digest: ClaimDigest) => void;
  /** Replace the Red team attack ledger (the engine re-sends it as it fills in). */
  setAttackLedger: (ledger: AttackLedger) => void;
  startSweep: (engines: readonly EngineType[]) => void;
  setSweepCurrentIndex: (i: number) => void;
  pushSweepResult: (snapshot: SessionSnapshot) => void;
  clearSweep: () => void;
  /** Abort the current run AND tear down sweep state in one click. */
  cancelSweep: () => void;
  /**
   * Mark the sweep as no longer active (hides "Engine sweep" / "Sweep
   * complete") while keeping `sweepEngines` and `sweepResults`, so the
   * Compare engines table stays visible.
   */
  dismissSweep: () => void;
  completeConsensus: (finalScore: number, summary: string, roundsCompleted: number) => void;
  /** End the run with an error: no final score, `runError` set, spinners cleared. */
  failConsensus: (message: string) => void;
  /**
   * Make the finished run in the store an earlier turn and `question` the
   * one to ask next. The caller then starts the run.
   */
  beginFollowUp: (question: string) => void;
  /** Forget the earlier turns: the next run starts a new conversation. */
  clearThread: () => void;
  reset: () => void;

  // Actions — Compare attempts
  addAttempt: () => void;
  removeAttempt: (id: string) => void;
  updateAttempt: (id: string, patch: Partial<Pick<AttemptDraft, "label" | "content">>) => void;
  addAttemptCheck: (id: string) => void;
  updateAttemptCheck: (id: string, index: number, patch: Partial<AttemptCheck>) => void;
  removeAttemptCheck: (id: string, index: number) => void;
  /** Apply one /api/adjudicate SSE event to `compare` (no-op when not running). */
  applyCompareEvent: (event: CompareEvent) => void;

  // Views
  setView: (view: AppView) => void;

  // Snapshot / replay
  loadSnapshot: (snapshot: SessionSnapshot, opts?: LoadSnapshotOptions) => void;
  getSnapshot: () => SessionSnapshot;
}
