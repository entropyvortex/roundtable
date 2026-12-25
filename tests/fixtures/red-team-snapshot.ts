// ─────────────────────────────────────────────────────────────
// Shared test fixture — a completed Red team run
// ─────────────────────────────────────────────────────────────
// 3 participants, 4 rounds: openings, two attack rounds (p-1 attacks,
// then p-2), final synthesis with rulings, and a judge verdict. The
// ledger is computed from the answers below with the same functions the
// engine uses, so its quotes verify against the text for real.
//
// What it contains, one of each:
//   a1  p-1 → p-2  quote found · rebutted · bench: landed   (a holdout)
//   a2  p-1 → p-3  quote NOT found · conceded · bench: missed (a capitulation)
//   a3  p-2 → p-1  quote found · conceded in part · bench: partly landed
//   a4  p-2 → p-3  quote found in p-3's round 2 reply · no verdict · bench: landed

import {
  emptyLedger,
  fileAttacks,
  formatLedgerTally,
  recordDefenses,
  recordRulings,
  summarizeLedger,
} from "@/lib/red-team";
import type { AttackLedger, RedTeamRole, RoundResponse, SessionSnapshot } from "@/lib/types";
import { FIXTURE_PARTICIPANTS } from "./snapshot";

const T0 = 1_790_000_000_000;
const [P1, P2, P3] = FIXTURE_PARTICIPANTS;

const answer = (
  participantId: string,
  roundNumber: number,
  content: string,
  role?: RedTeamRole,
): RoundResponse => ({
  participantId,
  roundNumber,
  content,
  confidence: Number(/CONFIDENCE: (\d+)\s*$/.exec(content)?.[1] ?? 50),
  timestamp: T0 + roundNumber * 60_000,
  durationMs: 9_000,
  usage: { inputTokens: 600, outputTokens: 220, totalTokens: 820, estimatedCostUSD: 0.003 },
  ...(role ? { role } : {}),
});

const R1 = [
  answer(
    "p-1",
    1,
    `Start with a modular monolith. Microservices add distributed-systems failure modes before the product has found its market.

LOAD-BEARING CLAIMS
1. A three-person team cannot operate more than two deployables without dropping feature work.
2. Most early-stage failures are product failures, not scaling failures.

CONFIDENCE: 85`,
  ),
  answer(
    "p-2",
    1,
    `Start with microservices. Designing for independent deployment early avoids the big rewrite.

LOAD-BEARING CLAIMS
1. Managed platforms have removed most of the operational burden.
2. A rewrite at scale costs more than running services early.

CONFIDENCE: 75`,
  ),
  answer(
    "p-3",
    1,
    `Start with a modular monolith with enforced module boundaries. Boundaries are cheaper to move inside one process than across a network.

LOAD-BEARING CLAIMS
1. Module boundaries can be enforced inside one process by tooling alone.
2. Extraction later is mechanical if the boundaries hold.

CONFIDENCE: 90`,
  ),
];

const ATTACK_R2 = answer(
  "p-1",
  2,
  `ATTACK 1
TARGET: p-2
QUOTE: "Managed platforms have removed most of the operational burden."
SEVERITY: MAJOR
WHY: Managed platforms move the burden to configuration, cost control and incident response across services. A three-person team still owns every pager.

ATTACK 2
TARGET: p-3
QUOTE: "A monolith never needs to be split."
SEVERITY: FATAL
WHY: Every monolith that succeeds is eventually split, so a plan that rules it out has no path to scale.

CONFIDENCE: 80`,
  "attacker",
);

const DEFENSES_R2 = [
  answer(
    "p-2",
    2,
    `Configuration is work, but it is not on-call work. A managed queue and database page the vendor first.

My position stands: start with services on managed platforms.

VERDICT: REBUT
CONFIDENCE: 70`,
    "defender",
  ),
  answer(
    "p-3",
    2,
    `The attack has a point: my plan needs an explicit extraction trigger. I add one: extract a module when its deploy cadence diverges from the rest for a full quarter.

VERDICT: CONCEDE
CONFIDENCE: 82`,
    "defender",
  ),
];

const ATTACK_R3 = answer(
  "p-2",
  3,
  `ATTACK 1
TARGET: p-1
QUOTE: "A three-person team cannot operate more than two deployables without dropping feature work."
SEVERITY: MINOR
WHY: Teams of three routinely run five or more serverless functions. The limit depends on how much is managed, not on the count.

ATTACK 2
TARGET: p-3
QUOTE: "extract a module when its deploy cadence diverges from the rest for a full quarter"
SEVERITY: MAJOR
WHY: A quarter of divergence is a quarter of blocked releases. The trigger fires after the damage is done.

CONFIDENCE: 65`,
  "attacker",
);

const DEFENSES_R3 = [
  answer(
    "p-1",
    3,
    `The count is a rule of thumb, not a law. I narrow the claim: the limit is on-call surface, and managed functions add less of it than containers do.

Position: monolith first, with managed functions allowed at the edges.

VERDICT: PARTIAL
CONFIDENCE: 80`,
    "defender",
  ),
  // Ends without a verdict line.
  answer(
    "p-3",
    3,
    `A quarter is long. A shorter window would work as well.\n\nCONFIDENCE: 78`,
    "defender",
  ),
];

const R4 = [
  answer(
    "p-1",
    4,
    `RULING a4: LANDED - a trigger that waits a quarter is too slow, and the reply agrees.

Final position: monolith first, managed functions at the edges.

CONFIDENCE: 84`,
  ),
  answer(
    "p-2",
    4,
    `RULING a2: MISSED - the quoted sentence is not in p-3's position.

Final position: services first where a managed platform exists; otherwise a monolith.

CONFIDENCE: 68`,
  ),
  answer(
    "p-3",
    4,
    `RULING a1: LANDED - paging the vendor first does not remove the team's pager.
RULING a3: PARTIAL - the count was wrong, the constraint is real.

Final position: modular monolith, extraction trigger shortened to one month.

CONFIDENCE: 88`,
  ),
];

function buildLedger(): AttackLedger {
  let ledger = fileAttacks(emptyLedger(), {
    round: 2,
    attacker: P1,
    defenders: [P2, P3],
    content: ATTACK_R2.content,
    priorResponses: R1,
  });
  ledger = recordDefenses(ledger, 2, DEFENSES_R2);
  ledger = fileAttacks(ledger, {
    round: 3,
    attacker: P2,
    defenders: [P1, P3],
    content: ATTACK_R3.content,
    priorResponses: [...R1, ATTACK_R2, ...DEFENSES_R2],
  });
  ledger = recordDefenses(ledger, 3, DEFENSES_R3);
  return recordRulings(ledger, R4);
}

export const RED_TEAM_LEDGER: AttackLedger = buildLedger();

const JUDGE_CONTENT = `## Stress Test Verdict
Two claims broke: a1 (managed platforms remove the operational burden) and a4 (the quarter-long extraction trigger). a3 narrowed p-1's team-size limit to on-call surface. a2 missed: it quotes a sentence p-3 never wrote, yet p-3 conceded it.

## Majority Position
Monolith first (p-1, p-3), with managed functions at the edges and a short, explicit extraction trigger.

## Minority Positions
p-2 still prefers services from day one where a managed platform exists.

## Unresolved Disputes
- Whether paging the vendor first meaningfully reduces on-call load (a1).

## Synthesis Confidence
82
JUDGE_CONFIDENCE: 82`;

export const RED_TEAM_SNAPSHOT: SessionSnapshot = {
  v: 1,
  prompt:
    "Should an early-stage startup use a microservices architecture from day one, or begin with a modular monolith and decompose later?",
  engine: "adversarial",
  options: {
    engine: "adversarial",
    rounds: 4,
    randomizeOrder: true,
    blindFirstRound: true,
    earlyStop: true,
    judgeEnabled: true,
    judgeModelId: "claude:claude-sonnet-4-20250514",
    extractClaimsEnabled: false,
  },
  participants: FIXTURE_PARTICIPANTS,
  rounds: [
    {
      number: 1,
      type: "initial-analysis",
      label: "Initial Positions",
      consensusScore: 80,
      responses: R1,
    },
    {
      number: 2,
      type: "counterarguments",
      label: `Stress Test — Attacker: ${P1.persona.name}`,
      consensusScore: 73,
      // Stored in the order the answers arrived: the attacker, then the defenders.
      responses: [ATTACK_R2, ...DEFENSES_R2],
    },
    {
      number: 3,
      type: "counterarguments",
      label: `Stress Test — Attacker: ${P2.persona.name}`,
      consensusScore: 79,
      responses: [ATTACK_R3, ...DEFENSES_R3],
    },
    {
      number: 4,
      type: "synthesis",
      label: "Post-Stress Final Synthesis",
      consensusScore: 76,
      responses: R4,
    },
  ],
  finalScore: 76,
  finalSummary: `Adversarial Red Team completed 4 rounds with 3 participants. ${formatLedgerTally(
    summarizeLedger(RED_TEAM_LEDGER, FIXTURE_PARTICIPANTS),
  )}. Final post-stress consensus score: 76%.`,
  judge: {
    modelId: "claude-sonnet-4-20250514",
    providerName: "Claude",
    content: JUDGE_CONTENT,
    stressVerdict:
      "Two claims broke: a1 (managed platforms remove the operational burden) and a4 (the quarter-long extraction trigger). a3 narrowed p-1's team-size limit to on-call surface. a2 missed: it quotes a sentence p-3 never wrote, yet p-3 conceded it.",
    majorityPosition:
      "Monolith first (p-1, p-3), with managed functions at the edges and a short, explicit extraction trigger.",
    minorityPositions: "p-2 still prefers services from day one where a managed platform exists.",
    unresolvedDisputes: "- Whether paging the vendor first meaningfully reduces on-call load (a1).",
    usage: { inputTokens: 2_400, outputTokens: 300, totalTokens: 2_700, estimatedCostUSD: 0.0117 },
  },
  disagreements: [],
  claims: null,
  attackLedger: RED_TEAM_LEDGER,
  tokenTotal: {
    inputTokens: 9_600,
    outputTokens: 2_940,
    totalTokens: 12_540,
    estimatedCostUSD: 0.0477,
  },
  createdAt: T0 + 300_000,
};

/**
 * The same run as it would have been saved before roles and the ledger
 * existed: no `role` on any answer, no `attackLedger`.
 */
export const LEGACY_RED_TEAM_SNAPSHOT: SessionSnapshot = (() => {
  const { attackLedger: _ledger, ...rest } = RED_TEAM_SNAPSHOT;
  return {
    ...rest,
    rounds: RED_TEAM_SNAPSHOT.rounds.map((round) => ({
      ...round,
      responses: round.responses.map(({ role: _role, ...answer }) => answer),
    })),
  };
})();
