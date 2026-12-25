// The Red team engine fed answers that a model wrote.
//
// The other Red team tests script the model, so they only prove the engine
// reads text written to suit it. tests/fixtures/red-team-recorded-run.json
// is one whole run whose answers a model wrote to the prompts
// lib/red-team.ts builds. It is a parser fixture: a parser that stops
// reading prose of this kind fails here. It is not evidence of how often
// models keep the format in the app (the fixture's "about" field says how
// it was recorded and what that leaves out).

import { describe, it, expect, vi, beforeAll } from "vitest";
import { PERSONAS } from "@/lib/personas";
import {
  OUTCOME_LABELS,
  RED_TEAM_JUDGE_SYSTEM_PROMPT,
  attackWordBudget,
  finalRoundBudget,
  formatLedgerTally,
  ledgerFromTranscript,
  rulingIdsFor,
  summarizeLedger,
} from "@/lib/red-team";
import { DEFAULT_OPTIONS } from "@/lib/store";
import type {
  AttackLedger,
  ConsensusEvent,
  JudgeResult,
  Participant,
  RoundResponse,
} from "@/lib/types";
import recorded from "./fixtures/red-team-recorded-run.json";

vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: () => {
    const make = (modelId: string) => ({ modelId });
    return Object.assign(make, { chat: make, responses: make });
  },
}));

interface ModelCall {
  system: string;
  prompt: string;
}
const calls: ModelCall[] = [];

vi.mock("ai", () => ({
  streamText: vi.fn((opts: ModelCall) => {
    calls.push({ system: opts.system, prompt: opts.prompt });
    const text = recordedReply(opts);
    return {
      textStream: (async function* () {
        yield text;
      })(),
      usage: Promise.resolve({ inputTokens: 100, outputTokens: 50 }),
    };
  }),
}));

vi.mock("@/lib/providers", () => ({
  findResolvedModel: () => ({
    providerId: "test",
    providerName: "Test",
    modelId: "test-model",
    baseUrl: "https://test.example/v1",
    apiKey: "test-key",
  }),
}));

const { runConsensus } = await import("@/lib/consensus-engine");

const PANEL: Participant[] = recorded.seats.map((s) => ({
  id: s.id,
  modelInfo: { id: "test:test-model", providerId: "test", providerName: "Test", modelId: "m" },
  persona: PERSONAS.find((p) => p.id === s.personaId) as Participant["persona"],
}));

/** The recorded answer to this call: the judge's, the round's attacker's, or the seat's. */
function recordedReply(call: ModelCall): string {
  if (call.system === RED_TEAM_JUDGE_SYSTEM_PROMPT) return recorded.judge;
  const round = Number(/Round (\d+)\//.exec(call.system)?.[1]);
  const inRound = recorded.replies.filter((r) => r.round === round);
  const reply = call.system.includes("RED TEAM ATTACKER")
    ? inRound.find((r) => r.role === "attacker")
    : inRound.find(
        (r) =>
          r.participantId === PANEL.find((p) => call.system.startsWith(p.persona.systemPrompt))?.id,
      );
  if (!reply) throw new Error(`no recorded reply for a round ${round} call`);
  return reply.content;
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

describe("Red team engine on a recorded run", () => {
  let events: ConsensusEvent[];
  let ledger: AttackLedger;
  let answers: Array<Extract<ConsensusEvent, { type: "participant-end" }>>;

  beforeAll(async () => {
    events = [];
    await runConsensus(
      recorded.question,
      PANEL,
      {
        ...DEFAULT_OPTIONS,
        engine: "adversarial",
        rounds: recorded.rounds,
        extractClaimsEnabled: false,
        judgeEnabled: true,
        judgeModelId: "test:test-model",
      },
      (e) => events.push(e),
    );
    ledger = events.flatMap((e) => (e.type === "attack-ledger" ? [e.ledger] : [])).at(-1)!;
    answers = events.flatMap((e) => (e.type === "participant-end" ? [e] : []));
  });

  it("asks for every recorded answer once: three seats, four rounds, one judge", () => {
    expect(PANEL.map((p) => p.persona.id)).toEqual(recorded.seats.map((s) => s.personaId));
    expect(calls).toHaveLength(recorded.replies.length + 1);
    expect(answers.map((a) => [a.round, a.participantId, a.role ?? null])).toEqual(
      recorded.replies.map((r) => [r.round, r.participantId, r.role ?? null]),
    );
    expect(answers.every((a) => !a.error)).toBe(true);
  });

  it("reads each answer's confidence from its own last line, none defaulted", () => {
    for (const [i, a] of answers.entries()) {
      const stated = /\nCONFIDENCE: (\d+)$/.exec(recorded.replies[i].content);
      expect(stated, `round ${a.round} ${a.participantId}`).not.toBeNull();
      expect(a.confidence).toBe(Number(stated?.[1]));
    }
  });

  it("files every attack with a quote the target really wrote", () => {
    expect(ledger.unparsedRounds).toEqual([]);
    expect(ledger.dropped).toBe(0);
    expect(
      ledger.attacks.map((a) => [a.id, a.round, a.attackerId, a.targetId, a.severity]),
    ).toEqual([
      ["a1", 2, "p-1", "p-2", "major"],
      ["a2", 2, "p-1", "p-3", "major"],
      ["a3", 3, "p-2", "p-1", "major"],
      ["a4", 3, "p-2", "p-3", "minor"],
    ]);
    for (const a of ledger.attacks) {
      expect(a.quoteVerified, a.id).toBe(true);
      expect(a.quoteRound, a.id).toBe(1);
      // The quote is in the target's opening as written, punctuation and all.
      const opening = recorded.replies.find((r) => r.round === 1 && r.participantId === a.targetId);
      expect(opening?.content).toContain(a.quote);
      expect(a.argument.length, a.id).toBeGreaterThan(200);
    }
  });

  it("reads every verdict and every ruling, and lets the bench overrule the target", () => {
    expect(ledger.attacks.map((a) => a.defense)).toEqual([
      "partial",
      "partial",
      "partial",
      "partial",
    ]);
    // Each seat ruled on exactly the exchanges it took no part in.
    expect(ledger.attacks.map((a) => a.rulings)).toEqual([
      [{ participantId: "p-3", ruling: "partial" }],
      [{ participantId: "p-2", ruling: "landed" }],
      [{ participantId: "p-3", ruling: "landed" }],
      [{ participantId: "p-1", ruling: "partial" }],
    ]);
    // a2 and a3: the target said "partly", the uninvolved seat said the claim fell.
    expect(ledger.attacks.map((a) => a.outcome)).toEqual([
      "partial",
      "landed",
      "landed",
      "partial",
    ]);
    expect(formatLedgerTally(summarizeLedger(ledger, PANEL))).toBe(
      "4 attacks · 2 landed · 2 partly landed · 0 missed",
    );
  });

  it("rebuilds the same ledger from the transcript alone, as a saved run does", () => {
    const rounds = new Map<number, RoundResponse[]>();
    for (const a of answers) {
      rounds.set(a.round, [
        ...(rounds.get(a.round) ?? []),
        {
          participantId: a.participantId,
          roundNumber: a.round,
          content: a.fullContent,
          confidence: a.confidence,
          timestamp: 0,
          ...(a.role ? { role: a.role } : {}),
        },
      ]);
    }
    const transcript = [...rounds].map(([number, responses]) => ({ number, responses }));
    expect(ledgerFromTranscript(PANEL, transcript)).toEqual(ledger);
  });

  it("finds every section of the judge's synthesis", () => {
    const end = events.find((e) => e.type === "judge-end") as { result: JudgeResult };
    expect(end.result.stressVerdict).toMatch(/^Attack a1 \(p-1 against p-2's claim/);
    expect(end.result.majorityPosition).toMatch(/^All three participants/);
    expect(end.result.minorityPositions).toMatch(
      /^No participant dissents from the recommendation/,
    );
    expect(
      end.result.unresolvedDisputes.split("\n").filter((l) => l.startsWith("- ")),
    ).toHaveLength(5);
  });

  it("holds a judge's synthesis that gives every attack the outcome the ledger gives it", () => {
    // The judge is told to report the ledger's outcome, not the target's own word.
    // This reply does, for a2 and a3 too, where the target said "partial".
    const end = events.find((e) => e.type === "judge-end") as { result: JudgeResult };
    for (const a of ledger.attacks) {
      const said = new RegExp(`Attack ${a.id} \\([^)]*\\) was ([A-Z ]+?)[;,.]`).exec(
        end.result.stressVerdict ?? "",
      );
      expect(said?.[1], a.id).toBe(OUTCOME_LABELS[a.outcome].label.toUpperCase());
    }
  });

  it("stays inside the answer lengths the budgets allow for", () => {
    // tests/red-team.test.ts budgets for answers half as long again as asked.
    const SLACK = 1.5;
    for (const a of answers) {
      const label = `round ${a.round} ${a.participantId}`;
      if (a.round === 1) expect(words(a.fullContent), label).toBeLessThanOrEqual(450 * SLACK);
      else if (a.role === "defender")
        expect(words(a.fullContent), label).toBeLessThanOrEqual(400 * SLACK);
      else if (!a.role) {
        const owed = rulingIdsFor(a.participantId, ledger).length;
        const { reasonWords, positionWords } = finalRoundBudget(owed);
        expect(words(a.fullContent), label).toBeLessThanOrEqual(
          (positionWords + owed * (reasonWords + 3)) * SLACK,
        );
      }
    }
    for (const a of ledger.attacks) {
      expect(words(a.argument), a.id).toBeLessThanOrEqual(attackWordBudget(2) * SLACK);
    }
  });
});
