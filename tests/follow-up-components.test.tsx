// Follow-up turns on screen: the box that asks the next question, the
// trail of earlier turns a run was given, and the marks that tell a
// follow-up run from a first one.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import FollowUp from "@/components/run/FollowUp";
import RunHeader from "@/components/run/RunHeader";
import RunView from "@/components/run/RunView";
import ThreadTrail from "@/components/run/ThreadTrail";
import RunRow from "@/components/history/RunRow";
import QuestionEditor from "@/components/setup/QuestionEditor";
import { estimateRun, formatEstimate } from "@/lib/estimate";
import { optionsForEngine } from "@/lib/engine-rules";
import { MAX_PROMPT_LENGTH } from "@/lib/limits";
import { useArenaStore } from "@/lib/store";
import { threadAfter, threadContextChars } from "@/lib/thread";
import type { SessionSnapshot, ThreadTurn } from "@/lib/types";
import { FIXTURE_SNAPSHOT, FIXTURE_SNAPSHOT_JURY } from "./fixtures/snapshot";
import { RED_TEAM_SNAPSHOT } from "./fixtures/red-team-snapshot";
import { entryOf } from "./helpers/history";
import { resetStore } from "./helpers/store";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
vi.mock("react-markdown", () => ({
  default: ({ children }: { children: string }) => <div data-testid="md">{children}</div>,
}));
vi.mock("remark-gfm", () => ({ default: () => {} }));

const store = () => useArenaStore.getState();

const THREAD: ThreadTurn[] = [
  {
    turn: 1,
    question: "Rewrite or patch?\nWe have six weeks.",
    digest: "Debate run.\n\nPatch first.",
  },
  { turn: 2, question: "What would change that?", digest: "" },
];

/** A finished run on screen, with the server offering every model it uses. */
function open(snapshot: SessionSnapshot, opts: { sharedView?: boolean } = {}) {
  store().loadSnapshot(snapshot, { sharedView: opts.sharedView ?? false });
  useArenaStore.setState({
    modelsLoading: false,
    availableModels: [
      ...snapshot.participants.map((p) => p.modelInfo),
      ...(snapshot.options.judgeModelId
        ? [{ ...snapshot.participants[0].modelInfo, id: snapshot.options.judgeModelId }]
        : []),
    ],
  });
}

const box = () => screen.getByRole("textbox", { name: "Ask a follow-up" });
const ask = () => screen.getByRole("button", { name: "Ask" });
const engineOption = (name: string) =>
  within(screen.getByRole("radiogroup", { name: "Engine for the follow-up" })).getByRole("radio", {
    name,
  });

describe("FollowUp", () => {
  beforeEach(resetStore);

  it("is offered for a finished run, as the next turn of its conversation", () => {
    open(FIXTURE_SNAPSHOT);
    render(<FollowUp onFollowUp={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Ask a follow-up" })).toBeInTheDocument();
    expect(screen.getByText("Turn 2 of this conversation")).toBeInTheDocument();
    expect(screen.getByText(/the judge's synthesis/)).toBeInTheDocument();
  });

  it("is not offered without a finished run, while one streams, for a shared run or over a sweep", () => {
    const { rerender } = render(<FollowUp onFollowUp={vi.fn()} />);
    const absent = () =>
      expect(screen.queryByRole("heading", { name: "Ask a follow-up" })).not.toBeInTheDocument();
    absent();

    open(FIXTURE_SNAPSHOT);
    rerender(<FollowUp onFollowUp={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Ask a follow-up" })).toBeInTheDocument();

    useArenaStore.setState({ isRunning: true });
    rerender(<FollowUp onFollowUp={vi.fn()} />);
    absent();
    useArenaStore.setState({ isRunning: false, finalScore: null });
    rerender(<FollowUp onFollowUp={vi.fn()} />);
    absent();
    useArenaStore.setState({ finalScore: 80, sweepActive: true });
    rerender(<FollowUp onFollowUp={vi.fn()} />);
    absent();

    open(FIXTURE_SNAPSHOT, { sharedView: true });
    useArenaStore.setState({ sweepActive: false });
    rerender(<FollowUp onFollowUp={vi.fn()} />);
    absent();
  });

  it("asks the trimmed question on the engine of the run by default", () => {
    open(FIXTURE_SNAPSHOT_JURY);
    const onFollowUp = vi.fn();
    render(<FollowUp onFollowUp={onFollowUp} />);

    expect(ask()).toBeDisabled();
    expect(screen.getByText("Write a follow-up question")).toBeInTheDocument();
    expect(engineOption("Blind jury")).toBeChecked();

    fireEvent.change(box(), { target: { value: "  And if the team doubles?  " } });
    expect(ask()).toBeEnabled();
    expect(screen.queryByText("Write a follow-up question")).not.toBeInTheDocument();
    fireEvent.click(ask());
    expect(onFollowUp).toHaveBeenCalledExactlyOnceWith("And if the team doubles?", "blind-jury");
  });

  it("lets the next turn run on another engine", () => {
    open(FIXTURE_SNAPSHOT);
    const onFollowUp = vi.fn();
    render(<FollowUp onFollowUp={onFollowUp} />);
    expect(engineOption("Debate")).toBeChecked();
    fireEvent.click(engineOption("Red team"));
    fireEvent.change(box(), { target: { value: "Where does it break?" } });
    fireEvent.click(ask());
    expect(onFollowUp).toHaveBeenCalledExactlyOnceWith("Where does it break?", "adversarial");
    // Setup's own engine is not changed by the choice.
    expect(store().options.engine).toBe("cvp");
  });

  it("submits on Ctrl or ⌘ + Enter, and not on Enter alone or while blocked", () => {
    open(FIXTURE_SNAPSHOT);
    const onFollowUp = vi.fn();
    render(<FollowUp onFollowUp={onFollowUp} />);
    fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
    expect(onFollowUp).not.toHaveBeenCalled();

    fireEvent.change(box(), { target: { value: "Next?" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(onFollowUp).not.toHaveBeenCalled();
    fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(box(), { key: "Enter", metaKey: true });
    expect(onFollowUp).toHaveBeenCalledTimes(2);
  });

  it("offers starting points; the Red team one also picks the Red team engine", () => {
    open(FIXTURE_SNAPSHOT);
    const onFollowUp = vi.fn();
    render(<FollowUp onFollowUp={onFollowUp} />);
    const ideas = screen.getByRole("group", { name: "Follow-up ideas" });

    fireEvent.click(within(ideas).getByRole("button", { name: "What would change it?" }));
    expect((box() as HTMLTextAreaElement).value).toMatch(/^What evidence or event would change/);
    expect(engineOption("Debate")).toBeChecked();

    fireEvent.click(within(ideas).getByRole("button", { name: "Stress-test the conclusion" }));
    expect((box() as HTMLTextAreaElement).value).toMatch(/^Take the conclusion of the last turn/);
    expect(engineOption("Red team")).toBeChecked();
    fireEvent.click(ask());
    expect(onFollowUp.mock.calls[0][1]).toBe("adversarial");
  });

  it("says what will be handed over when no judge wrote a synthesis, or nothing was concluded", () => {
    open({ ...FIXTURE_SNAPSHOT, judge: null });
    const { unmount } = render(<FollowUp onFollowUp={vi.fn()} />);
    expect(screen.getByText(/No judge wrote a synthesis for this run/)).toBeInTheDocument();
    unmount();

    open({ ...FIXTURE_SNAPSHOT, judge: null, rounds: [] });
    render(<FollowUp onFollowUp={vi.fn()} />);
    expect(screen.getByText(/This run left no conclusion to hand over/)).toBeInTheDocument();
  });

  it("says when the run's own question is too long to be handed over whole", () => {
    open(FIXTURE_SNAPSHOT);
    const { unmount } = render(<FollowUp onFollowUp={vi.fn()} />);
    expect(
      screen.queryByText(/it is cut to 1,500 characters in the hand-over/),
    ).not.toBeInTheDocument();
    unmount();

    open({ ...FIXTURE_SNAPSHOT, prompt: `Decide this. ${"Pasted context. ".repeat(200)}` });
    render(<FollowUp onFollowUp={vi.fn()} />);
    expect(screen.getByText(/it is cut to 1,500 characters in the hand-over/)).toBeInTheDocument();
    expect(box()).toHaveAccessibleDescription(/repeat what still matters/);
  });

  it("counts the turn number from the run's own thread", () => {
    open({ ...FIXTURE_SNAPSHOT, thread: THREAD });
    render(<FollowUp onFollowUp={vi.fn()} />);
    expect(screen.getByText("Turn 4 of this conversation")).toBeInTheDocument();
  });

  it("estimates the next run with the earlier turns counted in every call", () => {
    open(RED_TEAM_SNAPSHOT);
    render(<FollowUp onFollowUp={vi.fn()} />);
    const question = "Where does it break?";
    fireEvent.change(box(), { target: { value: question } });

    const handOver = threadAfter(store().getSnapshot());
    const options = optionsForEngine(store().options, "adversarial");
    const withThread = formatEstimate(
      estimateRun(store().participants, options, question.length + threadContextChars(handOver)),
    );
    const withoutThread = formatEstimate(
      estimateRun(store().participants, options, question.length),
    );
    expect(withThread).not.toBe(withoutThread);
    expect(screen.getByText(withThread)).toBeInTheDocument();
  });

  it("prices the next run with the output profiles the server sent, as Setup does", () => {
    open(RED_TEAM_SNAPSHOT);
    // One seat's model thinks: billed far more than an answer, and slower.
    const seat = store().participants[0].modelInfo;
    const profiles = { [seat.id]: { outputLimit: 64_000, thinks: true, effort: "max" } };
    useArenaStore.setState({ outputProfiles: profiles });
    render(<FollowUp onFollowUp={vi.fn()} />);
    const question = "Where does it break?";
    fireEvent.change(box(), { target: { value: question } });

    const length = question.length + threadContextChars(threadAfter(store().getSnapshot()));
    const options = optionsForEngine(store().options, "adversarial");
    const real = formatEstimate(estimateRun(store().participants, options, length, profiles));
    const flat = formatEstimate(estimateRun(store().participants, options, length));
    expect(real).not.toBe(flat);
    expect(screen.getByText(real)).toBeInTheDocument();
    expect(screen.queryByText(flat)).not.toBeInTheDocument();
  });

  it("blocks a question over the server's limit and says by how much", () => {
    open(FIXTURE_SNAPSHOT);
    const onFollowUp = vi.fn();
    render(<FollowUp onFollowUp={onFollowUp} />);
    fireEvent.change(box(), { target: { value: "x".repeat(MAX_PROMPT_LENGTH + 12) } });
    expect(ask()).toBeDisabled();
    expect(box()).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/Remove 12 to ask\./)).toBeInTheDocument();
    fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
    expect(onFollowUp).not.toHaveBeenCalled();
  });

  it("names what stands in the way when the panel cannot run", () => {
    open(FIXTURE_SNAPSHOT);
    useArenaStore.setState({ availableModels: [] });
    render(<FollowUp onFollowUp={vi.fn()} />);
    fireEvent.change(box(), { target: { value: "Next?" } });
    expect(ask()).toBeDisabled();
    expect(screen.getByText(/^No models available/)).toBeInTheDocument();
  });
});

describe("ThreadTrail", () => {
  beforeEach(resetStore);

  it("shows nothing for a first run", () => {
    open(FIXTURE_SNAPSHOT);
    const { container } = render(<ThreadTrail />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists the earlier turns as the panel was given them", () => {
    open({ ...FIXTURE_SNAPSHOT, thread: THREAD });
    render(<ThreadTrail />);
    const trail = screen.getByRole("region", { name: "Earlier in this conversation" });
    expect(trail).toHaveTextContent("This run is turn 3.");
    expect(trail).toHaveTextContent("the 2 turns below as background");
    expect(trail).not.toHaveTextContent("left out");
    expect(trail).not.toHaveTextContent("not checked");

    const items = within(trail).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    // The summary line is the first line of the question; the rest is inside.
    expect(within(items[0]).getByText("Rewrite or patch?")).toBeInTheDocument();
    expect(items[0]).toHaveTextContent("We have six weeks.");
    expect(items[0]).toHaveTextContent("Patch first.");
    expect(items[1]).toHaveTextContent("Only the question was handed over");
  });

  it("says when older turns were left out, and that a shared record is unchecked", () => {
    open(
      { ...FIXTURE_SNAPSHOT, thread: [{ turn: 5, question: "Fifth?", digest: "Yes." }] },
      { sharedView: true },
    );
    render(<ThreadTrail />);
    const trail = screen.getByRole("region", { name: "Earlier in this conversation" });
    expect(trail).toHaveTextContent("This run is turn 6.");
    expect(trail).toHaveTextContent("the turn below as background");
    expect(trail).toHaveTextContent("Turns 1 to 4 were left out to keep the hand-over short.");
    expect(trail).toHaveTextContent("This record came with the link and is not checked.");
  });
});

describe("a follow-up run in the Run view, the header, History and Setup", () => {
  beforeEach(resetStore);

  const viewProps = () => ({
    onCancel: vi.fn(),
    onNewRun: vi.fn(),
    onRerun: vi.fn(),
    onOpenSnapshot: vi.fn(),
    onFollowUp: vi.fn(),
  });

  it("RunView shows the trail above the run and the box below it", () => {
    open({ ...FIXTURE_SNAPSHOT, thread: THREAD });
    const props = viewProps();
    render(<RunView {...props} />);
    const trail = screen.getByRole("region", { name: "Earlier in this conversation" });
    const composer = screen.getByRole("region", { name: "Ask a follow-up" });
    const tabs = screen.getByRole("tablist");
    expect(trail.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tabs.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.change(box(), { target: { value: "Fourth?" } });
    fireEvent.click(ask());
    expect(props.onFollowUp).toHaveBeenCalledExactlyOnceWith("Fourth?", "cvp");
  });

  it("RunView of a first run has the box and no trail; a shared run has neither box nor Re-run", () => {
    open(FIXTURE_SNAPSHOT);
    const { unmount } = render(<RunView {...viewProps()} />);
    expect(screen.getByRole("region", { name: "Ask a follow-up" })).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Earlier in this conversation" }),
    ).not.toBeInTheDocument();
    unmount();

    open({ ...FIXTURE_SNAPSHOT, thread: THREAD }, { sharedView: true });
    render(<RunView {...viewProps()} />);
    expect(
      screen.getByRole("region", { name: "Earlier in this conversation" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Ask a follow-up" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Re-run" })).not.toBeInTheDocument();
  });

  it("the header's Follow up button puts the cursor in the box at the end of the run", () => {
    open(FIXTURE_SNAPSHOT);
    render(<RunView {...viewProps()} />);
    expect(box()).not.toHaveFocus();
    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Follow up" }));
    expect(box()).toHaveFocus();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("the header offers Follow up exactly when the box is there", () => {
    const header = () => <RunHeader onCancel={vi.fn()} onNewRun={vi.fn()} onRerun={vi.fn()} />;
    const button = () => screen.queryByRole("button", { name: "Follow up" });

    open(FIXTURE_SNAPSHOT);
    const { rerender } = render(header());
    expect(button()).toBeInTheDocument();

    useArenaStore.setState({ sweepActive: true });
    rerender(header());
    expect(button()).not.toBeInTheDocument();
    useArenaStore.setState({ sweepActive: false, finalScore: null });
    rerender(header());
    expect(button()).not.toBeInTheDocument();
    useArenaStore.setState({ finalScore: 80, isRunning: true });
    rerender(header());
    expect(button()).not.toBeInTheDocument();

    open(FIXTURE_SNAPSHOT, { sharedView: true });
    rerender(header());
    expect(button()).not.toBeInTheDocument();
  });

  it("RunHeader marks a follow-up run with its turn number", () => {
    const handlers = { onCancel: vi.fn(), onNewRun: vi.fn(), onRerun: vi.fn() };
    open(FIXTURE_SNAPSHOT);
    const { unmount } = render(<RunHeader {...handlers} />);
    expect(screen.queryByText(/Follow-up · turn/)).not.toBeInTheDocument();
    unmount();

    open({ ...FIXTURE_SNAPSHOT, thread: THREAD });
    render(<RunHeader {...handlers} />);
    expect(screen.getByText("Follow-up · turn 3")).toBeInTheDocument();
  });

  it("a History row marks a follow-up run, whatever the stored thread looks like", () => {
    const row = (snapshot: SessionSnapshot) => (
      <RunRow
        entry={entryOf(snapshot)}
        now={Date.now()}
        onOpen={vi.fn()}
        onDelete={vi.fn()}
        onUpdateNote={vi.fn()}
      />
    );
    const { rerender } = render(row(FIXTURE_SNAPSHOT));
    expect(screen.queryByText(/Follow-up · turn/)).not.toBeInTheDocument();

    rerender(row({ ...FIXTURE_SNAPSHOT, thread: THREAD }));
    expect(screen.getByText("Follow-up · turn 3")).toBeInTheDocument();

    rerender(row({ ...FIXTURE_SNAPSHOT, thread: "damaged" } as unknown as SessionSnapshot));
    expect(screen.queryByText(/Follow-up · turn/)).not.toBeInTheDocument();

    // An entry that is not a turn does not make the run a follow-up.
    rerender(
      row({
        ...FIXTURE_SNAPSHOT,
        thread: [{ turn: 7, digest: "x" }],
      } as unknown as SessionSnapshot),
    );
    expect(screen.queryByText(/Follow-up · turn/)).not.toBeInTheDocument();
  });

  it("Setup's question box says a run from there starts a new conversation", () => {
    open(FIXTURE_SNAPSHOT);
    const { unmount } = render(<QuestionEditor />);
    expect(screen.queryByText(/starts a new one/)).not.toBeInTheDocument();
    unmount();

    open({ ...FIXTURE_SNAPSHOT, thread: THREAD });
    render(<QuestionEditor />);
    const note = screen.getByText(/This was turn 3 of a conversation/);
    expect(note).toHaveTextContent(
      "Running from here starts a new one, without the earlier turns.",
    );
    expect(screen.getByRole("textbox", { name: "Question" })).toHaveAccessibleDescription(
      /starts a new one/,
    );
  });
});
