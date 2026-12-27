"use client";

// ─────────────────────────────────────────────────────────────
// ThreadTrail — the earlier turns a follow-up run was told about
// ─────────────────────────────────────────────────────────────
// Shows the hand-over exactly as the panel was given it: for each
// earlier turn its question and what it concluded. The turns themselves
// are runs of their own, in History.

import { useId } from "react";
import { useArenaStore } from "@/lib/store";
import { turnNumber } from "@/lib/thread";
import { Card } from "@/components/ui";

/** The first line of a question, for a one-line summary. */
function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? text
  );
}

export default function ThreadTrail() {
  const thread = useArenaStore((s) => s.thread);
  const sharedView = useArenaStore((s) => s.sharedView);
  const headingId = `thread-${useId()}`;

  if (thread.length === 0) return null;

  const before = thread[0].turn - 1;

  return (
    <Card as="section" aria-labelledby={headingId} className="space-y-3">
      <div>
        <h2 id={headingId} className="text-base font-semibold text-fg">
          Earlier in this conversation
        </h2>
        <p className="mt-0.5 text-[13px] leading-snug text-fg-muted">
          This run is turn {turnNumber(thread)}. Its panel was given{" "}
          {thread.length === 1 ? "the turn" : `the ${thread.length} turns`} below as background: the
          question and what was concluded, not the transcript.
          {before > 0 &&
            ` ${before === 1 ? "Turn 1 was" : `Turns 1 to ${before} were`} left out to keep the hand-over short.`}
          {sharedView && " This record came with the link and is not checked."}
        </p>
      </div>
      <ol className="space-y-2">
        {thread.map((t) => (
          <li key={t.turn}>
            <details className="rounded-control border border-border">
              <summary className="cursor-pointer px-3 py-2 text-sm text-fg">
                <span className="mr-2 text-[13px] text-fg-muted tabular-nums">Turn {t.turn}</span>
                <span className="font-medium">{firstLine(t.question)}</span>
              </summary>
              <div className="space-y-2 border-t border-border px-3 py-2">
                <p className="whitespace-pre-wrap break-words text-sm text-fg">{t.question}</p>
                {t.digest ? (
                  <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-fg-muted">
                    {t.digest}
                  </p>
                ) : (
                  <p className="text-[13px] text-fg-muted">
                    Only the question was handed over: the conclusion no longer fit.
                  </p>
                )}
              </div>
            </details>
          </li>
        ))}
      </ol>
    </Card>
  );
}
