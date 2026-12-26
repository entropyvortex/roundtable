// Red team engine, end to end against a scripted model: what each seat
// is shown, what the ledger records and what reaches the judge.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { PERSONAS } from "@/lib/personas";
import { RED_TEAM_JUDGE_SYSTEM_PROMPT, ledgerFromTranscript } from "@/lib/red-team";
import { DEFAULT_OPTIONS } from "@/lib/store";
import type {
  AttackLedger,
  ConsensusEvent,
  ConsensusOptions,
  JudgeResult,
  Participant,
  RoundResponse,
} from "@/lib/types";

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

/** What the fake model answers; a thrown error is a failed provider call. */
let script: (call: ModelCall) => string = () => "Analysis complete.\nCONFIDENCE: 70";
/** How long the fake model takes to answer, in ms. Live providers do not finish in seat order. */
let delayFor: (call: ModelCall) => number = () => 0;
const calls: ModelCall[] = [];

vi.mock("ai", () => ({
  streamText: vi.fn((opts: ModelCall) => {
    calls.push({ system: opts.system, prompt: opts.prompt });
    const text = script(opts);
    const ms = delayFor(opts);
    return {
      textStream: (async function* () {
        if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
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

const seat = (id: string, personaIdx: number): Participant => ({
  id,
  modelInfo: { id: "test:test-model", providerId: "test", providerName: "Test", modelId: "m" },
  persona: PERSONAS[personaIdx],
});
const PANEL = [seat("p-1", 0), seat("p-2", 1), seat("p-3", 2)];

const opts = (o: Partial<ConsensusOptions>): ConsensusOptions => ({
  ...DEFAULT_OPTIONS,
  engine: "adversarial",
  extractClaimsEnabled: false,
  ...o,
});

/** The seat a participant call belongs to (the attacker has no persona, so: null). */
function seatOf(call: ModelCall): string | null {
  const i = PANEL.findIndex((p) => call.system.startsWith(p.persona.systemPrompt));
  return i < 0 ? null : PANEL[i].id;
}
const isAttacker = (c: ModelCall) => c.system.includes("RED TEAM ATTACKER");
const isDefender = (c: ModelCall) => c.system.includes("DEFENDER this round");
const isFinal = (c: ModelCall) => c.system.includes("FINAL POST-STRESS SYNTHESIS");
const isJudge = (c: ModelCall) => c.system === RED_TEAM_JUDGE_SYSTEM_PROMPT;
const roundOf = (c: ModelCall) => Number(/Round (\d+)\//.exec(c.system)?.[1]);

const OPENING: Record<string, string> = {
  "p-1": "Rewrite the billing service now. The legacy module cannot be patched safely.",
  "p-2": "Keep the monolith for a year. Splitting the database first removes most of the risk.",
  "p-3": "Run both systems in parallel. A dual-write window of six weeks is enough.",
};

const ATTACKS: Record<number, string> = {
  // Round 2, p-1 attacks. The quote pinned on p-3 is one p-3 never wrote.
  2: `ATTACK 1
TARGET: p-2
QUOTE: "Splitting the database first removes most of the risk."
SEVERITY: MAJOR
WHY: The split needs the dual write nobody has budgeted for.

ATTACK 2
TARGET: p-3
QUOTE: "Parallel systems cost nothing to operate."
SEVERITY: FATAL
WHY: Two systems double the on-call load.
CONFIDENCE: 90`,
  // Round 3, p-2 attacks. The quote from p-3 comes from its round 2 defense.
  3: `ATTACK 1
TARGET: p-1
QUOTE: "The legacy module cannot be patched safely."
SEVERITY: MINOR
WHY: Three of its five defects were patched last quarter.

ATTACK 2
TARGET: p-3
QUOTE: "I now budget a second on-call rotation."
SEVERITY: MAJOR
WHY: A second rotation cannot be staffed before the migration date.
CONFIDENCE: 60`,
};

const DEFENSES: Record<string, string> = {
  "2:p-2": "The split is staged table by table.\nVERDICT: REBUT\nCONFIDENCE: 72",
  "2:p-3": "Fair point. I now budget a second on-call rotation.\nVERDICT: CONCEDE\nCONFIDENCE: 40",
  "3:p-1":
    "Some defects were patched; the ledger tables cannot be.\nVERDICT: PARTIAL\nCONFIDENCE: 66",
  "3:p-3": "Staffing is tight but possible.\nCONFIDENCE: 45", // no verdict line
};

const FINALS: Record<string, string> = {
  // p-1 filed a1 and a2 and was the target of a3: only its ruling on a4 counts.
  "p-1":
    "RULING a1: LANDED - mine\nRULING a4: MISSED - staffing is solvable\nFinal: rewrite.\nCONFIDENCE: 70",
  "p-2": "RULING a2: LANDED - the load does double\nFinal: keep the monolith.\nCONFIDENCE: 74",
  "p-3":
    "RULING a1: MISSED - staging works\nRULING a3: PARTIAL - half the defects\nFinal: parallel run.\nCONFIDENCE: 50",
};

const JUDGE = `## Stress Test Verdict
a2 landed and p-3 changed its plan; a1 and a4 missed.

## Majority Position
No majority.

## Minority Positions
Three separate plans.

## Unresolved Disputes
None

## Synthesis Confidence
80
JUDGE_CONFIDENCE: 80`;

function fullRunScript(call: ModelCall): string {
  if (isJudge(call)) return JUDGE;
  if (isAttacker(call)) return ATTACKS[roundOf(call)];
  const id = seatOf(call) as string;
  if (isDefender(call)) return DEFENSES[`${roundOf(call)}:${id}`];
  if (isFinal(call)) return FINALS[id];
  return `${OPENING[id]}\nCONFIDENCE: 80`;
}

async function run(
  participants: Participant[],
  options: Partial<ConsensusOptions>,
): Promise<ConsensusEvent[]> {
  const events: ConsensusEvent[] = [];
  await runConsensus("Rewrite or patch?", participants, opts(options), (e) => events.push(e));
  return events;
}

const ledgers = (events: ConsensusEvent[]): AttackLedger[] =>
  events.flatMap((e) => (e.type === "attack-ledger" ? [e.ledger] : []));

/** The transcript a client holds after these events: per round, the answers as they ended. */
function transcriptOf(
  events: ConsensusEvent[],
): Array<{ number: number; responses: RoundResponse[] }> {
  const rounds = new Map<number, RoundResponse[]>();
  for (const e of events) {
    if (e.type === "round-start") rounds.set(e.round, []);
    if (e.type !== "participant-end") continue;
    rounds.get(e.round)?.push({
      participantId: e.participantId,
      roundNumber: e.round,
      content: e.fullContent,
      confidence: e.confidence,
      timestamp: 0,
      ...(e.error ? { error: e.error } : {}),
      ...(e.role ? { role: e.role } : {}),
    });
  }
  return [...rounds].map(([number, responses]) => ({ number, responses }));
}

/**
 * A saved run gets its ledger from its transcript, not from these events.
 * The two have to agree, or a run would change when it is reopened.
 */
function expectSameLedgerFromTranscript(participants: Participant[], events: ConsensusEvent[]) {
  expect(ledgerFromTranscript(participants, transcriptOf(events))).toEqual(
    ledgers(events).at(-1) ?? null,
  );
}

describe("Red team engine", () => {
  beforeEach(() => {
    calls.length = 0;
    script = () => "Analysis complete.\nCONFIDENCE: 70";
    delayFor = () => 0;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  describe("a full run: three seats, two attack rounds", () => {
    let events: ConsensusEvent[];
    beforeEach(async () => {
      script = fullRunScript;
      events = await run(PANEL, {
        rounds: 4,
        judgeEnabled: true,
        judgeModelId: "test:test-model",
      });
    });

    it("makes the same number of calls as before: seats × rounds, plus the judge", () => {
      expect(calls).toHaveLength(3 * 4 + 1);
      expect(calls.filter(isAttacker)).toHaveLength(2);
      expect(calls.filter(isDefender)).toHaveLength(4);
      expect(calls.filter(isFinal)).toHaveLength(3);
    });

    it("re-sends the ledger as it fills in: attacks, defenses, attacks, defenses, rulings", () => {
      const sent = ledgers(events);
      expect(sent.map((l) => l.attacks.length)).toEqual([2, 2, 4, 4, 4]);
      expect(sent[0].attacks.map((a) => a.defense)).toEqual([null, null]);
      expect(sent[1].attacks.map((a) => a.defense)).toEqual(["rebut", "concede"]);
      expect(sent[3].attacks.every((a) => a.rulings.length === 0)).toBe(true);
    });

    it("ends with every attack, its quote check, the verdict, the rulings and the outcome", () => {
      const final = ledgers(events).at(-1) as AttackLedger;
      expect(final.unparsedRounds).toEqual([]);
      expect(final.dropped).toBe(0);
      expect(
        final.attacks.map((a) => ({
          id: a.id,
          round: a.round,
          from: a.attackerId,
          on: a.targetId,
          verified: a.quoteVerified,
          quoteRound: a.quoteRound,
          severity: a.severity,
          defense: a.defense,
          rulings: a.rulings,
          outcome: a.outcome,
        })),
      ).toEqual([
        {
          id: "a1",
          round: 2,
          from: "p-1",
          on: "p-2",
          verified: true,
          quoteRound: 1,
          severity: "major",
          defense: "rebut",
          rulings: [{ participantId: "p-3", ruling: "missed" }],
          outcome: "missed",
        },
        {
          id: "a2",
          round: 2,
          from: "p-1",
          on: "p-3",
          verified: false, // p-3 never wrote that sentence
          quoteRound: undefined,
          severity: "fatal",
          defense: "concede",
          rulings: [{ participantId: "p-2", ruling: "landed" }],
          outcome: "landed",
        },
        {
          id: "a3",
          round: 3,
          from: "p-2",
          on: "p-1",
          verified: true,
          quoteRound: 1,
          severity: "minor",
          defense: "partial",
          rulings: [{ participantId: "p-3", ruling: "partial" }],
          outcome: "partial",
        },
        {
          id: "a4",
          round: 3,
          from: "p-2",
          on: "p-3",
          verified: true,
          quoteRound: 2, // quoted from p-3's round 2 defense
          severity: "major",
          defense: null, // p-3 stated no verdict
          rulings: [{ participantId: "p-1", ruling: "missed" }],
          outcome: "missed",
        },
      ]);
    });

    it("stamps the role on stress-round answers only", () => {
      const roles = events.flatMap((e) =>
        e.type === "participant-end" ? [`${e.round}:${e.participantId}:${e.role ?? "-"}`] : [],
      );
      expect(roles.sort()).toEqual(
        [
          "1:p-1:-",
          "1:p-2:-",
          "1:p-3:-",
          "2:p-1:attacker",
          "2:p-2:defender",
          "2:p-3:defender",
          "3:p-1:defender",
          "3:p-2:attacker",
          "3:p-3:defender",
          "4:p-1:-",
          "4:p-2:-",
          "4:p-3:-",
        ].sort(),
      );
    });

    it("scores a stress round on its defenders, not on the attacker's attack confidence", () => {
      const round2 = events.find((e) => e.type === "round-end" && e.round === 2);
      // Defenders said 72 and 40; the attacker's 90 is out of band.
      expect(round2).toMatchObject({ consensusScore: 48 });
    });

    it("never puts a participant's words in a system prompt", () => {
      const written = [
        ...Object.values(OPENING),
        "dual write nobody has budgeted",
        "staged table by table",
        "second on-call rotation",
        "staffing is solvable",
      ];
      for (const call of calls) {
        for (const text of written) expect(call.system).not.toContain(text);
      }
    });

    it("shows the round 2 attacker its targets and not itself", () => {
      const attacker = calls.filter(isAttacker)[0];
      expect(attacker.prompt).toContain(OPENING["p-2"]);
      expect(attacker.prompt).toContain(OPENING["p-3"]);
      expect(attacker.prompt).not.toContain(OPENING["p-1"]);
      expect(attacker.prompt).not.toContain("ALREADY ATTACKED");
    });

    it("shows the round 3 attacker positions, not the earlier attack, and what was already attacked", () => {
      const attacker = calls.filter(isAttacker)[1]; // p-2
      expect(attacker.prompt).toContain(OPENING["p-1"]);
      expect(attacker.prompt).toContain("I now budget a second on-call rotation."); // p-3's defense
      // p-2's own opening and defense are not targets.
      expect(attacker.prompt).not.toContain(OPENING["p-2"].split(". ")[0]);
      expect(attacker.prompt).not.toContain("staged table by table");
      // p-1's round 2 attack is not one of p-1's positions.
      expect(attacker.prompt).not.toContain("The split needs the dual write");
      expect(attacker.prompt).toContain("- a1 (round 2) on p-2:");
      expect(attacker.prompt).toContain("the target's verdict: CONCEDE");
    });

    it("shows a defender its own position and the one attack on it", () => {
      const p3 = calls.find((c) => isDefender(c) && roundOf(c) === 2 && seatOf(c) === "p-3");
      expect(p3?.prompt).toContain("You are participant p-3.");
      expect(p3?.prompt).toContain(OPENING["p-3"]);
      expect(p3?.prompt).toContain("Two systems double the on-call load.");
      expect(p3?.prompt).toContain("This quote was not found in your statements");
      expect(p3?.prompt).not.toContain(OPENING["p-1"]);
      expect(p3?.prompt).not.toContain(OPENING["p-2"]);
      expect(p3?.prompt).not.toContain("The split needs the dual write"); // the attack on p-2
    });

    it("asks each seat to rule only on the exchanges it took no part in", () => {
      const final = (id: string) => calls.find((c) => isFinal(c) && seatOf(c) === id) as ModelCall;
      expect(final("p-1").system).toContain("you took no part in: a4.");
      expect(final("p-1").prompt).toContain("RULE ON: a4");
      expect(final("p-2").prompt).toContain("RULE ON: a2");
      expect(final("p-3").prompt).toContain("RULE ON: a1, a3");
      // Everyone reads every exchange, labelled.
      expect(final("p-3").prompt).toContain(
        "[a1 · round 2 · ATTACKER p-1 → TARGET p-2 · rated MAJOR]",
      );
      expect(final("p-3").prompt).toContain("Defense by p-2 (its verdict: REBUT):");
      expect(final("p-3").prompt).toContain("Defense by p-3 (its verdict: none stated):");
      // Other seats' confidence figures are not passed on.
      expect(final("p-3").prompt).not.toMatch(/confidence/i);
    });

    it("gives the judge the ledger and keeps its stress verdict", () => {
      const judgeCall = calls.find(isJudge) as ModelCall;
      expect(judgeCall.prompt).toContain("QUESTION UNDER DEBATE:\nRewrite or patch?");
      expect(judgeCall.prompt).toContain("--- ATTACK LEDGER ---");
      expect(judgeCall.prompt).toContain("a2 · OUTCOME: LANDED · round 2 · attacker p-1");
      expect(judgeCall.prompt).toContain(
        [
          "  decided by: the one seat that took no part (landed 1, partial 0, missed 0)",
          "  the target's own verdict: CONCEDE (agrees with the outcome)",
        ].join("\n"),
      );
      expect(judgeCall.prompt).toContain("Final: parallel run.");
      const end = events.find((e) => e.type === "judge-end") as { result: JudgeResult };
      expect(end.result.stressVerdict).toBe(
        "a2 landed and p-3 changed its plan; a1 and a4 missed.",
      );
      expect(end.result.majorityPosition).toBe("No majority.");
      expect(end.result.unresolvedDisputes).toBe("None");
    });

    it("can be computed again from the transcript alone", () => {
      expect(ledgers(events).at(-1)?.attacks).toHaveLength(4);
      expectSameLedgerFromTranscript(PANEL, events);
    });

    it("reports the tally in the closing summary", () => {
      const done = events.at(-1);
      expect(done).toMatchObject({ type: "consensus-complete", roundsCompleted: 4 });
      expect(done?.type === "consensus-complete" && done.summary).toBe(
        "Adversarial Red Team completed 4 rounds with 3 participants. 4 attacks · 1 landed · 1 partly landed · 2 missed. Final post-stress consensus score: 59%.",
      );
    });
  });

  it("skips the defenders when the attacker's call fails and says so in the ledger", async () => {
    script = (call) => {
      if (isAttacker(call)) throw new Error("upstream 503");
      return `${OPENING[seatOf(call) as string] ?? "Final."}\nCONFIDENCE: 80`;
    };
    const events = await run(PANEL, { rounds: 3 });

    // 3 openings + the failed attacker + 3 finals; nobody defends against an error.
    expect(calls).toHaveLength(7);
    expect(calls.filter(isDefender)).toHaveLength(0);
    expect(ledgers(events)).toEqual([
      { attacks: [], unparsedRounds: [{ round: 2, attackerId: "p-1" }], dropped: 0 },
    ]);

    const attackerEnd = events.find((e) => e.type === "participant-end" && e.round === 2);
    expect(attackerEnd).toMatchObject({ participantId: "p-1", role: "attacker" });
    expect(attackerEnd?.type === "participant-end" && attackerEnd.error).toContain("upstream 503");

    // The round still closes, on the score it started with.
    const scores = events.flatMap((e) => (e.type === "round-end" ? [e.consensusScore] : []));
    expect(scores).toHaveLength(3);
    expect(scores[1]).toBe(scores[0]);

    const final = calls.find(isFinal) as ModelCall;
    expect(final.system).toContain("State your final position.");
    expect(final.prompt).toContain("(no attack was recorded in this run)");
    const done = events.at(-1);
    expect(done?.type === "consensus-complete" && done.summary).toContain("No attacks recorded.");
    expectSameLedgerFromTranscript(PANEL, events);
  });

  it("does not attack a seat whose opening failed, and does not ask it to defend", async () => {
    // p-2's provider fails on the opening only. The fake attacker still names it.
    script = (call) => {
      if (isAttacker(call)) return ATTACKS[2];
      const id = seatOf(call) as string;
      if (isDefender(call)) return DEFENSES[`2:${id}`];
      if (isFinal(call))
        return id === "p-2"
          ? "RULING a1: LANDED - doubled load\nFinal.\nCONFIDENCE: 60"
          : "Final.\nCONFIDENCE: 60";
      if (id === "p-2") throw new Error("HTTP 400");
      return `${OPENING[id]}\nCONFIDENCE: 80`;
    };
    const events = await run(PANEL, { rounds: 3 });

    // The attacker is shown one target, and the budget is the one-target budget.
    const attackerCall = calls.find(isAttacker) as ModelCall;
    expect(attackerCall.prompt).toContain("[p-3 — opening position, round 1]");
    expect(attackerCall.prompt).not.toContain("p-2");
    expect(attackerCall.prompt).not.toContain("on record");

    // 3 openings (one failed) + the attacker + one defender + 3 finals.
    expect(calls).toHaveLength(8);
    expect(calls.filter(isDefender).map(seatOf)).toEqual(["p-3"]);

    // The block aimed at p-2 is dropped; the one on p-3 is the run's only attack.
    const final = ledgers(events).at(-1) as AttackLedger;
    expect(final.attacks.map((a) => [a.id, a.attackerId, a.targetId, a.defense])).toEqual([
      ["a1", "p-1", "p-3", "concede"],
    ]);
    expect(final.dropped).toBe(1);
    // p-2 took no part in the exchange, so its ruling counts once it answers.
    expect(final.attacks[0].rulings).toEqual([{ participantId: "p-2", ruling: "landed" }]);

    const done = events.at(-1);
    expect(done?.type === "consensus-complete" && done.summary).toContain(
      "1 attack · 1 landed · 0 partly landed · 0 missed. Final",
    );
    expectSameLedgerFromTranscript(PANEL, events);
  });

  it("makes no call in a stress round when no other seat has said anything", async () => {
    script = (call) => {
      const id = seatOf(call) as string;
      if (isFinal(call)) return "Final.\nCONFIDENCE: 60";
      if (id !== "p-1") throw new Error("HTTP 400");
      return `${OPENING[id]}\nCONFIDENCE: 80`;
    };
    const events = await run(PANEL, { rounds: 3 });

    // 3 openings (two failed) + 3 finals: no attacker, no defender.
    expect(calls).toHaveLength(6);
    expect(calls.filter(isAttacker)).toHaveLength(0);
    expect(calls.filter(isDefender)).toHaveLength(0);
    expect(ledgers(events)).toEqual([]);

    // The round still opens and closes, on the score it started with.
    expect(events.filter((e) => e.type === "round-start").map((e) => e.round)).toEqual([1, 2, 3]);
    const scores = events.flatMap((e) => (e.type === "round-end" ? [e.consensusScore] : []));
    expect(scores).toHaveLength(3);
    expect(scores[1]).toBe(scores[0]);

    const done = events.at(-1);
    expect(done?.type === "consensus-complete" && done.summary).toContain("No attacks recorded.");
    expectSameLedgerFromTranscript(PANEL, events);
  });

  it("gives a reopened run the same ledger when the seats answered out of seat order", async () => {
    // Found on a live run: four seats, two rulings per attack, and the faster
    // provider's seats finished the final round first.
    const four = [...PANEL, seat("p-4", 3)];
    const who = (call: ModelCall) =>
      four.find((p) => call.system.startsWith(p.persona.systemPrompt))?.id ?? "";
    script = (call) => {
      if (isAttacker(call))
        return 'ATTACK 1\nTARGET: p-2\nQUOTE: "Splitting the database first removes most of the risk."\nSEVERITY: MAJOR\nWHY: The split needs a dual write.\nCONFIDENCE: 80';
      const id = who(call);
      if (isDefender(call)) return "It is staged table by table.\nVERDICT: REBUT\nCONFIDENCE: 70";
      if (isFinal(call)) {
        if (id === "p-3") return "RULING a1: LANDED - nobody budgeted it\nFinal.\nCONFIDENCE: 60";
        if (id === "p-4") return "RULING a1: MISSED - staging answers it\nFinal.\nCONFIDENCE: 60";
        return "Final.\nCONFIDENCE: 60";
      }
      return `${OPENING[id] ?? "Wait a quarter. The numbers are not in yet."}\nCONFIDENCE: 80`;
    };
    const finalDelay: Record<string, number> = { "p-1": 45, "p-2": 30, "p-3": 15, "p-4": 0 };
    delayFor = (call) => (isFinal(call) ? (finalDelay[who(call)] ?? 0) : 0);
    const events = await run(four, { rounds: 3 });

    // The last seat's answer arrives first, so the stored round is not in seat order.
    const finished = events.flatMap((e) =>
      e.type === "participant-end" && e.round === 3 ? [e.participantId] : [],
    );
    expect(finished).toEqual(["p-4", "p-3", "p-2", "p-1"]);

    const live = ledgers(events).at(-1) as AttackLedger;
    expect(live.attacks[0].rulings).toEqual([
      { participantId: "p-3", ruling: "landed" },
      { participantId: "p-4", ruling: "missed" },
    ]);
    expect(live.attacks[0].outcome).toBe("split");
    expectSameLedgerFromTranscript(four, events);
  });

  it("still lets the seats answer an attacker that ignores the format", async () => {
    const two = PANEL.slice(0, 2);
    script = (call) => {
      if (isAttacker(call))
        return "Their whole plan is naive and I will not itemise why.\nCONFIDENCE: 95";
      if (isDefender(call)) return "It is not naive.\nVERDICT: REBUT\nCONFIDENCE: 80";
      return `${OPENING[seatOf(call) as string]}\nCONFIDENCE: 80`;
    };
    const events = await run(two, { rounds: 3 });

    expect(calls).toHaveLength(6);
    const defender = calls.find(isDefender) as ModelCall;
    expect(defender.prompt).toContain("it filed no attack against you in the required format");
    expect(defender.prompt).toContain("Their whole plan is naive and I will not itemise why.");
    expect(defender.prompt).not.toContain("CONFIDENCE: 95");

    const final = ledgers(events).at(-1) as AttackLedger;
    expect(final.attacks).toEqual([]);
    expect(final.unparsedRounds).toEqual([{ round: 2, attackerId: "p-1" }]);

    const finalCall = calls.find(isFinal) as ModelCall;
    expect(finalCall.prompt).toContain("--- STRESS-ROUND ANSWERS WITHOUT A RECORDED ATTACK ---");
    expect(finalCall.prompt).toContain("[round 2 · DEFENDER p-2]\nIt is not naive.");
    expectSameLedgerFromTranscript(two, events);
  });

  it("with two seats nobody is uninvolved: no rulings are asked for and the target's verdict stands", async () => {
    const two = PANEL.slice(0, 2);
    script = (call) => {
      if (isAttacker(call))
        return 'ATTACK 1\nTARGET: p-2\nQUOTE: "Splitting the database first removes most of the risk."\nSEVERITY: FATAL\nWHY: It is the risk.\nCONFIDENCE: 80';
      if (isDefender(call)) return "You are right.\nVERDICT: CONCEDE\nCONFIDENCE: 30";
      // A seat that rules on its own exchange anyway is ignored.
      if (isFinal(call)) return "RULING a1: MISSED\nFinal position.\nCONFIDENCE: 60";
      return `${OPENING[seatOf(call) as string]}\nCONFIDENCE: 80`;
    };
    const events = await run(two, { rounds: 3 });

    for (const call of calls.filter(isFinal)) {
      expect(call.system).not.toContain("RULING");
      expect(call.prompt).toContain("RULE ON: nothing. You took part in every exchange.");
    }
    const final = ledgers(events).at(-1) as AttackLedger;
    expect(final.attacks).toHaveLength(1);
    expect(final.attacks[0]).toMatchObject({
      id: "a1",
      defense: "concede",
      rulings: [],
      outcome: "conceded",
    });
    // The target conceded and nobody ruled: the summary says that, and not "1 landed".
    const done = events.at(-1);
    const summary = done?.type === "consensus-complete" ? done.summary : "";
    expect(summary).toContain(
      "with 2 participants. 1 attack · none ruled on · targets' own verdicts: 1 conceded. Final",
    );
    expect(summary).not.toMatch(/\d+ (landed|partly landed|missed)/);
    expectSameLedgerFromTranscript(two, events);
  });

  it("records a defender whose call fails as having stated no verdict", async () => {
    script = (call) => {
      if (isAttacker(call)) return ATTACKS[2];
      if (isDefender(call)) {
        if (seatOf(call) === "p-2") throw new Error("timeout");
        return DEFENSES["2:p-3"];
      }
      if (isFinal(call)) return "Final.\nCONFIDENCE: 60";
      return `${OPENING[seatOf(call) as string]}\nCONFIDENCE: 80`;
    };
    const events = await run(PANEL, { rounds: 3 });
    const final = ledgers(events).at(-1) as AttackLedger;
    expect(final.attacks.map((a) => [a.targetId, a.defense, a.outcome])).toEqual([
      ["p-2", null, "open"],
      ["p-3", "concede", "conceded"],
    ]);
    // The failed reply is shown to the final round as a failed call, not as an argument.
    const finalCall = calls.find(isFinal) as ModelCall;
    expect(finalCall.prompt).toContain("Defense by p-2: (no reply: the call failed)");
    // Three seats, but no final answer carried a ruling: nothing is counted as landed or missed.
    const done = events.at(-1);
    expect(done?.type === "consensus-complete" && done.summary).toContain(
      "2 attacks · none ruled on · targets' own verdicts: 1 conceded, 1 not stated. Final",
    );
    expectSameLedgerFromTranscript(PANEL, events);
  });

  it("tells the defender, the bench and the judge what was checked about each quote", async () => {
    script = (call) => {
      if (isJudge(call)) return JUDGE;
      if (isAttacker(call))
        return [
          // Word for word from p-2's opening, and too short to prove anything.
          'ATTACK 1\nTARGET: p-2\nQUOTE: "for a year"\nSEVERITY: MINOR\nWHY: A year of what?',
          // No QUOTE line at all.
          "ATTACK 2\nTARGET: p-3\nSEVERITY: MAJOR\nWHY: Nobody is named to reconcile the two ledgers.",
          "CONFIDENCE: 70",
        ].join("\n\n");
      if (isDefender(call)) return "It stands.\nVERDICT: REBUT\nCONFIDENCE: 70";
      if (isFinal(call)) return "Final.\nCONFIDENCE: 60";
      return `${OPENING[seatOf(call) as string]}\nCONFIDENCE: 80`;
    };
    const events = await run(PANEL, {
      rounds: 3,
      judgeEnabled: true,
      judgeModelId: "test:test-model",
    });

    const ledger = ledgers(events).at(-1) as AttackLedger;
    expect(ledger.attacks.map((a) => [a.targetId, a.quote, a.quoteVerified])).toEqual([
      ["p-2", "for a year", false],
      ["p-3", "", false],
    ]);

    const defenders = calls.filter(isDefender);
    const p2 = defenders.find((c) => seatOf(c) === "p-2") as ModelCall;
    expect(p2.prompt).toContain(
      'Quoted claim: "for a year"\n(This quote is too short to check against your statements.',
    );
    const p3 = defenders.find((c) => seatOf(c) === "p-3") as ModelCall;
    expect(p3.prompt).toContain("(The attacker quoted no claim.)");

    const final = calls.find(isFinal) as ModelCall;
    expect(final.prompt).toContain(
      'Quoted claim: "for a year" (too short to check against the target\'s text)',
    );
    expect(final.prompt).toContain("Quoted claim: (none)\nAttack: Nobody is named");

    const judge = calls.find(isJudge) as ModelCall;
    expect(judge.prompt).toContain(
      '  quoted claim: "for a year" (too short to check against the target\'s text)',
    );
    expect(judge.prompt).toContain("  quoted claim: (none)\n  attack: Nobody is named");

    // Nobody is told that a quote was "not found": none was looked for and missed.
    for (const call of calls) expect(call.prompt).not.toMatch(/not found/i);
    expectSameLedgerFromTranscript(PANEL, events);
  });

  it("emits no ledger when there is no attack round", async () => {
    const events = await run(PANEL, { rounds: 2 });
    expect(ledgers(events)).toEqual([]);
    expect(calls).toHaveLength(6);
    expectSameLedgerFromTranscript(PANEL, events);
  });
});
