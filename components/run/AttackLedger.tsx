"use client";

// ─────────────────────────────────────────────────────────────
// AttackLedger — what a Red team run attacked and what survived
// ─────────────────────────────────────────────────────────────
// The lead of the Brief for a Red team run. One card per attack: who
// attacked whom, the claim that was quoted (and whether that quote is
// really in the target's text), the target's own verdict, the rulings
// of the seats that took no part, and the outcome those add up to.
// Every name and quote jumps to the answer it comes from.
//
// The numbers here are counted from what the seats wrote; nothing is
// filled in. A verdict or ruling nobody wrote shows as "not stated".
// "Landed", "partly landed" and "missed" count rulings by seats that
// took no part in the exchange and nothing else: what a target said
// about an attack on itself is shown as its own verdict, apart.

import { AlertTriangle, ArrowRight, CheckCircle2 } from "lucide-react";
import { useId, useMemo, type ReactNode } from "react";
import {
  DEFENSE_LABELS,
  MIN_QUOTE_MATCH_CHARS,
  OUTCOME_LABELS,
  RULING_LABELS,
  formatLedgerTally,
  formatOwnVerdicts,
  isBenchOutcome,
  quoteCheck,
  summarizeLedger,
  type SeatStress,
} from "@/lib/red-team";
import { useArenaStore } from "@/lib/store";
import type { Attack, AttackOutcome, BenchRuling, DefenseVerdict, Participant } from "@/lib/types";
import { Badge, PersonaDot, type BadgeTone } from "@/components/ui";
import { BriefSection, MutedNote } from "./BriefSection";
import type { JumpTarget } from "./navigation";

export interface AttackLedgerProps {
  /** Open a response in the transcript. */
  onJump: (target: JumpTarget) => void;
}

const TITLE = "Stress test";

const OUTCOME_TONE: Record<AttackOutcome, BadgeTone> = {
  landed: "danger",
  partial: "warning",
  missed: "success",
  split: "neutral",
  conceded: "danger",
  narrowed: "warning",
  disputed: "neutral",
  open: "neutral",
};

const DEFENSE_TONE: Record<DefenseVerdict, BadgeTone> = {
  concede: "danger",
  partial: "warning",
  rebut: "success",
};

const RULING_TONE: Record<BenchRuling, BadgeTone> = {
  landed: "danger",
  partial: "warning",
  missed: "success",
};

type Stat = { outcome: AttackOutcome; label: string };

/** What the seats that took no part ruled. Shown once any of them has. */
const BENCH_STATS: Stat[] = [
  { outcome: "landed", label: "Landed" },
  { outcome: "partial", label: "Partly landed" },
  { outcome: "missed", label: "Missed" },
  { outcome: "split", label: "Bench split" },
];

/** What the targets said themselves. Shown while nobody else has ruled. */
const OWN_STATS: Stat[] = [
  { outcome: "conceded", label: "Conceded" },
  { outcome: "narrowed", label: "Conceded in part" },
  { outcome: "disputed", label: "Rebutted" },
  { outcome: "open", label: "No verdict" },
];

/** How an attack nobody ruled on ended, in the words of a note. */
const OWN_VERDICT_NOTE: Partial<Record<AttackOutcome, string>> = {
  conceded: "the target conceded",
  narrowed: "the target conceded in part",
  disputed: "the target rebutted",
  open: "no verdict stated",
};

const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

/**
 * "2 attacks: 1 partly landed, 1 missed" — only what happened, no row of
 * zeros. Attacks nobody ruled on are listed apart, by the seat's own
 * verdict: "2 attacks: 1 landed; not ruled on: 1 conceded".
 */
export function seatLine(s: SeatStress): string {
  if (s.attacked === 0) return "not attacked";
  const ruled = (
    [
      [s.outcomes.landed, "landed"],
      [s.outcomes.partial, "partly landed"],
      [s.outcomes.missed, "missed"],
      [s.outcomes.split, "bench split"],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`)
    .join(", ");
  const own = formatOwnVerdicts(s.outcomes);
  const head = `${s.attacked} ${plural(s.attacked, "attack")}`;
  if (!own) return `${head}: ${ruled}`;
  return ruled ? `${head}: ${ruled}; not ruled on: ${own}` : `${head}, none ruled on: ${own}`;
}

export default function AttackLedger({ onJump }: AttackLedgerProps) {
  const ledger = useArenaStore((s) => s.attackLedger);
  const participants = useArenaStore((s) => s.participants);
  const rounds = useArenaStore((s) => s.rounds);
  const isRunning = useArenaStore((s) => s.isRunning);
  const currentRound = useArenaStore((s) => s.currentRound);

  const summary = useMemo(
    () => (ledger ? summarizeLedger(ledger, participants) : null),
    [ledger, participants],
  );
  const seatsHeadingId = `stress-seats-${useId()}`;

  if (!ledger || !summary) {
    return (
      <BriefSection title={TITLE}>
        <MutedNote>
          {isRunning
            ? "Attacks appear here from round 2, when the first attacker files them."
            : "This run has no attack ledger: it ended before an attack was filed, or it was saved before RoundTable recorded attacks."}
        </MutedNote>
      </BriefSection>
    );
  }

  const seat = (id: string): Participant | undefined => participants.find((p) => p.id === id);
  const name = (id: string) => seat(id)?.persona.name ?? id;
  // Rulings are written in the final round; until it lands the bench is pending.
  const benchPending = isRunning;
  const noBench = participants.length < 3;

  const notes: ReactNode[] = [];
  // The counts at the top are rulings. An attack nobody ruled on is not in
  // them, so name it here with what its target said.
  const ruledAny = summary.ruled > 0;
  const unruled = ledger.attacks.filter((a) => !isBenchOutcome(a.outcome));
  if (!isRunning && ruledAny && unruled.length > 0) {
    notes.push(
      <>
        {unruled.length} {plural(unruled.length, "attack was", "attacks were")} not ruled on by a
        seat that took no part, so {plural(unruled.length, "it is", "they are")} not counted above:{" "}
        {unruled.map((a) => `${a.id} (${OWN_VERDICT_NOTE[a.outcome]})`).join(", ")}.
      </>,
    );
  }
  for (const { round, attackerId } of ledger.unparsedRounds) {
    const failed = rounds
      .find((r) => r.number === round)
      ?.responses.some((r) => r.participantId === attackerId && r.error);
    notes.push(
      <>
        Round {round}: {name(attackerId)}{" "}
        {failed
          ? "could not attack because its call failed, so nobody defended."
          : "filed no attack in the required format. Its answer is in the transcript."}
      </>,
    );
  }
  const notFound = summary.quotes.notFound;
  if (notFound > 0) {
    notes.push(
      <>
        {notFound} {plural(notFound, "attack quotes", "attacks quote")} text that is not in the
        target&apos;s own statements. Read {plural(notFound, "it", "them")} as a possible strawman.
      </>,
    );
  }
  // No quote, or one too short to check: nothing was verified, and nothing
  // was found missing either. Say that, and not "strawman".
  const unchecked = ledger.attacks.filter((a) => {
    const check = quoteCheck(a);
    return check === "none" || check === "tooShort";
  });
  if (unchecked.length > 0) {
    notes.push(
      <>
        {unchecked.length} {plural(unchecked.length, "attack")} (
        {unchecked.map((a) => a.id).join(", ")}) could not be checked against the target&apos;s own
        statements: no quote, or one too short to check.
      </>,
    );
  }
  for (const id of summary.capitulations) {
    notes.push(
      <>{id}: the target conceded although the seats that took no part ruled the attack missed.</>,
    );
  }
  for (const id of summary.holdouts) {
    notes.push(
      <>{id}: the target rebutted although the seats that took no part ruled the attack landed.</>,
    );
  }
  if (ledger.dropped > 0) {
    notes.push(
      <>
        {ledger.dropped} attack {plural(ledger.dropped, "block was", "blocks were")} left out: no
        identifiable target, a target with nothing on record, or a second attack on the same seat in
        one round.
      </>,
    );
  }
  if (!isRunning && summary.total > 0 && summary.untested.length > 0) {
    notes.push(
      <>
        Not attacked: {summary.untested.map(name).join(", ")}. A seat is not attacked in a round it
        attacks in, nor while it has nothing on record; add rounds so every position is tested.
      </>,
    );
  }
  const stats = ruledAny ? BENCH_STATS : OWN_STATS;
  const statsCaption = ruledAny
    ? "Counted from the rulings of seats that took no part in the exchange."
    : noBench
      ? `The targets' own verdicts${isRunning ? " so far" : ""}. With two seats nobody is uninvolved, so no attack is ruled on.`
      : isRunning
        ? "The targets' own verdicts so far. The seats that took no part rule in the final round."
        : "The targets' own verdicts. No seat that took no part ruled on these attacks.";

  return (
    <BriefSection
      title={TITLE}
      meta="One quoted claim per attack. Targets answer; uninvolved seats rule."
      aside={
        <Badge>
          {summary.total} {plural(summary.total, "attack")}
        </Badge>
      }
    >
      <p className="sr-only">{formatLedgerTally(summary)}</p>
      {summary.total > 0 && (
        <div className="space-y-1.5">
          <dl aria-hidden className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {stats.map(({ outcome, label }) => (
              <div key={outcome} className="rounded-control border border-border px-3 py-2">
                <dt className="text-[13px] text-fg-muted">{label}</dt>
                <dd className="text-2xl font-semibold leading-tight tabular-nums text-fg">
                  {summary.outcomes[outcome]}
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-[13px] text-fg-muted">{statsCaption}</p>
        </div>
      )}

      {summary.total > 0 && (
        <div>
          <h3 className="text-[13px] font-medium text-fg-muted" id={seatsHeadingId}>
            How each position held up
          </h3>
          <ul aria-labelledby={seatsHeadingId} className="text-[13px]">
            {summary.seats.map((s) => (
              <li
                key={s.participantId}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-border py-1.5 last:border-0"
              >
                <span className="inline-flex items-center gap-1.5 text-fg">
                  <PersonaDot color={seat(s.participantId)?.persona.color ?? "currentColor"} />
                  {name(s.participantId)}
                </span>
                <span className="tabular-nums text-fg-muted">{seatLine(s)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {notes.length > 0 && (
        <ul className="space-y-1.5 rounded-control border border-warning/30 bg-warning/5 p-3">
          {notes.map((note, i) => (
            <li key={i} className="flex items-start gap-2 text-[13px] leading-snug text-fg">
              <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
              <span>{note}</span>
            </li>
          ))}
        </ul>
      )}

      {summary.total === 0 ? (
        <MutedNote>
          {isRunning
            ? "No attack on record yet."
            : "No attack made it into the ledger. The transcript has what the attackers wrote."}
        </MutedNote>
      ) : (
        <ol className="space-y-3" aria-label="Attacks">
          {ledger.attacks.map((attack) => (
            <AttackCard
              key={attack.id}
              attack={attack}
              attacker={seat(attack.attackerId)}
              target={seat(attack.targetId)}
              nameOf={name}
              seatOf={seat}
              awaitingReply={isRunning && attack.defense === null && currentRound === attack.round}
              benchPending={benchPending}
              noBench={noBench}
              onJump={onJump}
            />
          ))}
        </ol>
      )}
    </BriefSection>
  );
}

function SeatButton({
  participant,
  fallback,
  label,
  onClick,
}: {
  participant: Participant | undefined;
  fallback: string;
  /** Screen-reader text after the name, e.g. "show the attack in the transcript". */
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${label[0].toUpperCase()}${label.slice(1)}`}
      className="inline-flex items-center gap-1.5 rounded-sm font-medium text-fg hover:underline"
    >
      <PersonaDot color={participant?.persona.color ?? "currentColor"} />
      {participant?.persona.name ?? fallback}
      <span className="sr-only">: {label}</span>
    </button>
  );
}

function AttackCard({
  attack,
  attacker,
  target,
  nameOf,
  seatOf,
  awaitingReply,
  benchPending,
  noBench,
  onJump,
}: {
  attack: Attack;
  attacker: Participant | undefined;
  target: Participant | undefined;
  nameOf: (id: string) => string;
  seatOf: (id: string) => Participant | undefined;
  awaitingReply: boolean;
  benchPending: boolean;
  noBench: boolean;
  onJump: (target: JumpTarget) => void;
}) {
  const outcome = OUTCOME_LABELS[attack.outcome];
  const settled = attack.outcome !== "open";
  const targetName = nameOf(attack.targetId);
  const check = quoteCheck(attack);
  // Mid-run the badge shows the target's own verdict; the rulings are still to come.
  const outcomeTitle =
    benchPending && !noBench && !isBenchOutcome(attack.outcome)
      ? "The target's own verdict so far. The seats that took no part rule in the final round."
      : outcome.description;

  return (
    <li className="space-y-2.5 rounded-control border border-border p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
        <span className="font-mono text-xs text-fg-muted">{attack.id}</span>
        <span className="text-fg-muted">Round {attack.round}</span>
        <SeatButton
          participant={attacker}
          fallback={attack.attackerId}
          label="show the attack in the transcript"
          onClick={() => onJump({ round: attack.round, participantId: attack.attackerId })}
        />
        <ArrowRight aria-hidden className="h-3.5 w-3.5 text-fg-muted" />
        <span className="sr-only">attacked</span>
        <SeatButton
          participant={target}
          fallback={attack.targetId}
          label="show the defense in the transcript"
          onClick={() => onJump({ round: attack.round, participantId: attack.targetId })}
        />
        {attack.severity && (
          <Badge title="The attacker's own rating of this attack">Rated {attack.severity}</Badge>
        )}
        <span className="ml-auto">
          {settled || !benchPending ? (
            <Badge tone={OUTCOME_TONE[attack.outcome]} title={outcomeTitle}>
              {outcome.label}
            </Badge>
          ) : (
            <Badge>{awaitingReply ? "Awaiting reply" : "Pending"}</Badge>
          )}
        </span>
      </div>

      {check === "none" ? (
        <p className="inline-flex items-center gap-1 text-[13px] text-warning">
          <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
          The attacker quoted no claim
        </p>
      ) : (
        <div className="space-y-1">
          <blockquote className="border-l-2 border-border-strong pl-3 text-sm italic leading-relaxed text-fg">
            {attack.quote}
          </blockquote>
          {check === "found" && attack.quoteRound !== undefined ? (
            <button
              type="button"
              onClick={() =>
                onJump({ round: attack.quoteRound as number, participantId: attack.targetId })
              }
              className="inline-flex items-center gap-1 text-left text-[13px] text-fg-muted hover:text-fg hover:underline"
            >
              <CheckCircle2 aria-hidden className="h-3.5 w-3.5 shrink-0 text-success" />
              Found in {targetName}&apos;s round {attack.quoteRound} statement
            </button>
          ) : check === "found" ? (
            <p className="inline-flex items-center gap-1 text-[13px] text-fg-muted">
              <CheckCircle2 aria-hidden className="h-3.5 w-3.5 shrink-0 text-success" />
              Found in {targetName}&apos;s statements
            </p>
          ) : check === "tooShort" ? (
            <p
              className="inline-flex items-center gap-1 text-[13px] text-warning"
              title={`Under ${MIN_QUOTE_MATCH_CHARS} characters once reduced to its words. A quote that short is in almost any text, so it is not checked.`}
            >
              <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
              Quote too short to check against {targetName}&apos;s statements
            </p>
          ) : (
            <p className="inline-flex items-center gap-1 text-[13px] text-warning">
              <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
              Quote not found in {targetName}&apos;s statements
            </p>
          )}
        </div>
      )}

      {attack.argument && (
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">
          {attack.argument}
        </p>
      )}

      <dl className="space-y-1.5 border-t border-border pt-2.5 text-[13px]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <dt className="text-fg-muted">{targetName} answered</dt>
          <dd>
            {attack.defense ? (
              <Badge tone={DEFENSE_TONE[attack.defense]}>{DEFENSE_LABELS[attack.defense]}</Badge>
            ) : (
              <span className="text-fg-muted">
                {awaitingReply ? "writing its reply…" : "no verdict stated"}
              </span>
            )}
          </dd>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <dt className="text-fg-muted">Seats that took no part ruled</dt>
          <dd className="flex flex-wrap items-center gap-1.5">
            {attack.rulings.length > 0 ? (
              attack.rulings.map((r) => (
                <Badge key={r.participantId} tone={RULING_TONE[r.ruling]}>
                  <PersonaDot
                    color={seatOf(r.participantId)?.persona.color ?? "currentColor"}
                    className="h-1.5 w-1.5"
                  />
                  {nameOf(r.participantId)}: {RULING_LABELS[r.ruling]}
                </Badge>
              ))
            ) : (
              <span className="text-fg-muted">
                {noBench
                  ? "nobody (two-seat panel)"
                  : benchPending
                    ? "in the final round"
                    : "no ruling stated"}
              </span>
            )}
          </dd>
        </div>
      </dl>
    </li>
  );
}
