import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  getModelPricing,
  estimateCost,
  addUsage,
  estimateUsageFromText,
  ZERO_USAGE,
  PRICING_TABLE,
  ZERO_PRICING,
} from "@/lib/pricing";

describe("pricing", () => {
  it("returns ZERO_PRICING for unknown models", () => {
    expect(getModelPricing("some-random-model-xyz")).toEqual(ZERO_PRICING);
  });

  it("matches a simple model by inclusion", () => {
    expect(getModelPricing("gpt-4o").output).toBe(PRICING_TABLE["gpt-4o"].output);
  });

  it("prefers the longest matching prefix", () => {
    // gpt-4o-mini should win over gpt-4o for `gpt-4o-mini-2024`
    const price = getModelPricing("gpt-4o-mini-2024-07-18");
    expect(price).toEqual(PRICING_TABLE["gpt-4o-mini"]);
  });

  it("resolves dated claude variants", () => {
    expect(getModelPricing("claude-sonnet-4-20250514")).toEqual(PRICING_TABLE["claude-sonnet-4"]);
  });

  it("prices a newer model by its own key, not by the family's older one", () => {
    // Each pair shares a prefix that used to decide the price for both.
    expect(getModelPricing("claude-haiku-5-5")).toEqual({ input: 0.1, output: 0.5 });
    expect(getModelPricing("claude-haiku-4-5-20251001")).toEqual({ input: 1, output: 5 });
    expect(getModelPricing("claude-opus-4-8")).toEqual({ input: 5, output: 25 });
    expect(getModelPricing("claude-opus-4-1-20250805")).toEqual(PRICING_TABLE["claude-opus-4"]);
    expect(getModelPricing("claude-opus-5-6")).toEqual({ input: 4, output: 20 });
    expect(getModelPricing("claude-opus-5")).toEqual({ input: 5, output: 25 });
    expect(getModelPricing("claude-sonnet-5-6")).toEqual({ input: 2, output: 10 });
    expect(getModelPricing("claude-sonnet-4-6")).toEqual({ input: 3, output: 15 });
    expect(getModelPricing("grok-4.7")).toEqual({ input: 2, output: 6 });
    expect(getModelPricing("grok-4.20-0309-reasoning")).toEqual({ input: 1.25, output: 2.5 });
    expect(getModelPricing("grok-4-0709")).toEqual(PRICING_TABLE["grok-4"]);
  });

  it("prices the Fable and Mythos models, the current one apart from the earlier ones", () => {
    expect(getModelPricing("claude-fable-5-2")).toEqual({ input: 8, output: 40 });
    expect(getModelPricing("claude-fable-5-1")).toEqual({ input: 10, output: 50 });
    expect(getModelPricing("claude-fable-5")).toEqual({ input: 10, output: 50 });
    expect(getModelPricing("claude-mythos-5-2")).toEqual({ input: 8, output: 40 });
    // 40,000 output tokens of thinking on one call: about $1.60, not $0.
    expect(estimateCost("claude-fable-5-2", 10_000, 40_000)).toBeCloseTo(1.68);
  });

  it("has a price for every model the example configuration lists", () => {
    const line = readFileSync(".env.example", "utf8")
      .split("\n")
      .find((l) => l.startsWith("AI_PROVIDERS="));
    const providers = JSON.parse(line!.slice("AI_PROVIDERS=".length).replace(/^'|'$/g, "")) as {
      models: string[];
    }[];
    const models = providers.flatMap((p) => p.models);
    expect(models.length).toBeGreaterThan(0);
    for (const id of models) {
      expect(getModelPricing(id), `${id} has no price`).not.toEqual(ZERO_PRICING);
    }
  });

  it("estimateCost scales with tokens", () => {
    const cost = estimateCost("gpt-4o", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(PRICING_TABLE["gpt-4o"].input + PRICING_TABLE["gpt-4o"].output);
  });

  it("estimateCost returns 0 for unknown models", () => {
    expect(estimateCost("zzz", 1000, 1000)).toBe(0);
  });

  it("addUsage is associative-ish and non-mutating", () => {
    const a = { inputTokens: 1, outputTokens: 2, totalTokens: 3, estimatedCostUSD: 0.001 };
    const b = { inputTokens: 4, outputTokens: 5, totalTokens: 9, estimatedCostUSD: 0.002 };
    const sum = addUsage(a, b);
    expect(sum).toEqual({
      inputTokens: 5,
      outputTokens: 7,
      totalTokens: 12,
      estimatedCostUSD: 0.003,
    });
    // Originals untouched
    expect(a.inputTokens).toBe(1);
  });

  it("estimateUsageFromText uses a 4-chars-per-token heuristic", () => {
    const usage = estimateUsageFromText("gpt-4o", "1234", "1234567890123456"); // 4 in, 16 out
    expect(usage.inputTokens).toBe(1);
    expect(usage.outputTokens).toBe(4);
    expect(usage.totalTokens).toBe(5);
  });

  it("ZERO_USAGE is well-defined", () => {
    expect(ZERO_USAGE.totalTokens).toBe(0);
  });
});
