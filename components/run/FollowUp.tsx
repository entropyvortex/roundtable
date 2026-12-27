"use client";

// ─────────────────────────────────────────────────────────────
// FollowUp — ask the panel a next question about a finished run
// ─────────────────────────────────────────────────────────────
// A follow-up is a new run. Its panel is told what the earlier turns
// concluded (lib/thread.ts), not shown their transcripts. The engine can
// change from turn to turn, so a debate can be followed by a Red team
// run on its conclusion.
//
// Offered for a finished run the user can act on: not while one
// streams, not for a shared (read-only) run, and not while a sweep's
// three results are on screen. It sits at the end of the run; the
// header's Follow up button jumps to it.

import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { CornerDownRight } from "lucide-react";
import { optionsForEngine } from "@/lib/engine-rules";
import { estimateRun, formatEstimate } from "@/lib/estimate";
import { MAX_PROMPT_LENGTH, MAX_TURN_QUESTION_CHARS } from "@/lib/limits";
import { followUpOffered, getFollowUpBlocker } from "@/lib/run-blocker";
import { engineLabel } from "@/lib/score-label";
import { runQuestionOf, useArenaStore } from "@/lib/store";
import {
  handOverSource,
  threadAfter,
  threadContextChars,
  turnNumber,
  type FinishedRun,
} from "@/lib/thread";
import type { EngineType } from "@/lib/types";
import { Button, Card, Segmented, Textarea, cn, type SegmentedOption } from "@/components/ui";
import { FOLLOW_UP_BOX_ID } from "./navigation";

export interface FollowUpProps {
  /** Ask `question` as the next turn, on `engine`. */
  onFollowUp: (question: string, engine: EngineType) => void;
}

const ENGINES: readonly EngineType[] = ["cvp", "blind-jury", "adversarial"];
const ENGINE_OPTIONS: SegmentedOption<EngineType>[] = ENGINES.map((value) => ({
  value,
  label: engineLabel(value, "short"),
}));

/** Starting points. Picking one fills the box; the text stays editable. */
const SUGGESTIONS: ReadonlyArray<{ label: string; text: string; engine?: EngineType }> = [
  {
    label: "Stress-test the conclusion",
    text: "Take the conclusion of the last turn as the position to test. Where is it weakest, and does it survive?",
    engine: "adversarial",
  },
  {
    label: "What would change it?",
    text: "What evidence or event would change the conclusion of the last turn, and how likely is each?",
  },
  {
    label: "Turn it into a plan",
    text: "Turn the conclusion of the last turn into a plan: the first three steps, what each depends on, and what would make you stop.",
  },
];

const NUMBER = new Intl.NumberFormat("en-US");

export default function FollowUp({ onFollowUp }: FollowUpProps) {
  const participants = useArenaStore((s) => s.participants);
  const availableModels = useArenaStore((s) => s.availableModels);
  const outputProfiles = useArenaStore((s) => s.outputProfiles);
  const modelsLoading = useArenaStore((s) => s.modelsLoading);
  const options = useArenaStore((s) => s.options);
  const runEngine = useArenaStore((s) => s.runOptions?.engine ?? s.options.engine);
  const isRunning = useArenaStore((s) => s.isRunning);
  const finalScore = useArenaStore((s) => s.finalScore);
  const sharedView = useArenaStore((s) => s.sharedView);
  const sweepActive = useArenaStore((s) => s.sweepActive);
  // The run on screen: the parts its hand-over is made from, as `getSnapshot`
  // records them (which is what `beginFollowUp` sends).
  const prompt = useArenaStore(runQuestionOf);
  const rounds = useArenaStore((s) => s.rounds);
  const judge = useArenaStore((s) => s.judge);
  const thread = useArenaStore((s) => s.thread);

  const uid = useId();
  const headingId = `follow-up-${uid}`;
  const helpId = `follow-up-help-${uid}`;
  const reasonId = `follow-up-reason-${uid}`;

  const [text, setText] = useState("");
  // null: the engine of the run on screen.
  const [picked, setPicked] = useState<EngineType | null>(null);

  const offered = followUpOffered({ finalScore, isRunning, sharedView, sweepActive });

  const handOver = useMemo(() => {
    if (!offered) return null;
    const run: FinishedRun = {
      prompt,
      engine: runEngine,
      participants,
      rounds,
      finalScore,
      judge,
      thread,
    };
    return { thread: threadAfter(run), source: handOverSource(run) };
  }, [offered, prompt, runEngine, participants, rounds, finalScore, judge, thread]);

  const engine: EngineType = picked ?? (ENGINES.includes(runEngine) ? runEngine : "cvp");
  const nextOptions = useMemo(() => optionsForEngine(options, engine), [options, engine]);
  const contextChars = handOver ? threadContextChars(handOver.thread) : 0;
  const estimate = useMemo(
    () => estimateRun(participants, nextOptions, text.length + contextChars, outputProfiles),
    [participants, nextOptions, text.length, contextChars, outputProfiles],
  );

  if (!offered || !handOver) return null;

  const blocker = getFollowUpBlocker(
    {
      participants,
      availableModels,
      modelsLoading,
      options: nextOptions,
      isRunning,
      finalScore,
      sharedView,
      sweepActive,
      runQuestion: prompt,
    },
    text,
  );
  const tooLong = text.length > MAX_PROMPT_LENGTH;
  // The next panel reads the question of this run shortened.
  const questionCut = prompt.trim().length > MAX_TURN_QUESTION_CHARS;

  const submit = () => {
    if (blocker) return;
    onFollowUp(text.trim(), engine);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit();
    }
  };

  const handedOver =
    handOver.source === "judge"
      ? "The panel is told what the earlier turns concluded (the judge's synthesis), not shown their transcripts."
      : handOver.source === "positions"
        ? "The panel is told what the earlier turns concluded, not shown their transcripts. No judge wrote a synthesis for this run, so it gets each seat's final position, shortened."
        : "The panel is told what the earlier turns asked. This run left no conclusion to hand over.";

  return (
    <Card as="section" aria-labelledby={headingId} className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id={headingId} className="text-base font-semibold text-fg">
          Ask a follow-up
        </h2>
        <span className="text-[13px] text-fg-muted tabular-nums">
          Turn {turnNumber(handOver.thread)} of this conversation
        </span>
      </div>

      <Textarea
        id={FOLLOW_UP_BOX_ID}
        aria-labelledby={headingId}
        aria-describedby={[helpId, blocker ? reasonId : null].filter(Boolean).join(" ")}
        aria-invalid={tooLong || undefined}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        rows={3}
        placeholder="Ask the panel what follows from this, or challenge what it concluded."
        className="min-h-[5rem] resize-y"
      />
      <p id={helpId} className="text-[13px] leading-snug text-fg-muted">
        {handedOver}
        {questionCut &&
          ` This run's question is long: it is cut to ${NUMBER.format(MAX_TURN_QUESTION_CHARS)} characters in the hand-over, so repeat what still matters.`}{" "}
        Ctrl or ⌘ + Enter asks it.
      </p>

      <div role="group" aria-label="Follow-up ideas" className="flex flex-wrap gap-1.5">
        {SUGGESTIONS.map((s) => (
          <button
            key={s.label}
            type="button"
            title={s.text}
            onClick={() => {
              setText(s.text);
              if (s.engine) setPicked(s.engine);
            }}
            className={cn(
              "rounded-full border border-border bg-surface px-3 py-1 text-[13px] text-fg",
              "transition-colors hover:bg-surface-2",
            )}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-3 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
        <Segmented
          options={ENGINE_OPTIONS}
          value={engine}
          onChange={setPicked}
          label="Engine for the follow-up"
          size="sm"
        />
        <div className="flex items-center justify-between gap-3 sm:justify-end">
          <p className="min-w-0 text-[13px] text-fg-muted tabular-nums">
            <span className="sr-only">Estimate: </span>
            {formatEstimate(estimate)}
          </p>
          <Button
            variant="primary"
            onClick={submit}
            disabled={!!blocker}
            aria-describedby={blocker ? reasonId : undefined}
            icon={<CornerDownRight className="h-4 w-4" />}
          >
            Ask
          </Button>
        </div>
      </div>
      {blocker && (
        <p id={reasonId} className={cn("text-[13px]", tooLong ? "text-danger" : "text-fg-muted")}>
          {tooLong
            ? `The server accepts up to ${NUMBER.format(MAX_PROMPT_LENGTH)} characters. Remove ${NUMBER.format(text.length - MAX_PROMPT_LENGTH)} to ask.`
            : blocker}
        </p>
      )}
    </Card>
  );
}
