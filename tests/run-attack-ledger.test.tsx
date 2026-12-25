import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, fireEvent } from "@testing-library/react";
import { useArenaStore } from "@/lib/store";
import { summarizeLedger } from "@/lib/red-team";
import type { Attack, AttackLedger as Ledger, SessionSnapshot } from "@/lib/types";
import AttackLedger from "@/components/run/AttackLedger";
import Brief from "@/components/run/Brief";
import ConfidenceTrajectory from "@/components/ConfidenceTrajectory";
import { ResponseCard } from "@/components/run/ResponseCard";
import Transcript from "@/components/run/Transcript";
import { computeMoves } from "@/components/run/WhoMoved";
import { FIXTURE_SNAPSHOT } from "./fixtures/snapshot";
import {
  LEGACY_RED_TEAM_SNAPSHOT,
  RED_TEAM_LEDGER,
  RED_TEAM_SNAPSHOT,
} from "./fixtures/red-team-snapshot";
import { resetStore } from "./helpers/store";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
vi.mock("react-markdown", () => ({
  default: ({ children }: { children: string }) => <div data-testid="md">{children}</div>,
}));
vi.mock("remark-gfm", () => ({ default: () => {} }));

const noop = () => {};
const region = (name: string) => screen.getByRole("region", { name });
const [P1, P2, P3] = RED_TEAM_SNAPSHOT.participants;
const RISK = P1.persona.name; // p-1
const FUTURIST = P2.persona.name; // p-2
const ENGINEER = P3.persona.name; // p-3

const attackCards = () =>
  within(screen.getByRole("list", { name: "Attacks" }))
    .getAllByRole("listitem")
    .filter((li) => li.parentElement?.getAttribute("aria-label") === "Attacks");

const attack = (over: Partial<Attack> = {}): Attack => ({
  id: "a1",
  round: 2,
  attackerId: "p-1",
  targetId: "p-2",
  quote: "Managed platforms have removed most of the operational burden.",
  quoteVerified: true,
  quoteRound: 1,
  severity: "major",
  argument: "A three-person team still owns every pager.",
  defense: null,
  rulings: [],
  outcome: "open",
  ...over,
});

const ledgerOf = (attacks: Attack[], over: Partial<Ledger> = {}): Ledger => ({
  attacks,
  unparsedRounds: [],
  dropped: 0,
  ...over,
});

/**
 * Open a saved run, then put `ledger` on screen in place of the one its
 * transcript gives (as the engine does while a run streams).
 */
const openWithLedger = (snapshot: SessionSnapshot, ledger: Ledger) => {
  useArenaStore.getState().loadSnapshot(snapshot);
  useArenaStore.getState().setAttackLedger(ledger);
};

describe("the Red team fixture", () => {
  it("has the ledger its answers add up to", () => {
    expect(
      RED_TEAM_LEDGER.attacks.map((a) => [
        a.id,
        a.attackerId,
        a.targetId,
        a.quoteVerified,
        a.quoteRound,
        a.defense,
        a.rulings.map((r) => `${r.participantId}:${r.ruling}`).join(","),
        a.outcome,
      ]),
    ).toEqual([
      ["a1", "p-1", "p-2", true, 1, "rebut", "p-3:landed", "landed"],
      ["a2", "p-1", "p-3", false, undefined, "concede", "p-2:missed", "missed"],
      ["a3", "p-2", "p-1", true, 1, "partial", "p-3:partial", "partial"],
      ["a4", "p-2", "p-3", true, 2, null, "p-1:landed", "landed"],
    ]);
    const summary = summarizeLedger(RED_TEAM_LEDGER, RED_TEAM_SNAPSHOT.participants);
    expect(summary.holdouts).toEqual(["a1"]);
    expect(summary.capitulations).toEqual(["a2"]);
  });
});

describe("AttackLedger — a finished Red team run", () => {
  beforeEach(() => {
    resetStore();
    useArenaStore.getState().loadSnapshot(RED_TEAM_SNAPSHOT);
  });

  it("leads the Brief, ahead of the score", () => {
    render(<Brief onJump={noop} />);
    const names = screen.getAllByRole("region").map((r) => r.getAttribute("aria-labelledby"));
    const stress = region("Stress test").getAttribute("aria-labelledby");
    const score = region("Consensus score").getAttribute("aria-labelledby");
    expect(names.indexOf(stress)).toBe(0);
    expect(names.indexOf(score)).toBe(1);
  });

  it("counts what became of the attacked claims", () => {
    render(<AttackLedger onJump={noop} />);
    const stress = region("Stress test");
    expect(within(stress).getByText("4 attacks")).toBeInTheDocument();
    expect(
      within(stress).getByText("4 attacks · 2 landed · 1 partly landed · 1 missed"),
    ).toHaveClass("sr-only");
    const stats = [...stress.querySelectorAll("dl[aria-hidden] > div")].map((d) => d.textContent);
    expect(stats).toEqual(["Landed2", "Partly landed1", "Missed1", "Unsettled0"]);
  });

  it("shows how each position held up, in words", () => {
    render(<AttackLedger onJump={noop} />);
    const list = screen.getByRole("list", { name: "How each position held up" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      `${RISK}1 attack: 1 partly landed`,
      `${FUTURIST}1 attack: 1 landed`,
      `${ENGINEER}2 attacks: 1 landed, 1 missed`,
    ]);
  });

  it("renders one card per attack with quote, argument, verdict, rulings and outcome", () => {
    render(<AttackLedger onJump={noop} />);
    const cards = attackCards();
    expect(cards).toHaveLength(4);

    const a1 = within(cards[0]);
    expect(a1.getByText("a1")).toBeInTheDocument();
    expect(a1.getByText("Round 2")).toBeInTheDocument();
    expect(a1.getByText("Rated major")).toBeInTheDocument();
    expect(cards[0].querySelector("blockquote")).toHaveTextContent(
      "Managed platforms have removed most of the operational burden.",
    );
    expect(a1.getByText(/A three-person team still owns every pager\./)).toBeInTheDocument();
    expect(a1.getByText(`${FUTURIST} answered`)).toBeInTheDocument();
    expect(a1.getByText("Rebutted")).toBeInTheDocument();
    expect(a1.getByText(`${ENGINEER}: Landed`)).toBeInTheDocument();
    // The outcome badge explains itself.
    expect(a1.getByText("Landed")).toHaveAttribute(
      "title",
      "The seats that took no part ruled that the claim does not survive.",
    );

    // a3: conceded in part, bench agrees.
    expect(within(cards[2]).getByText("Conceded in part")).toBeInTheDocument();
    expect(within(cards[2]).getByText(`${ENGINEER}: Partly landed`)).toBeInTheDocument();
    expect(within(cards[2]).getByText("Partly landed")).toBeInTheDocument();

    // a4: the target never stated a verdict; that is said, not guessed.
    expect(within(cards[3]).getByText("no verdict stated")).toBeInTheDocument();
    expect(within(cards[3]).getByText(`${RISK}: Landed`)).toBeInTheDocument();
  });

  it("says whether each quote is really in the target's text", () => {
    render(<AttackLedger onJump={noop} />);
    const cards = attackCards();
    expect(
      within(cards[0]).getByRole("button", {
        name: `Found in ${FUTURIST}'s round 1 statement`,
      }),
    ).toBeInTheDocument();
    expect(
      within(cards[1]).getByText(`Quote not found in ${ENGINEER}'s statements`),
    ).toBeInTheDocument();
    // a4 quotes the target's round 2 reply, not its opening.
    expect(
      within(cards[3]).getByRole("button", { name: `Found in ${ENGINEER}'s round 2 statement` }),
    ).toBeInTheDocument();
  });

  it("flags the strawman quote, the capitulation and the holdout", () => {
    render(<AttackLedger onJump={noop} />);
    const stress = region("Stress test");
    expect(
      within(stress).getByText(/1 attack quotes text that is not in the target's own statements/),
    ).toBeInTheDocument();
    expect(
      within(stress).getByText(
        "a2: the target conceded although the seats that took no part ruled the attack missed.",
      ),
    ).toBeInTheDocument();
    expect(
      within(stress).getByText(
        "a1: the target rebutted although the seats that took no part ruled the attack landed.",
      ),
    ).toBeInTheDocument();
    // Every seat was attacked, so there is no coverage note.
    expect(within(stress).queryByText(/Not attacked:/)).not.toBeInTheDocument();
  });

  it("jumps to the attack, the defense and the statement the quote comes from", () => {
    const onJump = vi.fn();
    render(<AttackLedger onJump={onJump} />);
    const a4 = within(attackCards()[3]);

    fireEvent.click(
      a4.getByRole("button", { name: `${FUTURIST}: show the attack in the transcript` }),
    );
    expect(onJump).toHaveBeenLastCalledWith({ round: 3, participantId: "p-2" });

    fireEvent.click(
      a4.getByRole("button", { name: `${ENGINEER}: show the defense in the transcript` }),
    );
    expect(onJump).toHaveBeenLastCalledWith({ round: 3, participantId: "p-3" });

    fireEvent.click(a4.getByRole("button", { name: `Found in ${ENGINEER}'s round 2 statement` }));
    expect(onJump).toHaveBeenLastCalledWith({ round: 2, participantId: "p-3" });
    expect(onJump).toHaveBeenCalledTimes(3);
  });

  it("puts the judge's stress-test verdict first in the synthesis", () => {
    render(<Brief onJump={noop} />);
    const judge = region("Judge synthesis");
    const headings = within(judge)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(headings).toEqual(["Stress test", "Majority", "Minority", "Unresolved"]);
    expect(within(judge).getByText(/Two claims broke: a1/)).toBeInTheDocument();
  });
});

describe("AttackLedger — other states", () => {
  beforeEach(() => {
    resetStore();
    useArenaStore.setState({ participants: RED_TEAM_SNAPSHOT.participants });
  });

  const start = () => {
    useArenaStore.getState().setOption("engine", "adversarial");
    useArenaStore.getState().startConsensus("adversarial");
  };

  it("is not part of the Brief for other engines", () => {
    useArenaStore.getState().loadSnapshot(FIXTURE_SNAPSHOT);
    render(<Brief onJump={noop} />);
    expect(screen.queryByRole("region", { name: "Stress test" })).not.toBeInTheDocument();
  });

  it("says when attacks will appear while round 1 runs", () => {
    start();
    render(<Brief onJump={noop} />);
    expect(
      within(region("Stress test")).getByText(
        "Attacks appear here from round 2, when the first attacker files them.",
      ),
    ).toBeInTheDocument();
  });

  it("says so when a finished run has no ledger (e.g. saved before the ledger existed)", () => {
    useArenaStore.getState().loadSnapshot(LEGACY_RED_TEAM_SNAPSHOT);
    render(<Brief onJump={noop} />);
    expect(
      within(region("Stress test")).getByText(
        "This run has no attack ledger: it ended before an attack was filed, or it was saved before RoundTable recorded attacks.",
      ),
    ).toBeInTheDocument();
    // The judge card still shows the three classic sections for such a run.
    expect(region("Judge synthesis")).toBeInTheDocument();
  });

  it("shows a filed attack as awaiting its reply, then pending the final round", () => {
    start();
    const store = useArenaStore.getState();
    store.startRound(2, "counterarguments", "Stress Test");
    store.setAttackLedger(ledgerOf([attack()]));
    const { unmount } = render(<AttackLedger onJump={noop} />);
    let card = within(attackCards()[0]);
    expect(card.getByText("Awaiting reply")).toBeInTheDocument();
    expect(card.getByText("writing its reply…")).toBeInTheDocument();
    expect(card.getByText("in the final round")).toBeInTheDocument();
    unmount();

    // The reply landed without a verdict and the run moved on to round 3.
    store.startRound(3, "counterarguments", "Stress Test");
    render(<AttackLedger onJump={noop} />);
    card = within(attackCards()[0]);
    expect(card.getByText("Pending")).toBeInTheDocument();
    expect(card.getByText("no verdict stated")).toBeInTheDocument();
    // No coverage note while the run is still going.
    expect(screen.queryByText(/Not attacked:/)).not.toBeInTheDocument();
  });

  it("shows the target's own verdict as the outcome until the bench rules", () => {
    start();
    useArenaStore.getState().startRound(2, "counterarguments", "Stress Test");
    useArenaStore
      .getState()
      .setAttackLedger(ledgerOf([attack({ defense: "concede", outcome: "conceded" })]));
    render(<AttackLedger onJump={noop} />);
    const card = within(attackCards()[0]);
    expect(card.getAllByText("Conceded")).toHaveLength(2); // the verdict and the outcome
    expect(card.getByText("in the final round")).toBeInTheDocument();
  });

  it("explains a round whose attacker failed and one whose attacker ignored the format", () => {
    openWithLedger(
      {
        ...RED_TEAM_SNAPSHOT,
        rounds: RED_TEAM_SNAPSHOT.rounds.map((r) =>
          r.number === 2
            ? {
                ...r,
                responses: [
                  { ...r.responses[0], error: "HTTP 503", content: "[Error]", confidence: 0 },
                ],
              }
            : r,
        ),
      },
      ledgerOf([], {
        unparsedRounds: [
          { round: 2, attackerId: "p-1" },
          { round: 3, attackerId: "p-2" },
        ],
        dropped: 2,
      }),
    );
    render(<AttackLedger onJump={noop} />);
    const stress = region("Stress test");
    expect(
      within(stress).getByText(
        `Round 2: ${RISK} could not attack because its call failed, so nobody defended.`,
      ),
    ).toBeInTheDocument();
    expect(
      within(stress).getByText(
        `Round 3: ${FUTURIST} filed no attack in the required format. Its answer is in the transcript.`,
      ),
    ).toBeInTheDocument();
    expect(within(stress).getByText(/2 attack blocks were left out/)).toBeInTheDocument();
    expect(
      within(stress).getByText(
        "No attack made it into the ledger. The transcript has what the attackers wrote.",
      ),
    ).toBeInTheDocument();
    expect(within(stress).getByText("0 attacks")).toBeInTheDocument();
    expect(
      screen.queryByRole("list", { name: "How each position held up" }),
    ).not.toBeInTheDocument();
  });

  it("names the seats nobody attacked and words single counts correctly", () => {
    openWithLedger(
      RED_TEAM_SNAPSHOT,
      ledgerOf([attack({ quote: "", quoteVerified: false, severity: null, argument: "" })], {
        dropped: 1,
      }),
    );
    render(<AttackLedger onJump={noop} />);
    const stress = region("Stress test");
    expect(within(stress).getByText("1 attack")).toBeInTheDocument();
    expect(
      within(stress).getByText(new RegExp(`Not attacked: ${RISK}, ${ENGINEER}\\.`)),
    ).toBeInTheDocument();
    expect(within(stress).getByText(/1 attack block was left out/)).toBeInTheDocument();
    const seats = screen.getByRole("list", { name: "How each position held up" });
    expect(within(seats).getAllByText("not attacked")).toHaveLength(2);
    expect(within(seats).getByText("1 attack: 1 unsettled")).toBeInTheDocument();

    const card = within(attackCards()[0]);
    expect(card.getByText("The attacker quoted no claim")).toBeInTheDocument();
    expect(card.queryByText(/^Rated/)).not.toBeInTheDocument();
    expect(card.getByText("No outcome stated")).toBeInTheDocument();
    expect(card.getByText("no ruling stated")).toBeInTheDocument();
  });

  it("explains that a two-seat panel has nobody to rule", () => {
    openWithLedger(
      { ...RED_TEAM_SNAPSHOT, participants: [P1, P2] },
      ledgerOf([attack({ defense: "rebut", outcome: "disputed" })]),
    );
    render(<AttackLedger onJump={noop} />);
    expect(screen.getByText(/With two seats nobody is uninvolved/)).toBeInTheDocument();
    const card = within(attackCards()[0]);
    expect(card.getByText("nobody (two-seat panel)")).toBeInTheDocument();
    expect(card.getByText("Disputed")).toHaveAttribute(
      "title",
      "Nobody else ruled; the target rebutted the attack, so it is one word against another.",
    );
  });

  it("falls back to ids for seats that are no longer on the panel", () => {
    openWithLedger(
      RED_TEAM_SNAPSHOT,
      ledgerOf([
        attack({
          attackerId: "ghost",
          targetId: "gone",
          quoteVerified: false,
          rulings: [{ participantId: "p-9", ruling: "missed" }],
          outcome: "missed",
        }),
      ]),
    );
    render(<AttackLedger onJump={noop} />);
    const card = within(attackCards()[0]);
    expect(card.getByRole("button", { name: /^ghost/ })).toBeInTheDocument();
    expect(card.getByRole("button", { name: /^gone/ })).toBeInTheDocument();
    expect(card.getByText("Quote not found in gone's statements")).toBeInTheDocument();
    expect(card.getByText("p-9: Missed")).toBeInTheDocument();
  });

  it("keeps a failed run's failure first and its ledger after it", () => {
    start();
    const store = useArenaStore.getState();
    store.startRound(1, "initial-analysis", "Initial Positions");
    store.completeParticipantRound("p-1", 1, 80, "x");
    store.endRound(1, 80);
    store.setAttackLedger(ledgerOf([attack()]));
    store.failConsensus("Cost cap of $0.50 reached");
    render(<Brief onJump={noop} />);
    const order = screen.getAllByRole("region").map((r) => r.getAttribute("aria-labelledby"));
    expect(order.indexOf(region("Consensus score").getAttribute("aria-labelledby"))).toBe(0);
    expect(order.indexOf(region("Stress test").getAttribute("aria-labelledby"))).toBe(1);
    expect(screen.getByRole("alert")).toHaveTextContent("The run failed");
  });

  it("leaves the ledger out of a run that failed before any attack", () => {
    start();
    useArenaStore.getState().failConsensus("No providers");
    render(<Brief onJump={noop} />);
    expect(screen.queryByRole("region", { name: "Stress test" })).not.toBeInTheDocument();
  });
});

describe("Red team roles in the transcript and the charts", () => {
  beforeEach(() => {
    resetStore();
    useArenaStore.getState().loadSnapshot(RED_TEAM_SNAPSHOT);
  });

  const round = (n: number) => RED_TEAM_SNAPSHOT.rounds[n - 1];

  it("labels the attacker's card and shows its number as attack confidence", () => {
    const { container } = render(
      <ResponseCard participant={P1} response={round(2).responses[0]} />,
    );
    expect(screen.getByText("Attacker")).toBeInTheDocument();
    expect(screen.getByText("Attack confidence")).toHaveClass("sr-only");
    expect(container).toHaveTextContent("80%");
    // The body is the attack, one field per line, without the trailing confidence line.
    expect(screen.getByTestId("md").textContent).toContain("ATTACK 1  \nTARGET: p-2  \nQUOTE:");
    expect(screen.getByTestId("md").textContent).not.toContain("CONFIDENCE: 80");
  });

  it("puts the verdict on a defender's card and strips the marker lines from the body", () => {
    render(<ResponseCard participant={P2} response={round(2).responses[1]} />);
    expect(screen.getByText("Rebutted")).toBeInTheDocument();
    expect(screen.getByText("Confidence")).toHaveClass("sr-only");
    const body = screen.getByTestId("md").textContent ?? "";
    expect(body).toContain("My position stands");
    expect(body).not.toContain("VERDICT");
    expect(body).not.toContain("CONFIDENCE");
  });

  it("keeps a final answer's rulings one per line", () => {
    render(<ResponseCard participant={P3} response={round(4).responses[2]} />);
    expect(screen.getByTestId("md").textContent).toContain(
      "pager.  \nRULING a3: PARTIAL - the count was wrong, the constraint is real.\n\nFinal position",
    );
  });

  it("says when a defender stated no verdict, and leaves ordinary cards alone", () => {
    const { unmount } = render(<ResponseCard participant={P3} response={round(3).responses[2]} />);
    expect(screen.getByText("No verdict stated")).toBeInTheDocument();
    unmount();
    render(<ResponseCard participant={P1} response={round(1).responses[0]} />);
    expect(screen.queryByText("Attacker")).not.toBeInTheDocument();
    expect(screen.queryByText("No verdict stated")).not.toBeInTheDocument();
  });

  it("reads an attack round attack first, then the replies in panel order", () => {
    render(<Transcript />);
    fireEvent.click(screen.getByRole("radio", { name: /^R3/ }));
    const names = [...document.querySelectorAll("article h4")].map((h) => h.textContent);
    // p-2 attacked in round 3, so it leads although it is the second seat.
    expect(names).toEqual([FUTURIST, RISK, ENGINEER]);
    fireEvent.click(screen.getByRole("radio", { name: /^R4/ }));
    expect([...document.querySelectorAll("article h4")].map((h) => h.textContent)).toEqual([
      RISK,
      FUTURIST,
      ENGINEER,
    ]);
  });

  it("orders a saved run without roles by the rotation rule", () => {
    // Runs saved before roles existed: round 3 of a 3-seat panel is seat 2's attack.
    useArenaStore.getState().loadSnapshot({
      ...RED_TEAM_SNAPSHOT,
      attackLedger: undefined,
      rounds: RED_TEAM_SNAPSHOT.rounds.map((r) => ({
        ...r,
        responses: r.responses.map(({ role: _role, ...rest }) => rest),
      })),
    });
    render(<Transcript />);
    fireEvent.click(screen.getByRole("radio", { name: /^R3/ }));
    expect([...document.querySelectorAll("article h4")].map((h) => h.textContent)).toEqual([
      FUTURIST,
      RISK,
      ENGINEER,
    ]);
  });

  it("keeps attack confidence out of Who moved and the trajectory", () => {
    const moves = computeMoves(RED_TEAM_SNAPSHOT.participants, RED_TEAM_SNAPSHOT.rounds);
    const byId = Object.fromEntries(moves.map((m) => [m.participant.id, m]));
    // p-1: 85 (R1) → 84 (R4); its round 2 attack confidence of 80 is not a position.
    expect([byId["p-1"].first, byId["p-1"].last, byId["p-1"].delta]).toEqual([85, 84, -1]);
    // p-2: 75 → 68; its round 3 attack confidence of 65 is skipped.
    expect([byId["p-2"].first, byId["p-2"].last]).toEqual([75, 68]);

    const { container } = render(<ConfidenceTrajectory />);
    const summary = container.querySelector("desc")?.textContent ?? "";
    expect(summary).toContain(`${RISK}: R1 85, R3 80, R4 84`);
    expect(summary).toContain(`${FUTURIST}: R1 75, R2 70, R4 68`);
    expect(summary).toContain(`${ENGINEER}: R1 90, R2 82, R3 78, R4 88`);
  });
});
