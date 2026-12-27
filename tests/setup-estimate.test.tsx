import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import EstimateBar from "@/components/setup/EstimateBar";
import { getRunBlocker, type RunReadinessInput } from "@/lib/run-blocker";
import { SWEEP_ENGINES, combineEstimates, estimateSweep } from "@/lib/sweep";
import { DEFAULT_OPTIONS, useArenaStore } from "@/lib/store";
import { estimateRun, formatEstimate } from "@/lib/estimate";
import { DEFAULT_CUSTOM_SPEC, PERSONAS } from "@/lib/personas";
import type { ModelInfo, ModelOutputProfile } from "@/lib/types";

const MODELS: ModelInfo[] = [
  { id: "openai:gpt-4o", providerId: "openai", providerName: "OpenAI", modelId: "gpt-4o" },
  {
    id: "anthropic:claude-sonnet-4",
    providerId: "anthropic",
    providerName: "Anthropic",
    modelId: "claude-sonnet-4",
  },
  { id: "local:mystery", providerId: "local", providerName: "Local", modelId: "mystery-model" },
];

function seed({
  seats = 2,
  prompt = "Should we adopt a four-day week?",
  models = MODELS,
}: { seats?: number; prompt?: string; models?: ModelInfo[] } = {}) {
  useArenaStore.setState(useArenaStore.getInitialState(), true);
  useArenaStore.setState({ availableModels: models, modelsLoading: false, prompt });
  for (let i = 0; i < seats; i++) {
    useArenaStore.getState().addParticipant(MODELS[i % 2], PERSONAS[i]);
  }
}

function renderBar() {
  const handlers = { onRun: vi.fn(), onSweep: vi.fn(), onCancel: vi.fn() };
  render(<EstimateBar {...handlers} />);
  return handlers;
}

const runBtn = () => screen.getByRole("button", { name: "Run" });
const sweepBtn = () => screen.getByRole("button", { name: "Run all three engines" });

beforeEach(() => seed());

describe("getRunBlocker — custom personas", () => {
  it("blocks a custom persona whose spec is missing or invalid", () => {
    const seat = {
      modelInfo: MODELS[0],
      persona: { ...PERSONAS[0], id: "custom", name: "Mine" },
    };
    const base = {
      prompt: "q",
      availableModels: MODELS,
      modelsLoading: false,
      options: { judgeEnabled: false },
    };
    expect(getRunBlocker({ ...base, participants: [seat, seat] })).toBe(
      "Rebuild the custom persona",
    );
    const spec = { ...DEFAULT_CUSTOM_SPEC, name: "Mine" };
    expect(
      getRunBlocker({
        ...base,
        participants: [
          { ...seat, customPersonaSpec: spec },
          { ...seat, customPersonaSpec: spec },
        ],
      }),
    ).toBeNull();
  });
});

describe("getRunBlocker", () => {
  const ok: RunReadinessInput = {
    prompt: "Question?",
    participants: [{ modelInfo: MODELS[0] }, { modelInfo: MODELS[1] }],
    availableModels: MODELS,
    modelsLoading: false,
    options: { judgeEnabled: false },
  };

  it("returns null when the run can start", () => {
    expect(getRunBlocker(ok)).toBeNull();
    expect(getRunBlocker({ ...ok, prompt: "x".repeat(10_000) })).toBeNull();
  });

  it("explains each blocking condition in plain words", () => {
    expect(getRunBlocker({ ...ok, modelsLoading: true })).toBe("Fetching providers…");
    expect(getRunBlocker({ ...ok, availableModels: [] })).toMatch(/No models available/);
    expect(getRunBlocker({ ...ok, prompt: "   " })).toBe("Write a question");
    expect(getRunBlocker({ ...ok, prompt: "x".repeat(10_001) })).toBe(
      "Shorten the question to 10,000 characters",
    );
    expect(getRunBlocker({ ...ok, participants: [ok.participants[0]] })).toBe(
      "Add at least 2 seats",
    );
    expect(
      getRunBlocker({ ...ok, participants: Array.from({ length: 9 }, () => ok.participants[0]) }),
    ).toMatch(/8 is the maximum/);
    expect(
      getRunBlocker({
        ...ok,
        participants: [...ok.participants, { modelInfo: { ...MODELS[0], id: "gone:x" } }],
      }),
    ).toMatch(/doesn't offer/);
    expect(getRunBlocker({ ...ok, options: { judgeEnabled: true } })).toMatch(/Pick a judge model/);
    expect(
      getRunBlocker({ ...ok, options: { judgeEnabled: true, judgeModelId: "gone:judge" } }),
    ).toMatch(/judge model this server offers/);
    expect(
      getRunBlocker({ ...ok, options: { judgeEnabled: true, judgeModelId: MODELS[1].id } }),
    ).toBeNull();
  });
});

describe("combineEstimates", () => {
  it("sums the engines of a sweep", () => {
    const { participants, options } = useArenaStore.getState();
    const parts = SWEEP_ENGINES.map((engine) => estimateRun(participants, { ...options, engine }));
    const total = combineEstimates(parts);
    expect(total.calls).toBe(parts.reduce((s, e) => s + e.calls, 0));
    expect(total.estCostUSD.high).toBeCloseTo(
      parts.reduce((s, e) => s + e.estCostUSD.high, 0),
      10,
    );
    expect(combineEstimates([]).calls).toBe(0);
    const withUnpriced = combineEstimates([
      { ...parts[0], unpricedModels: ["a"], exceedsCostCap: true },
      { ...parts[1], unpricedModels: ["a", "b"] },
    ]);
    expect(withUnpriced.unpricedModels).toEqual(["a", "b"]);
    expect(withUnpriced.exceedsCostCap).toBe(true);
  });
});

describe("estimateSweep", () => {
  const seats = [{ modelInfo: { modelId: "gpt-4o" } }, { modelInfo: { modelId: "gpt-4o" } }];
  const base = { ...DEFAULT_OPTIONS, extractClaimsEnabled: false, earlyStop: false };

  it("estimates the Red team leg at 3 rounds when Debate is set to fewer", () => {
    const options = { ...base, rounds: 2 };
    const sweep = estimateSweep(seats, options, 120);
    const expected = combineEstimates([
      estimateRun(seats, { ...options, engine: "cvp" }, 120),
      estimateRun(seats, { ...options, engine: "blind-jury" }, 120),
      estimateRun(seats, { ...options, engine: "adversarial", rounds: 3 }, 120),
    ]);
    expect(sweep).toEqual(expected);
    // Debate 2 + Blind jury 1 + Red team 3.
    expect(sweep.maxRounds).toBe(6);
    expect(sweep.calls).toBe(12);
  });

  it("matches a plain per-engine sum when rounds are already ≥ 3", () => {
    const options = { ...base, rounds: 4 };
    expect(estimateSweep(seats, options)).toEqual(
      combineEstimates(SWEEP_ENGINES.map((engine) => estimateRun(seats, { ...options, engine }))),
    );
  });
});

describe("EstimateBar", () => {
  it("renders the formatted estimate for the current setup", () => {
    renderBar();
    const { participants, options, prompt } = useArenaStore.getState();
    const expected = formatEstimate(estimateRun(participants, options, prompt.length));
    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(expected).toMatch(/^≈ .* calls · .* · .*min$/);
    expect(screen.getByText("Debate (CVP) · 2 seats")).toBeInTheDocument();
  });

  it("lists its assumptions in a tooltip", () => {
    renderBar();
    const info = screen.getByRole("button", { name: "How the estimate is worked out" });
    const tip = screen.getByRole("tooltip", { hidden: true });
    expect(info).toHaveAttribute("aria-describedby", tip.id);
    expect(tip).toHaveTextContent(/1,200 output tokens per answer/);
    expect(tip).toHaveTextContent(/Later rounds re-read earlier answers/);
    expect(tip).toHaveTextContent(/Early stop may end the debate after round 2/);
    expect(tip).toHaveTextContent(/Includes claim extraction/);
    expect(tip).toHaveTextContent(/Run all three engines: ≈/);
    fireEvent.focus(info);
    expect(screen.getByRole("tooltip")).toBeVisible();
  });

  it("mentions the judge and unpriced models in the assumptions", () => {
    seed({ seats: 0 });
    useArenaStore.getState().addParticipant(MODELS[2], PERSONAS[0]);
    useArenaStore.getState().addParticipant(MODELS[0], PERSONAS[1]);
    useArenaStore.getState().setOption("judgeEnabled", true);
    useArenaStore.getState().setOption("judgeModelId", MODELS[0].id);
    useArenaStore.getState().setOption("extractClaimsEnabled", false);
    renderBar();
    const tip = screen.getByRole("tooltip", { hidden: true });
    expect(tip).toHaveTextContent(/Includes the judge\./);
    expect(tip).toHaveTextContent(/No price data for mystery-model; counted as \$0/);
  });

  describe("with a model that thinks on the panel", () => {
    const FABLE: ModelInfo = {
      id: "fable:claude-fable-5-2",
      providerId: "fable",
      providerName: "Fable",
      modelId: "claude-fable-5-2",
    };
    const PROFILES = {
      [FABLE.id]: { outputLimit: 64_000, thinks: true, effort: "max" },
      [MODELS[0].id]: { outputLimit: 1500, thinks: false, effort: "high" },
    };
    const seedThinking = (profiles: Record<string, ModelOutputProfile> = PROFILES) => {
      seed({ seats: 0, models: [...MODELS, FABLE] });
      useArenaStore.setState({ outputProfiles: profiles });
      useArenaStore.getState().addParticipant(FABLE, PERSONAS[0]);
      useArenaStore.getState().addParticipant(MODELS[0], PERSONAS[1]);
      useArenaStore.getState().setOption("engine", "blind-jury");
      useArenaStore.getState().setOption("extractClaimsEnabled", false);
    };

    it("prices the run with the profiles the server sent, not at the engine's figures", () => {
      seedThinking();
      renderBar();
      const { participants, options, prompt } = useArenaStore.getState();
      const flat = estimateRun(participants, options, prompt.length);
      const real = estimateRun(participants, options, prompt.length, PROFILES);
      // One Fable call at its limit is 64,000 x $40 / 1M = $2.56 on its own.
      expect(real.estCostUSD.high).toBeGreaterThan(2.56);
      expect(flat.estCostUSD.high).toBeLessThan(0.1);
      expect(screen.getByText(formatEstimate(real))).toBeInTheDocument();
      expect(screen.queryByText(formatEstimate(flat))).not.toBeInTheDocument();
    });

    it("says in the assumptions how the thinking model is counted, and what is not counted", () => {
      seedThinking();
      renderBar();
      const tip = screen.getByRole("tooltip", { hidden: true });
      expect(tip).toHaveTextContent(
        "claude-fable-5-2 thinks at effort max, and thinking is billed as output: ~17,200 tokens per call, at most 64,000.",
      );
      expect(tip).toHaveTextContent("The high figure has every call use its whole limit.");
      expect(tip).toHaveTextContent(
        "Thinking and reasoning vary a lot from call to call, so the low figure is a typical run, not a floor.",
      );
      expect(tip).toHaveTextContent(
        "Not counted, in cost or in time: reasoning that gpt-4o may be billed outside the output limit. The high figure is not a ceiling for such a model.",
      );
      expect(tip).toHaveTextContent(/1,200 output tokens per answer \(at most 1,500\)/);
      expect(tip).not.toHaveTextContent(/on top of/);
    });

    it("says how a model that reasons outside its limit is counted, and that nothing bounds it", () => {
      const reasons = { outputLimit: 1500, thinks: false, reasonsOutsideLimit: true };
      seedThinking({ [MODELS[0].id]: { ...reasons, effort: "xhigh" } });
      renderBar();
      const tip = screen.getByRole("tooltip", { hidden: true });
      expect(tip).toHaveTextContent(
        "gpt-4o reasons at effort xhigh, and its provider bills that as output on top of the 1,500-token limit: ~6,900 tokens per call. Nothing bounds it: the high figure counts 28,500 per call, the most measured, and is not a ceiling.",
      );
      expect(tip).toHaveTextContent(
        "Thinking and reasoning vary a lot from call to call, so the low figure is a typical run, not a floor.",
      );
      // Counted, so not named as left out; and no call of this panel stops at a limit.
      expect(tip).not.toHaveTextContent(/Not counted/);
      expect(tip).not.toHaveTextContent(/whole limit/);
      expect(tip).not.toHaveTextContent(/as its provider is set up/);
      const { participants, options, prompt } = useArenaStore.getState();
      const profiles = useArenaStore.getState().outputProfiles;
      const flat = estimateRun(participants, options, prompt.length);
      const real = estimateRun(participants, options, prompt.length, profiles);
      // The other seat (no profile here) is counted at the engine's figures in both.
      expect(real.estCostUSD.high).toBeGreaterThan(flat.estCostUSD.high * 3);
      expect(real.estCostUSD.low).toBeGreaterThan(flat.estCostUSD.low);
      expect(screen.getByText(formatEstimate(real))).toBeInTheDocument();
      expect(screen.queryByText(formatEstimate(flat))).not.toBeInTheDocument();
    });

    it("names no effort for a model whose effort the server could not tell", () => {
      seedThinking({
        [MODELS[0].id]: { outputLimit: 1500, thinks: false, reasonsOutsideLimit: true },
      });
      renderBar();
      expect(screen.getByRole("tooltip", { hidden: true })).toHaveTextContent(
        "gpt-4o reasons, and its provider bills that as output on top of the 1,500-token limit: ~6,900 tokens per call.",
      );
    });

    it("keeps each kind of model's line when a panel has both", () => {
      seedThinking({
        [FABLE.id]: { outputLimit: 64_000, thinks: true, effort: "max" },
        [MODELS[0].id]: { outputLimit: 1500, thinks: false, reasonsOutsideLimit: true },
      });
      renderBar();
      const tip = screen.getByRole("tooltip", { hidden: true });
      expect(tip).toHaveTextContent(/claude-fable-5-2 thinks at effort max/);
      expect(tip).toHaveTextContent(/gpt-4o reasons, and its provider bills that/);
      // The thinking model's calls do stop at their limit.
      expect(tip).toHaveTextContent("The high figure has every call use its whole limit.");
    });

    it("names a provider's own limit for a model that does not think", () => {
      seedThinking({ [MODELS[0].id]: { outputLimit: 4000, thinks: false } });
      renderBar();
      const tip = screen.getByRole("tooltip", { hidden: true });
      expect(tip).toHaveTextContent(
        "gpt-4o: at most 4,000 output tokens per call, as its provider is set up.",
      );
      expect(tip).not.toHaveTextContent(/thinks/);
      expect(tip).not.toHaveTextContent(/not a floor/);
      expect(tip).not.toHaveTextContent(/Not counted/);
    });

    it("prices the sweep with the same profiles", () => {
      seedThinking();
      renderBar();
      const { participants, options, prompt } = useArenaStore.getState();
      const sweep = formatEstimate(estimateSweep(participants, options, prompt.length, PROFILES));
      expect(screen.getByRole("tooltip", { hidden: true })).toHaveTextContent(
        `Run all three engines: ${sweep}.`,
      );
    });

    it("warns that the cap can stop the run, on the figure at the limit", () => {
      seedThinking();
      useArenaStore.getState().setOption("costCapUSD", 1);
      renderBar();
      expect(
        screen.getByText(
          "The high estimate is above your $1.00 cost cap, so the run may stop early.",
        ),
      ).toBeInTheDocument();
    });

    it("says nothing extra for a panel counted at the engine's figures", () => {
      renderBar();
      const tip = screen.getByRole("tooltip", { hidden: true });
      expect(tip).not.toHaveTextContent(/thinks|whole limit|Not counted/);
    });
  });

  it("asks for seats instead of estimating an empty panel", () => {
    seed({ seats: 0 });
    renderBar();
    expect(screen.getByText("Add seats to see an estimate")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /How the estimate/ })).toBeNull();
  });

  it.each([
    [
      "while providers load",
      () => useArenaStore.setState({ modelsLoading: true }),
      "Fetching providers…",
    ],
    ["without a question", () => useArenaStore.setState({ prompt: "" }), "Write a question"],
    ["with fewer than 2 seats", () => seed({ seats: 1 }), "Add at least 2 seats"],
  ])("disables Run and Sweep %s, with a visible reason", (_label, arrange, reason) => {
    arrange();
    const { onRun, onSweep } = renderBar();
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(runBtn()).toBeDisabled();
    expect(sweepBtn()).toBeDisabled();
    expect(runBtn()).toHaveAccessibleDescription(reason);
    expect(sweepBtn()).toHaveAccessibleDescription(reason);
    fireEvent.click(runBtn());
    fireEvent.click(sweepBtn());
    expect(onRun).not.toHaveBeenCalled();
    expect(onSweep).not.toHaveBeenCalled();
  });

  it("fires onRun and onSweep when ready", () => {
    const { onRun, onSweep, onCancel } = renderBar();
    expect(runBtn()).toBeEnabled();
    fireEvent.click(runBtn());
    fireEvent.click(sweepBtn());
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onSweep).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("warns when the high estimate is above the cost cap", () => {
    useArenaStore.getState().setOption("costCapUSD", 0.01);
    renderBar();
    expect(screen.getByText(/above your \$0.01 cost cap/)).toBeInTheDocument();
  });

  it("shows Stop while a run is in flight and reports the round", () => {
    useArenaStore.getState().startConsensus();
    useArenaStore.setState({ currentRound: 2 });
    const { onCancel, onRun } = renderBar();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Running round 2 of 5");
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onRun).not.toHaveBeenCalled();
  });

  it("says Starting… before the first round begins", () => {
    useArenaStore.setState({ isRunning: true, currentRound: 0 });
    renderBar();
    expect(screen.getByRole("status")).toHaveTextContent("Starting…");
  });

  it("shows sweep progress and a Stop sweep button", () => {
    useArenaStore.setState({
      isRunning: true,
      sweepActive: true,
      sweepEngines: ["cvp", "blind-jury", "adversarial"],
      sweepCurrentIndex: 1,
    });
    const { onCancel } = renderBar();
    expect(screen.getByRole("status")).toHaveTextContent("Engine 2 of 3 · Blind jury");
    fireEvent.click(screen.getByRole("button", { name: "Stop sweep" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("handles a sweep flag without an engine list", () => {
    useArenaStore.setState({ isRunning: true, sweepActive: true, sweepEngines: [] });
    renderBar();
    expect(screen.getByRole("status")).toHaveTextContent(/^Engine 1 of 3$/);
  });
});
