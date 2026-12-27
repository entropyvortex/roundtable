import { describe, it, expect } from "vitest";
import {
  estimateRun,
  formatEstimate,
  ESTIMATE_ASSUMPTIONS,
  REASONING_OUTSIDE_LIMIT_BY_EFFORT,
  THINKING_BY_EFFORT,
  type EstimateOptions,
  type OutputProfiles,
  type RunEstimate,
} from "@/lib/estimate";
import { CLAUDE_THINKING_MAX_TOKENS } from "@/lib/anthropic-caller";
import { ENGINE_MAX_OUTPUT_TOKENS } from "@/lib/limits";
import { combineEstimates, estimateSweep } from "@/lib/sweep";

const p = (modelId: string) => ({ modelInfo: { modelId } });
const mini = p("gpt-4o-mini"); // $0.15 in / $0.60 out per 1M

const base: EstimateOptions = {
  engine: "cvp",
  rounds: 5,
  blindFirstRound: true,
  earlyStop: true,
  judgeEnabled: false,
  extractClaimsEnabled: false,
};

const opts = (o: Partial<EstimateOptions>): EstimateOptions => ({ ...base, ...o });

// Cost of one gpt-4o-mini call in USD.
const miniCost = (input: number, output: number) => (input * 0.15 + output * 0.6) / 1_000_000;

describe("estimateRun — blind jury", () => {
  it("is one parallel call per participant", () => {
    const est = estimateRun([mini, mini, mini], opts({ engine: "blind-jury" }), 400);
    expect(est.calls).toBe(3);
    expect(est.minCalls).toBe(3);
    expect(est.minRounds).toBe(1);
    expect(est.maxRounds).toBe(1);
    // 350 system + 100 prompt tokens in; 1,200 (low) / 1,500 (high) out.
    expect(est.estCostUSD.low).toBeCloseTo(3 * miniCost(450, 1200), 10);
    expect(est.estCostUSD.high).toBeCloseTo(3 * miniCost(450, 1500), 10);
    expect(est.estMinutes).toBe(0.4); // one parallel step × 25 s
    expect(est.unpricedModels).toEqual([]);
    expect(est.exceedsCostCap).toBe(false);
  });

  it("adds judge and claim extraction calls", () => {
    const est = estimateRun(
      [mini, mini],
      opts({
        engine: "blind-jury",
        judgeEnabled: true,
        judgeModelId: "openai:gpt-4o",
        extractClaimsEnabled: true,
      }),
    );
    expect(est.calls).toBe(4);
    expect(est.estMinutes).toBe(1.3); // 3 steps × 25 s = 75 s
  });

  it("ignores the judge when no judge model is chosen, but claims still run", () => {
    const est = estimateRun(
      [mini, mini],
      opts({ engine: "blind-jury", judgeEnabled: true, extractClaimsEnabled: true }),
    );
    expect(est.calls).toBe(3);
  });
});

describe("estimateRun — CVP debate", () => {
  it("uses 2 rounds as the early-stop minimum and the configured rounds as maximum", () => {
    const est = estimateRun(
      [mini, mini, mini],
      opts({ judgeEnabled: true, judgeModelId: "openai:gpt-4o", extractClaimsEnabled: true }),
    );
    expect(est.minRounds).toBe(2);
    expect(est.maxRounds).toBe(5);
    expect(est.calls).toBe(3 * 5 + 2);
    expect(est.minCalls).toBe(3 * 2 + 2);
    // Blind R1 (1 step) + 4 sequential rounds × 3 + judge + claims = 15 steps → 6.25 min.
    expect(est.estMinutes).toBe(6.3);
    expect(est.estCostUSD.high).toBeGreaterThan(est.estCostUSD.low);
  });

  it("has no range when early stop is off or rounds < 3", () => {
    expect(estimateRun([mini], opts({ earlyStop: false })).minRounds).toBe(5);
    const two = estimateRun([mini], opts({ rounds: 2 }));
    expect(two.minRounds).toBe(2);
    expect(two.maxRounds).toBe(2);
  });

  it("charges later rounds for the prior responses in context", () => {
    const off = { earlyStop: false };
    const est = estimateRun([mini, mini], opts({ ...off, rounds: 2 }));
    const { typicalOutputTokens: out, contextFramingTokens: frame } = ESTIMATE_ASSUMPTIONS;
    // R1 blind: no context. R2 sequential: 2 prior + on average 0.5 same-round responses.
    const r1 = 2 * miniCost(350, out);
    const r2 = 2 * miniCost(350 + 2.5 * (out + frame), out);
    expect(est.estCostUSD.low).toBeCloseTo(r1 + r2, 10);

    const one = estimateRun([mini, mini], opts({ ...off, rounds: 1 }));
    const three = estimateRun([mini, mini], opts({ ...off, rounds: 3 }));
    const d1 = est.estCostUSD.low - one.estCostUSD.low;
    const d2 = three.estCostUSD.low - est.estCostUSD.low;
    expect(d2).toBeGreaterThan(d1);
  });

  it("gives round 1 sequential context when blind round 1 is off", () => {
    const blind = estimateRun([mini, mini], opts({ rounds: 1 }));
    const open = estimateRun([mini, mini], opts({ rounds: 1, blindFirstRound: false }));
    expect(open.estCostUSD.low).toBeGreaterThan(blind.estCostUSD.low);
    expect(open.estMinutes).toBeGreaterThan(blind.estMinutes);
  });

  it("clamps rounds to 1–10", () => {
    expect(estimateRun([mini], opts({ rounds: 50, earlyStop: false })).maxRounds).toBe(10);
    expect(estimateRun([mini], opts({ rounds: 0 })).maxRounds).toBe(1);
    expect(estimateRun([mini], opts({ rounds: Number.NaN })).maxRounds).toBe(1);
  });

  it("grows with the question length", () => {
    const short = estimateRun([mini, mini], opts({}), 0);
    const long = estimateRun([mini, mini], opts({}), 8000);
    expect(long.estCostUSD.low).toBeGreaterThan(short.estCostUSD.low);
    // Negative lengths are treated as 0.
    expect(estimateRun([mini, mini], opts({}), -10).estCostUSD).toEqual(short.estCostUSD);
  });
});

describe("estimateRun — red team", () => {
  it("is rounds × participants with an attacker step per middle round", () => {
    const est = estimateRun([mini, mini, mini], opts({ engine: "adversarial", rounds: 4 }));
    expect(est.calls).toBe(12);
    expect(est.minRounds).toBe(4);
    expect(est.maxRounds).toBe(4);
    // R1 (1) + R2, R3 (attacker then defenders: 2 each) + final (1) = 6 steps.
    expect(est.estMinutes).toBe(2.5);
  });

  it("charges each seat for what the protocol shows it, not for the whole transcript", () => {
    const {
      typicalOutputTokens: out,
      contextFramingTokens: frame,
      attackTokens: atk,
      attackListLineTokens: line,
    } = ESTIMATE_ASSUMPTIONS;
    const resp = out + frame;
    const est = estimateRun([mini, mini, mini], opts({ engine: "adversarial", rounds: 4 }));
    // R1: three openings, no context.
    const r1 = 3 * miniCost(350, out);
    // R2: the attacker reads 2 openings; 2 defenders each read their opening and one attack.
    const r2 = miniCost(350 + 2 * resp, out) + 2 * miniCost(350 + resp + atk, out);
    // R3: positions are opening + latest statement; the attacker also reads 2 lines of earlier attacks.
    const r3 = miniCost(350 + 4 * resp + 2 * line, out) + 2 * miniCost(350 + 2 * resp + atk, out);
    // Final: 3 openings and 4 exchanges (attack + full reply) each.
    const r4 = 3 * miniCost(350 + 3 * resp + 4 * (atk + resp), out);
    // The estimator charges the average of each round's calls, rounded to whole tokens.
    expect(est.estCostUSD.low).toBeCloseTo(r1 + r2 + r3 + r4, 6);
  });

  it("costs less than a debate of the same size, and the judge also reads the ledger", () => {
    const panel = [mini, mini, mini, mini];
    const red = estimateRun(panel, opts({ engine: "adversarial", rounds: 6 }));
    const debate = estimateRun(panel, opts({ engine: "cvp", rounds: 6, earlyStop: false }));
    expect(red.calls).toBe(debate.calls);
    expect(red.estCostUSD.high).toBeLessThan(debate.estCostUSD.high);

    const judged = { judgeEnabled: true, judgeModelId: "openai:gpt-4o-mini" };
    const delta = (engine: "adversarial" | "cvp") =>
      estimateRun(panel, opts({ engine, rounds: 6, earlyStop: false, ...judged })).estCostUSD.low -
      estimateRun(panel, opts({ engine, rounds: 6, earlyStop: false })).estCostUSD.low;
    // 3 targets × 4 attack rounds = 12 ledger entries on top of the final answers.
    expect(delta("adversarial") - delta("cvp")).toBeCloseTo(
      miniCost(12 * ESTIMATE_ASSUMPTIONS.attackTokens, 0),
      8,
    );
  });

  it("handles a single round and a single participant", () => {
    expect(estimateRun([mini, mini], opts({ engine: "adversarial", rounds: 1 })).calls).toBe(2);
    const solo = estimateRun([mini], opts({ engine: "adversarial", rounds: 3 }));
    expect(solo.calls).toBe(3);
    expect(solo.estMinutes).toBe(1.3); // 3 steps, no defender step
  });
});

describe("estimateRun — pricing edge cases", () => {
  it("returns zeros for an empty panel", () => {
    const est = estimateRun([], opts({ judgeEnabled: true, judgeModelId: "openai:gpt-4o" }));
    expect(est).toMatchObject({
      calls: 0,
      minCalls: 0,
      estCostUSD: { low: 0, high: 0 },
      estMinutes: 0,
      unpricedModels: [],
      exceedsCostCap: false,
    });
  });

  it("lists models without a pricing entry (judge ids without provider prefix)", () => {
    const est = estimateRun(
      [p("mystery-model"), mini],
      opts({
        engine: "blind-jury",
        judgeEnabled: true,
        judgeModelId: "acme:secret-judge",
        extractClaimsEnabled: true,
      }),
    );
    expect(est.unpricedModels.sort()).toEqual(["mystery-model", "secret-judge"]);
  });

  it("uses the first participant's model for claims when the judge is off", () => {
    const est = estimateRun(
      [p("unpriced-first"), mini],
      opts({ engine: "blind-jury", extractClaimsEnabled: true }),
    );
    expect(est.calls).toBe(3);
    expect(est.unpricedModels).toEqual(["unpriced-first"]);
  });

  it("flags when the high estimate exceeds the cost cap", () => {
    expect(estimateRun([mini, mini], opts({ costCapUSD: 0.0001 })).exceedsCostCap).toBe(true);
    expect(estimateRun([mini, mini], opts({ costCapUSD: 100 })).exceedsCostCap).toBe(false);
    expect(estimateRun([mini, mini], opts({ costCapUSD: 0 })).exceedsCostCap).toBe(false);
  });
});

describe("estimateRun — what a call is billed, by model", () => {
  // A seat as the store holds it: the bare id prices it, the composite id finds its profile.
  const seat = (providerId: string, modelId: string) => ({
    modelInfo: { id: `${providerId}:${modelId}`, modelId },
  });
  const fable = seat("fable", "claude-fable-5-2"); // $8 in / $40 out per 1M
  const cheap = seat("openai", "gpt-4o-mini");
  const fableCost = (input: number, output: number) => (input * 8 + output * 40) / 1_000_000;
  const A = ESTIMATE_ASSUMPTIONS;
  const LIMIT = CLAUDE_THINKING_MAX_TOKENS;
  const thinking = (effort?: string): OutputProfiles => ({
    "fable:claude-fable-5-2": { outputLimit: LIMIT, thinks: true, ...(effort ? { effort } : {}) },
  });
  const jury = opts({ engine: "blind-jury" });

  it("the engine's limit is the one the estimate assumes", () => {
    expect(A.maxOutputTokens).toBe(ENGINE_MAX_OUTPUT_TOKENS);
  });

  it("counts a model without a profile as before: the answer, at most the engine's limit", () => {
    const plain = estimateRun([fable, cheap], jury, 400);
    expect(plain).toEqual(estimateRun([fable, cheap], jury, 400, {}));
    expect(plain).toEqual(
      estimateRun([fable, cheap], jury, 400, {
        "fable:claude-fable-5-2": { outputLimit: A.maxOutputTokens, thinks: false },
        "someone:else": { outputLimit: LIMIT, thinks: true, effort: "max" },
      }),
    );
    expect(plain.estCostUSD.low).toBeCloseTo(
      fableCost(450, A.typicalOutputTokens) + miniCost(450, A.typicalOutputTokens),
      10,
    );
    expect(plain.estCostUSD.high).toBeCloseTo(
      fableCost(450, A.maxOutputTokens) + miniCost(450, A.maxOutputTokens),
      10,
    );
    expect(plain.modelOutputs).toEqual([]);
    expect(plain.uncountedReasoningModels).toEqual([]);
  });

  it("bills a model that thinks its thinking: typical by effort, at most its limit", () => {
    const est = estimateRun([fable, cheap], jury, 400, thinking("max"));
    const typical = A.typicalOutputTokens + THINKING_BY_EFFORT.max.tokens;
    expect(est.estCostUSD.low).toBeCloseTo(
      fableCost(450, typical) + miniCost(450, A.typicalOutputTokens),
      10,
    );
    // The limit is the only bound on the bill; the other seat keeps the engine's.
    expect(est.estCostUSD.high).toBeCloseTo(
      fableCost(450, LIMIT) + miniCost(450, A.maxOutputTokens),
      10,
    );
    expect(est.modelOutputs).toEqual([
      {
        modelId: "claude-fable-5-2",
        thinks: true,
        reasonsOutsideLimit: false,
        effort: "max",
        typicalOutputTokens: typical,
        outputLimit: LIMIT,
        highOutputTokens: LIMIT,
      },
    ]);
  });

  it("re-reads an earlier answer at the size of the answer, never of the thinking", () => {
    // Two rounds, round 1 blind: each seat of round 2 reads n + (n-1)/2 = 2.5 answers.
    const debate = opts({ rounds: 2, earlyStop: false });
    const est = estimateRun([fable, fable], debate, 0, thinking("max"));
    const read = (answer: number) => 350 + 2.5 * (answer + A.contextFramingTokens);
    const typical = A.typicalOutputTokens + THINKING_BY_EFFORT.max.tokens;
    expect(est.estCostUSD.low).toBeCloseTo(
      2 * fableCost(350, typical) + 2 * fableCost(read(A.typicalOutputTokens), typical),
      10,
    );
    expect(est.estCostUSD.high).toBeCloseTo(
      2 * fableCost(350, LIMIT) + 2 * fableCost(read(A.maxOutputTokens), LIMIT),
      10,
    );
  });

  it("takes the thinking measured at the entry's effort; an unmeasured level errs high", () => {
    const typicalAt = (effort?: string) =>
      estimateRun([fable], jury, 0, thinking(effort)).modelOutputs[0].typicalOutputTokens;
    expect(typicalAt("max")).toBe(A.typicalOutputTokens + THINKING_BY_EFFORT.max.tokens);
    expect(typicalAt("high")).toBe(A.typicalOutputTokens + THINKING_BY_EFFORT.high.tokens);
    expect(typicalAt("low")).toBe(A.typicalOutputTokens + THINKING_BY_EFFORT.low.tokens);
    // Measured: low, high, max. The two levels between take the measured one above.
    expect(THINKING_BY_EFFORT.xhigh).toEqual(THINKING_BY_EFFORT.max);
    expect(THINKING_BY_EFFORT.medium).toEqual(THINKING_BY_EFFORT.high);
    expect(THINKING_BY_EFFORT.low.tokens).toBeLessThan(THINKING_BY_EFFORT.high.tokens);
    expect(THINKING_BY_EFFORT.max.tokens).toBeGreaterThan(THINKING_BY_EFFORT.high.tokens);
    // No effort in the entry, or one this table does not know: the model's default.
    expect(typicalAt()).toBe(typicalAt("high"));
    expect(typicalAt("turbo")).toBe(typicalAt("high"));
  });

  it("never counts more than the limit: a small limit caps the typical figure too", () => {
    const est = estimateRun([fable], jury, 0, {
      "fable:claude-fable-5-2": { outputLimit: 2_000, thinks: true, effort: "max" },
    });
    expect(est.modelOutputs[0]).toMatchObject({ typicalOutputTokens: 2_000, outputLimit: 2_000 });
    expect(est.estCostUSD.low).toBeCloseTo(fableCost(350, 2_000), 10);
    expect(est.estCostUSD.high).toBeCloseTo(fableCost(350, 2_000), 10);
  });

  it("lists a thinking model whose limit is the engine's own: its typical bill is not the default", () => {
    const est = estimateRun([fable], jury, 0, {
      "fable:claude-fable-5-2": { outputLimit: A.maxOutputTokens, thinks: true, effort: "max" },
    });
    expect(est.modelOutputs).toHaveLength(1);
    expect(est.modelOutputs[0]).toMatchObject({
      thinks: true,
      typicalOutputTokens: A.maxOutputTokens,
      highOutputTokens: A.maxOutputTokens,
    });
  });

  it("takes a provider's own output limit for a model that does not think", () => {
    const est = estimateRun([cheap], jury, 0, {
      "openai:gpt-4o-mini": { outputLimit: 4_000, thinks: false },
    });
    expect(est.estCostUSD.low).toBeCloseTo(miniCost(350, A.typicalOutputTokens), 10);
    expect(est.estCostUSD.high).toBeCloseTo(miniCost(350, 4_000), 10);
    expect(est.modelOutputs).toEqual([
      {
        modelId: "gpt-4o-mini",
        thinks: false,
        reasonsOutsideLimit: false,
        typicalOutputTokens: A.typicalOutputTokens,
        outputLimit: 4_000,
        highOutputTokens: 4_000,
      },
    ]);
    expect(est.uncountedReasoningModels).toEqual([]);
  });

  it("names a model whose reasoning may be billed outside its limit, and does not count it", () => {
    const est = estimateRun([cheap, fable], jury, 0, {
      ...thinking("max"),
      "openai:gpt-4o-mini": { outputLimit: A.maxOutputTokens, thinks: false, effort: "high" },
    });
    expect(est.uncountedReasoningModels).toEqual(["gpt-4o-mini"]);
    expect(est.modelOutputs.map((m) => m.modelId)).toEqual(["claude-fable-5-2"]);
    expect(est.estCostUSD.high).toBeCloseTo(
      miniCost(350, A.maxOutputTokens) + fableCost(350, LIMIT),
      10,
    );
  });

  describe("a model that reasons outside its limit (xAI)", () => {
    const grok = seat("grok", "grok-4.7"); // $2 in / $6 out per 1M
    const grokCost = (input: number, output: number) => (input * 2 + output * 6) / 1_000_000;
    const R = REASONING_OUTSIDE_LIMIT_BY_EFFORT;
    const reasons = (effort?: string, outputLimit: number = A.maxOutputTokens): OutputProfiles => ({
      "grok:grok-4.7": {
        outputLimit,
        thinks: false,
        reasonsOutsideLimit: true,
        ...(effort ? { effort } : {}),
      },
    });

    it("bills the reasoning on top of the answer, and on top of the limit", () => {
      const est = estimateRun([grok, cheap], jury, 400, reasons("xhigh"));
      expect(est.estCostUSD.low).toBeCloseTo(
        grokCost(450, A.typicalOutputTokens + R.xhigh.tokens) +
          miniCost(450, A.typicalOutputTokens),
        10,
      );
      // The limit bounds the answer only: the most reasoning seen on one call is added to it.
      expect(est.estCostUSD.high).toBeCloseTo(
        grokCost(450, A.maxOutputTokens + R.xhigh.most) + miniCost(450, A.maxOutputTokens),
        10,
      );
      expect(est.modelOutputs).toEqual([
        {
          modelId: "grok-4.7",
          thinks: false,
          reasonsOutsideLimit: true,
          effort: "xhigh",
          typicalOutputTokens: A.typicalOutputTokens + R.xhigh.tokens,
          outputLimit: A.maxOutputTokens,
          highOutputTokens: A.maxOutputTokens + R.xhigh.most,
        },
      ]);
      // Counted, so it is not among the models whose reasoning is left out.
      expect(est.uncountedReasoningModels).toEqual([]);
    });

    it("is listed at the engine's own limit too: its bill is not the default one", () => {
      const est = estimateRun([grok], jury, 0, reasons());
      expect(est.modelOutputs).toHaveLength(1);
      expect(est.modelOutputs[0]).not.toHaveProperty("effort");
      const flat = estimateRun([grok], jury, 0);
      expect(flat.modelOutputs).toEqual([]);
      expect(est.estCostUSD.low).toBeGreaterThan(flat.estCostUSD.low * 4);
      expect(est.estCostUSD.high).toBeGreaterThan(flat.estCostUSD.high * 10);
    });

    it("a small limit caps the answer, never the reasoning", () => {
      const est = estimateRun([grok], jury, 0, reasons("xhigh", 800));
      expect(est.modelOutputs[0]).toMatchObject({
        typicalOutputTokens: 800 + R.xhigh.tokens,
        outputLimit: 800,
        highOutputTokens: 800 + R.xhigh.most,
      });
      expect(est.estCostUSD.low).toBeCloseTo(grokCost(350, 800 + R.xhigh.tokens), 10);
      expect(est.estCostUSD.high).toBeCloseTo(grokCost(350, 800 + R.xhigh.most), 10);
    });

    it("a larger limit raises the high figure, and the typical answer stays", () => {
      const est = estimateRun([grok], jury, 0, reasons("low", 8_000));
      expect(est.modelOutputs[0]).toMatchObject({
        typicalOutputTokens: A.typicalOutputTokens + R.low.tokens,
        highOutputTokens: 8_000 + R.low.most,
      });
    });

    it("re-reads an earlier answer at the size of the answer, never of the reasoning", () => {
      const debate = opts({ rounds: 2, earlyStop: false });
      const est = estimateRun([grok, grok], debate, 0, reasons("xhigh"));
      const read = (answer: number) => 350 + 2.5 * (answer + A.contextFramingTokens);
      const typical = A.typicalOutputTokens + R.xhigh.tokens;
      const most = A.maxOutputTokens + R.xhigh.most;
      expect(est.estCostUSD.low).toBeCloseTo(
        2 * grokCost(350, typical) + 2 * grokCost(read(A.typicalOutputTokens), typical),
        10,
      );
      expect(est.estCostUSD.high).toBeCloseTo(
        2 * grokCost(350, most) + 2 * grokCost(read(A.maxOutputTokens), most),
        10,
      );
    });

    it("takes the reasoning measured at its effort; an unmeasured level errs high", () => {
      const noteAt = (effort?: string) =>
        estimateRun([grok], jury, 0, reasons(effort)).modelOutputs[0];
      for (const effort of ["none", "minimal", "low", "medium", "high", "xhigh"]) {
        expect(noteAt(effort).typicalOutputTokens, effort).toBe(
          A.typicalOutputTokens + R[effort].tokens,
        );
        expect(noteAt(effort).highOutputTokens, effort).toBe(A.maxOutputTokens + R[effort].most);
      }
      // Measured in tokens: low and xhigh. `high`, measured in seconds only, and
      // `medium` take xhigh's tokens; `none` and `minimal` take low's.
      expect(R.high).toMatchObject({ tokens: R.xhigh.tokens, most: R.xhigh.most });
      expect(R.medium).toEqual(R.high);
      expect(R.none).toEqual(R.low);
      expect(R.minimal).toEqual(R.low);
      expect(R.low.tokens).toBeLessThan(R.xhigh.tokens);
      expect(R.low.most).toBeLessThan(R.xhigh.most);
      expect(R.high.seconds).toBeLessThan(R.xhigh.seconds);
      for (const level of Object.values(R)) expect(level.most).toBeGreaterThan(level.tokens);
      // `max` cannot be sent to an OpenAI-compatible provider: no figures for it.
      expect(R).not.toHaveProperty("max");
      // No effort known, or one the table does not know: xAI's usual default, `high`.
      expect(noteAt().typicalOutputTokens).toBe(noteAt("high").typicalOutputTokens);
      expect(noteAt().highOutputTokens).toBe(noteAt("high").highOutputTokens);
      expect(noteAt("turbo").typicalOutputTokens).toBe(noteAt("high").typicalOutputTokens);
    });

    it("a call takes the seconds measured at its effort", () => {
      const minutes = (seconds: number) => Math.round((seconds / 60) * 10) / 10;
      const at = (effort?: string) => estimateRun([grok], jury, 0, reasons(effort)).estMinutes;
      expect(at("xhigh")).toBe(minutes(R.xhigh.seconds));
      expect(at("high")).toBe(minutes(R.high.seconds));
      expect(at("low")).toBe(minutes(R.low.seconds));
      expect(at()).toBe(minutes(R.high.seconds));
      // A parallel group waits for its slowest call, a thinking seat included.
      expect(
        estimateRun([grok, cheap, fable], jury, 0, { ...reasons("xhigh"), ...thinking("max") })
          .estMinutes,
      ).toBe(minutes(Math.max(R.xhigh.seconds, THINKING_BY_EFFORT.max.seconds)));
      expect(estimateRun([grok, cheap], jury, 0, reasons("xhigh")).estMinutes).toBe(
        minutes(R.xhigh.seconds),
      );
    });

    it("as the judge it is counted the same way, by its composite id", () => {
      const judged = opts({
        engine: "blind-jury",
        judgeEnabled: true,
        judgeModelId: "grok:grok-4.7",
      });
      const est = estimateRun([cheap, cheap], judged, 0, reasons("xhigh"));
      const answers = (answer: number) => 2 * (answer + A.contextFramingTokens);
      expect(est.estCostUSD.low).toBeCloseTo(
        2 * miniCost(350, A.typicalOutputTokens) +
          grokCost(350 + answers(A.typicalOutputTokens), A.typicalOutputTokens + R.xhigh.tokens),
        10,
      );
      expect(est.modelOutputs.map((m) => m.modelId)).toEqual(["grok-4.7"]);
    });

    it("warns about the cost cap on the high figure, reasoning included", () => {
      // Three calls: 3 x (1,500 + 27,000) x $6 / 1M = $0.513 and a little input.
      const capped = (cap: number) =>
        estimateRun(
          [grok, grok, grok],
          opts({ engine: "blind-jury", costCapUSD: cap }),
          0,
          reasons("xhigh"),
        );
      expect(capped(0.5).exceedsCostCap).toBe(true);
      expect(capped(0.5).estCostUSD.low).toBeLessThan(0.5);
      expect(capped(0.6).exceedsCostCap).toBe(false);
      expect(
        estimateRun([grok, grok, grok], opts({ engine: "blind-jury", costCapUSD: 0.5 }))
          .exceedsCostCap,
      ).toBe(false);
    });

    it("a profile that also says the model thinks is counted as thinking only", () => {
      // The server never sends both; were it to, the limit holds the thinking.
      const both: OutputProfiles = {
        "grok:grok-4.7": {
          outputLimit: LIMIT,
          thinks: true,
          reasonsOutsideLimit: true,
          effort: "xhigh",
        },
      };
      const est = estimateRun([grok], jury, 0, both);
      expect(est.modelOutputs[0]).toMatchObject({
        thinks: true,
        reasonsOutsideLimit: false,
        typicalOutputTokens: A.typicalOutputTokens + THINKING_BY_EFFORT.xhigh.tokens,
        highOutputTokens: LIMIT,
      });
    });

    it("another provider's model with an effort is still named as not counted", () => {
      const est = estimateRun([grok, cheap], jury, 0, {
        ...reasons("xhigh"),
        "openai:gpt-4o-mini": { outputLimit: A.maxOutputTokens, thinks: false, effort: "high" },
      });
      expect(est.uncountedReasoningModels).toEqual(["gpt-4o-mini"]);
      expect(est.modelOutputs.map((m) => m.modelId)).toEqual(["grok-4.7"]);
      // `reasonsOutsideLimit: false` is the same as leaving it out.
      const explicit = estimateRun([cheap], jury, 0, {
        "openai:gpt-4o-mini": {
          outputLimit: A.maxOutputTokens,
          thinks: false,
          reasonsOutsideLimit: false,
          effort: "high",
        },
      });
      expect(explicit.uncountedReasoningModels).toEqual(["gpt-4o-mini"]);
      expect(explicit.modelOutputs).toEqual([]);
    });

    it("the same model through two providers, one of them xAI, is listed each way", () => {
      const relayed = seat("relay", "grok-4.7");
      const est = estimateRun([grok, relayed], jury, 0, {
        ...reasons(undefined, 3_000),
        "relay:grok-4.7": { outputLimit: 3_000, thinks: false },
      });
      expect(est.modelOutputs.map((m) => [m.reasonsOutsideLimit, m.highOutputTokens])).toEqual([
        [true, 3_000 + R.high.most],
        [false, 3_000],
      ]);
    });

    it("the sweep counts it in every engine, and lists it once", () => {
      const options = { ...base, randomizeOrder: false, judgeEnabled: false };
      const sweep = estimateSweep([grok, cheap], options, 0, reasons("xhigh"));
      const flat = estimateSweep([grok, cheap], options, 0);
      expect(sweep.modelOutputs).toHaveLength(1);
      expect(sweep.modelOutputs[0]).toMatchObject({
        modelId: "grok-4.7",
        reasonsOutsideLimit: true,
        highOutputTokens: A.maxOutputTokens + R.xhigh.most,
      });
      expect(sweep.estCostUSD.low).toBeGreaterThan(flat.estCostUSD.low);
      expect(sweep.estCostUSD.high).toBeGreaterThan(flat.estCostUSD.high * 5);
      expect(sweep.estMinutes).toBeGreaterThan(flat.estMinutes);
      expect(sweep.uncountedReasoningModels).toEqual([]);
    });
  });

  it("finds the judge's profile by its composite id, and the claims call follows the judge", () => {
    const withJudge = opts({
      engine: "blind-jury",
      judgeEnabled: true,
      judgeModelId: "fable:claude-fable-5-2",
      extractClaimsEnabled: true,
    });
    const est = estimateRun([cheap, cheap], withJudge, 0, thinking("max"));
    const answers = (answer: number) => 2 * (answer + A.contextFramingTokens);
    expect(est.calls).toBe(4);
    expect(est.estCostUSD.high).toBeCloseTo(
      2 * miniCost(350, A.maxOutputTokens) +
        fableCost(350 + answers(A.maxOutputTokens), LIMIT) + // judge
        fableCost(350 + answers(A.maxOutputTokens), LIMIT), // claims, on the judge's model
      10,
    );
    expect(est.modelOutputs.map((m) => m.modelId)).toEqual(["claude-fable-5-2"]);
  });

  it("without a judge the claims call is the first seat's model, thinking and all", () => {
    const claims = opts({ engine: "blind-jury", extractClaimsEnabled: true });
    const est = estimateRun([fable, cheap], claims, 0, thinking("max"));
    const answers = 2 * (A.maxOutputTokens + A.contextFramingTokens);
    expect(est.calls).toBe(3);
    expect(est.estCostUSD.high).toBeCloseTo(
      fableCost(350, LIMIT) + miniCost(350, A.maxOutputTokens) + fableCost(350 + answers, LIMIT),
      10,
    );
  });

  it("lists a model once however many seats and calls it has", () => {
    const debate = opts({ rounds: 3, judgeEnabled: true, judgeModelId: "fable:claude-fable-5-2" });
    expect(
      estimateRun([fable, fable, cheap], debate, 0, thinking("max")).modelOutputs,
    ).toHaveLength(1);
  });

  it("warns about the cost cap on the limit, not on the typical figure", () => {
    // Two calls at the limit: 2 x 64,000 x $40 / 1M = $5.12 and a little input.
    const capped = (cap: number) =>
      estimateRun([fable, fable], opts({ engine: "blind-jury", costCapUSD: cap }), 0, {
        ...thinking("max"),
      });
    expect(capped(5).exceedsCostCap).toBe(true);
    expect(capped(5).estCostUSD.low).toBeLessThan(5);
    expect(capped(6).exceedsCostCap).toBe(false);
    // Counted at the engine's figures the same panel is nowhere near the cap.
    expect(
      estimateRun([fable, fable], opts({ engine: "blind-jury", costCapUSD: 5 })).exceedsCostCap,
    ).toBe(false);
  });

  describe("time", () => {
    const slow = THINKING_BY_EFFORT.max.seconds;
    const fast = A.secondsPerCall;
    const minutes = (seconds: number) => Math.round((seconds / 60) * 10) / 10;

    it("a thinking call takes the seconds measured at its effort", () => {
      expect(slow).toBeGreaterThan(fast);
      expect(estimateRun([fable], jury, 0, thinking("max")).estMinutes).toBe(minutes(slow));
      expect(estimateRun([fable], jury, 0, thinking("high")).estMinutes).toBe(
        minutes(THINKING_BY_EFFORT.high.seconds),
      );
      expect(estimateRun([fable], jury, 0).estMinutes).toBe(minutes(fast));
    });

    it("a parallel group waits for its slowest call; sequential calls add up", () => {
      const profiles = thinking("max");
      expect(estimateRun([fable, cheap, cheap], jury, 0, profiles).estMinutes).toBe(minutes(slow));
      // Debate, 2 rounds: round 1 at once, round 2 one seat after another.
      const debate = opts({ rounds: 2, earlyStop: false });
      expect(estimateRun([fable, cheap, cheap], debate, 0, profiles).estMinutes).toBe(
        minutes(slow + (slow + fast + fast)),
      );
      // The judge and the claims call come after, one at a time.
      const judged = opts({
        engine: "blind-jury",
        judgeEnabled: true,
        judgeModelId: "fable:claude-fable-5-2",
        extractClaimsEnabled: true,
      });
      expect(estimateRun([cheap, cheap], judged, 0, profiles).estMinutes).toBe(
        minutes(fast + slow + slow),
      );
    });

    it("Red team: the attacker is a seat in turn, the defenders answer at once", () => {
      const red = opts({ engine: "adversarial", rounds: 3 });
      const est = estimateRun([fable, cheap, cheap], red, 0, thinking("max"));
      // Openings, then one attack round (an average seat, then the slowest), then the finals.
      expect(est.estMinutes).toBe(minutes(slow + ((slow + fast + fast) / 3 + slow) + slow));
    });

    it("is unchanged for a panel counted at the engine's figures", () => {
      const red = opts({ engine: "adversarial", rounds: 4 });
      // 1 + 2 + 2 + 1 call-times of 25 s.
      expect(estimateRun([cheap, cheap, cheap], red).estMinutes).toBe(minutes(6 * fast));
    });
  });

  describe("the sweep", () => {
    const options = {
      ...base,
      randomizeOrder: false,
      judgeEnabled: true,
      judgeModelId: "fable:claude-fable-5-2",
    };

    it("passes the profiles to every engine", () => {
      const profiles = thinking("max");
      const sweep = estimateSweep([fable, cheap], options, 200, profiles);
      const flat = estimateSweep([fable, cheap], options, 200);
      expect(sweep.estCostUSD.high).toBeGreaterThan(flat.estCostUSD.high * 10);
      expect(sweep.estCostUSD.low).toBeGreaterThan(flat.estCostUSD.low);
      expect(sweep.estMinutes).toBeGreaterThan(flat.estMinutes);
      expect(flat.modelOutputs).toEqual([]);
    });

    it("lists a model once across the three engines", () => {
      const sweep = estimateSweep([fable, cheap], options, 0, {
        ...thinking("max"),
        "openai:gpt-4o-mini": { outputLimit: A.maxOutputTokens, thinks: false, effort: "high" },
      });
      expect(sweep.modelOutputs.map((m) => m.modelId)).toEqual(["claude-fable-5-2"]);
      expect(sweep.uncountedReasoningModels).toEqual(["gpt-4o-mini"]);
    });

    it("combineEstimates keeps different counts of one model apart", () => {
      const a = estimateRun([fable], jury, 0, thinking("max"));
      const b = estimateRun([fable], jury, 0, thinking("high"));
      expect(combineEstimates([a, b, a]).modelOutputs).toEqual([
        ...a.modelOutputs,
        ...b.modelOutputs,
      ]);
    });
  });
});

describe("formatEstimate", () => {
  const est = (o: Partial<RunEstimate>): RunEstimate => ({
    calls: 12,
    minCalls: 12,
    minRounds: 4,
    maxRounds: 4,
    estCostUSD: { low: 0.4, high: 0.9 },
    estMinutes: 3.2,
    unpricedModels: [],
    exceedsCostCap: false,
    modelOutputs: [],
    uncountedReasoningModels: [],
    ...o,
  });

  it("formats the canonical example", () => {
    expect(formatEstimate(est({}))).toBe("≈ 12 calls · ~$0.40–0.90 · ~3 min");
  });

  it("shows a call range when early stop could end sooner", () => {
    expect(formatEstimate(est({ minCalls: 8, calls: 17 }))).toMatch(/^≈ 8–17 calls · /);
  });

  it("uses the singular for one call and <1 min for short runs", () => {
    expect(formatEstimate(est({ calls: 1, minCalls: 1, estMinutes: 0.4 }))).toBe(
      "≈ 1 call · ~$0.40–0.90 · <1 min",
    );
  });

  it("collapses equal low/high costs", () => {
    expect(formatEstimate(est({ estCostUSD: { low: 0.5, high: 0.504 } }))).toContain("~$0.50 ·");
  });

  it("marks tiny, partial and unknown costs", () => {
    expect(formatEstimate(est({ estCostUSD: { low: 0.001, high: 0.004 } }))).toContain("<$0.01 ·");
    expect(
      formatEstimate(est({ estCostUSD: { low: 0.001, high: 0.004 }, unpricedModels: ["x"] })),
    ).toContain("<$0.01+ ·");
    expect(formatEstimate(est({ unpricedModels: ["x"] }))).toContain("~$0.40–0.90+ ·");
    expect(
      formatEstimate(est({ estCostUSD: { low: 0, high: 0 }, unpricedModels: ["x"] })),
    ).toContain("cost n/a");
  });

  it("round-trips a real estimate", () => {
    const s = formatEstimate(estimateRun([mini, mini, mini], opts({ engine: "blind-jury" })));
    expect(s).toBe("≈ 3 calls · <$0.01 · <1 min");
  });
});
