import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ResolvedModel } from "@/lib/types";

// Contract: a Claude model is called through Anthropic's Messages API with
// only the fields the model accepts (read from the Models API), never with a
// temperature, with room for thinking under the output limit, and a refusal
// or an answer lost to the limit is an error, not an answer.

const sdk = vi.hoisted(() => {
  class APIError extends Error {
    constructor(
      readonly status: number | undefined,
      readonly apiMessage: string | null,
      message: string,
    ) {
      super(message);
    }
  }
  class APIUserAbortError extends APIError {
    constructor() {
      super(undefined, null, "Request was aborted.");
    }
  }
  const state = {
    clients: [] as Array<Record<string, unknown>>,
    retrieved: [] as string[],
    retrieve: (async () => ({})) as (id: string) => Promise<unknown>,
    streams: [] as Array<{ params: Record<string, unknown>; options: unknown }>,
    events: [] as unknown[],
    final: {} as Record<string, unknown>,
    throwInStream: null as unknown,
  };
  class Anthropic {
    static APIError = APIError;
    static APIUserAbortError = APIUserAbortError;
    models = {
      retrieve: (id: string) => {
        state.retrieved.push(id);
        return state.retrieve(id);
      },
    };
    messages = {
      stream: (params: Record<string, unknown>, options: unknown) => {
        state.streams.push({ params, options });
        return {
          async *[Symbol.asyncIterator]() {
            for (const event of state.events) yield event;
            if (state.throwInStream) throw state.throwInStream;
          },
          finalMessage: async () => state.final,
        };
      },
    };
    constructor(options: Record<string, unknown>) {
      state.clients.push(options);
    }
  }
  return { state, Anthropic, APIError, APIUserAbortError };
});

vi.mock("@anthropic-ai/sdk", () => ({ default: sdk.Anthropic }));

const {
  CLAUDE_THINKING_MAX_TOKENS,
  anthropicBaseUrl,
  buildClaudeRequest,
  callClaude,
  claudeModelFacts,
  claudeOutputLimit,
  claudeThinks,
  factsFromListing,
  forgetClaudeModelFacts,
  toModelFacts,
} = await import("@/lib/anthropic-caller");

// ── Models API records, as the API returned them on 2026-12-26 ──

const yes = { supported: true };
const no = { supported: false };
const info = (
  id: string,
  maxTokens: number,
  adaptive: boolean,
  effort: Record<string, { supported: boolean } | boolean | null>,
) =>
  ({
    id,
    max_tokens: maxTokens,
    capabilities: {
      effort,
      thinking: { supported: true, types: { adaptive: adaptive ? yes : no, enabled: no } },
    },
  }) as unknown as Parameters<typeof toModelFacts>[0];

const FABLE = info("claude-fable-5-2", 128_000, true, {
  supported: true,
  low: yes,
  medium: yes,
  high: yes,
  xhigh: yes,
  max: yes,
});
const OPUS_4_6 = info("claude-opus-4-6", 128_000, true, {
  supported: true,
  low: yes,
  medium: yes,
  high: yes,
  xhigh: no,
  max: yes,
});
const OPUS_4_5 = info("claude-opus-4-5-20251101", 64_000, false, {
  supported: true,
  low: yes,
  medium: yes,
  high: yes,
  xhigh: no,
  max: no,
});
const HAIKU_4_5 = info("claude-haiku-4-5-20251001", 64_000, false, {
  supported: false,
  low: no,
  medium: no,
  high: no,
  xhigh: no,
  max: no,
});

const model = (over: Partial<ResolvedModel> = {}): ResolvedModel => ({
  providerId: "claude",
  providerName: "Claude",
  modelId: "claude-fable-5-2",
  baseUrl: "https://api.anthropic.com/v1",
  apiKey: "test-key",
  api: "anthropic",
  ...over,
});

const CALL = { system: "SYS", user: "USER", maxOutputTokens: 1500 };

const text = (t: string) => ({
  type: "content_block_delta",
  delta: { type: "text_delta", text: t },
});
const thinking = { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "" } };
const final = (over: Record<string, unknown> = {}) => ({
  stop_reason: "end_turn",
  stop_details: null,
  usage: { input_tokens: 400, output_tokens: 9000 },
  ...over,
});

const req = (over: Record<string, unknown> = {}) => ({
  participantId: "p-1",
  modelId: "display",
  round: 1,
  phase: "initial-analysis" as const,
  temperature: 0.7,
  ...CALL,
  ...over,
});

beforeEach(() => {
  forgetClaudeModelFacts();
  sdk.state.clients.length = 0;
  sdk.state.retrieved.length = 0;
  sdk.state.streams.length = 0;
  sdk.state.retrieve = async () => FABLE;
  sdk.state.events = [text("An "), thinking, text("answer.")];
  sdk.state.final = final();
  sdk.state.throwInStream = null;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("anthropicBaseUrl", () => {
  it("drops the /v1 a provider entry carries for the OpenAI-compatible endpoint", () => {
    expect(anthropicBaseUrl("https://api.anthropic.com/v1")).toBe("https://api.anthropic.com");
    expect(anthropicBaseUrl("https://api.anthropic.com/v1/")).toBe("https://api.anthropic.com");
    expect(anthropicBaseUrl("https://api.anthropic.com")).toBe("https://api.anthropic.com");
  });
});

describe("claudeOutputLimit: one rule for the call and for the estimate", () => {
  const thinks = toModelFacts(FABLE);
  const plain = toModelFacts(HAIKU_4_5);

  it("a model that thinks gets room for thinking and the answer; one that does not, the engine's limit", () => {
    expect(claudeOutputLimit({}, thinks, 1500)).toBe(CLAUDE_THINKING_MAX_TOKENS);
    expect(claudeOutputLimit({}, plain, 1500)).toBe(1500);
    expect(claudeOutputLimit({}, plain, 2000)).toBe(2000);
    expect(claudeThinks(thinks)).toBe(true);
    expect(claudeThinks(plain)).toBe(false);
  });

  it("not knowing the model is treated as thinking", () => {
    expect(claudeThinks(null)).toBe(true);
    expect(claudeOutputLimit({}, null, 1500)).toBe(CLAUDE_THINKING_MAX_TOKENS);
  });

  it("the provider entry's limit replaces both, up to the model's own maximum", () => {
    expect(claudeOutputLimit({ maxOutputTokens: 8000 }, thinks, 1500)).toBe(8000);
    expect(claudeOutputLimit({ maxOutputTokens: 8000 }, plain, 1500)).toBe(8000);
    expect(claudeOutputLimit({ maxOutputTokens: 500_000 }, thinks, 1500)).toBe(128_000);
    expect(claudeOutputLimit({ maxOutputTokens: 500_000 }, plain, 1500)).toBe(64_000);
    // Unknown model: nothing to cap it with.
    expect(claudeOutputLimit({ maxOutputTokens: 500_000 }, null, 1500)).toBe(500_000);
  });

  it("is what a request is built with", () => {
    for (const facts of [thinks, plain, null]) {
      for (const maxOutputTokens of [undefined, 900, 8000, 500_000]) {
        const m = model({ maxOutputTokens });
        expect(buildClaudeRequest(m, facts, CALL).max_tokens).toBe(
          claudeOutputLimit(m, facts, CALL.maxOutputTokens),
        );
      }
    }
  });
});

describe("factsFromListing", () => {
  it("reads an entry of the Models API list like a single lookup", () => {
    expect(factsFromListing(FABLE)).toEqual(toModelFacts(FABLE));
    expect(factsFromListing(HAIKU_4_5)).toEqual(toModelFacts(HAIKU_4_5));
  });

  it("is null for an entry that says nothing, or nothing readable, about the model", () => {
    expect(factsFromListing({ id: "claude-x", type: "model" })).toBeNull();
    expect(factsFromListing({ id: "claude-x", capabilities: null })).toBeNull();
    expect(factsFromListing({ id: "claude-x", capabilities: { effort: null } })).toBeNull();
    expect(factsFromListing(null)).toBeNull();
    expect(factsFromListing("claude-x")).toBeNull();
  });
});

describe("claudeModelFacts", () => {
  it("is the caller's own lookup: asked once, and the first call asks nothing more", async () => {
    expect(await claudeModelFacts(model())).toEqual(toModelFacts(FABLE));
    expect(await claudeModelFacts(model())).toEqual(toModelFacts(FABLE));
    await callClaude(model(), req());
    expect(sdk.state.retrieved).toEqual(["claude-fable-5-2"]);
  });

  it("does not wait long and does not retry: the model list is waiting on it", async () => {
    await claudeModelFacts(model());
    expect(sdk.state.clients[0]).toMatchObject({
      apiKey: "test-key",
      baseURL: "https://api.anthropic.com",
      timeout: 10_000,
      maxRetries: 0,
    });
  });

  it("is null when the lookup fails, and asks again next time", async () => {
    sdk.state.retrieve = async () => {
      throw new Error("no route to host");
    };
    expect(await claudeModelFacts(model())).toBeNull();
    sdk.state.retrieve = async () => FABLE;
    expect(await claudeModelFacts(model())).toEqual(toModelFacts(FABLE));
    expect(sdk.state.retrieved).toHaveLength(2);
  });

  it("an answer that cannot be read is a failed lookup, not a failed call", async () => {
    // A record whose capabilities lack the thinking entry.
    sdk.state.retrieve = async () => ({ id: "claude-fable-5-2", capabilities: { effort: null } });
    expect(await claudeModelFacts(model())).toBeNull();
    const res = await callClaude(model(), req());
    expect(res.content).toBe("An answer.");
    // Sent as an unknown model: room for thinking, no thinking field.
    expect(sdk.state.streams[0].params.max_tokens).toBe(CLAUDE_THINKING_MAX_TOKENS);
    expect(sdk.state.streams[0].params).not.toHaveProperty("thinking");
    // Not kept: the next call asks again.
    sdk.state.retrieve = async () => FABLE;
    await callClaude(model(), req());
    expect(sdk.state.streams[1].params.thinking).toEqual({ type: "adaptive" });
  });
});

describe("toModelFacts", () => {
  it("reads the limit, adaptive thinking and the effort levels a model takes", () => {
    expect(toModelFacts(FABLE)).toEqual({
      maxTokens: 128_000,
      adaptiveThinking: true,
      efforts: ["low", "medium", "high", "xhigh", "max"],
    });
    expect(toModelFacts(OPUS_4_6).efforts).toEqual(["low", "medium", "high", "max"]);
    expect(toModelFacts(OPUS_4_5)).toEqual({
      maxTokens: 64_000,
      adaptiveThinking: false,
      efforts: ["low", "medium", "high"],
    });
  });

  it("reads a model that takes no effort setting, and a record with no capabilities", () => {
    expect(toModelFacts(HAIKU_4_5)).toEqual({
      maxTokens: 64_000,
      adaptiveThinking: false,
      efforts: [],
    });
    const bare = { id: "x", max_tokens: null, capabilities: null };
    expect(toModelFacts(bare as unknown as Parameters<typeof toModelFacts>[0])).toEqual({
      maxTokens: null,
      adaptiveThinking: false,
      efforts: [],
    });
  });
});

describe("buildClaudeRequest", () => {
  const fable = toModelFacts(FABLE);
  const haiku45 = toModelFacts(HAIKU_4_5);

  it("sends a thinking model adaptive thinking, room to think and no temperature", () => {
    expect(buildClaudeRequest(model(), fable, CALL)).toEqual({
      model: "claude-fable-5-2",
      max_tokens: CLAUDE_THINKING_MAX_TOKENS,
      system: "SYS",
      messages: [{ role: "user", content: "USER" }],
      thinking: { type: "adaptive" },
    });
  });

  it("sends the provider's effort only when one is set", () => {
    expect(buildClaudeRequest(model(), fable, CALL)).not.toHaveProperty("output_config");
    expect(buildClaudeRequest(model({ effort: "max" }), fable, CALL).output_config).toEqual({
      effort: "max",
    });
  });

  it("uses the provider's output limit, never above the model's own", () => {
    expect(buildClaudeRequest(model({ maxOutputTokens: 20_000 }), fable, CALL).max_tokens).toBe(
      20_000,
    );
    expect(buildClaudeRequest(model({ maxOutputTokens: 500_000 }), fable, CALL).max_tokens).toBe(
      128_000,
    );
    // An older model's ceiling is lower than the default.
    const small = { ...fable, maxTokens: 32_000 };
    expect(buildClaudeRequest(model(), small, CALL).max_tokens).toBe(32_000);
  });

  it("sends a model without adaptive thinking what it was sent before: the engine's limit, no thinking", () => {
    const m = model({ modelId: "claude-haiku-4-5-20251001" });
    expect(buildClaudeRequest(m, haiku45, CALL)).toEqual({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 1500,
      system: "SYS",
      messages: [{ role: "user", content: "USER" }],
    });
  });

  it("refuses an effort the model does not take, naming what it does take", () => {
    const opus45 = toModelFacts(OPUS_4_5);
    const m = model({ modelId: "claude-opus-4-5-20251101", effort: "max" });
    expect(() => buildClaudeRequest(m, opus45, CALL)).toThrow(
      'claude-opus-4-5-20251101 does not support effort "max": it takes low, medium, high',
    );
    const h = model({ modelId: "claude-haiku-4-5-20251001", effort: "low" });
    expect(() => buildClaudeRequest(h, haiku45, CALL)).toThrow(
      'claude-haiku-4-5-20251001 takes no effort setting: remove "effort" from its provider entry',
    );
  });

  it("refuses an effort that is not a Claude level, whatever the model", () => {
    for (const facts of [fable, null]) {
      expect(() => buildClaudeRequest(model({ effort: "minimal" }), facts, CALL)).toThrow(
        'effort "minimal" is not a Claude effort level: use low, medium, high, xhigh, max',
      );
    }
  });

  it("sends nothing model-specific when the model's facts could not be read", () => {
    expect(buildClaudeRequest(model({ effort: "high" }), null, CALL)).toEqual({
      model: "claude-fable-5-2",
      // Room to think all the same: a current model thinks unasked.
      max_tokens: CLAUDE_THINKING_MAX_TOKENS,
      system: "SYS",
      messages: [{ role: "user", content: "USER" }],
      output_config: { effort: "high" },
    });
  });

  it("leaves out an empty system prompt", () => {
    expect(buildClaudeRequest(model(), fable, { ...CALL, system: "" })).not.toHaveProperty(
      "system",
    );
  });
});

describe("callClaude", () => {
  it("streams the answer's text, skips thinking and returns the provider's usage", async () => {
    const tokens: string[] = [];
    const signal = new AbortController().signal;
    const out = await callClaude(model(), req({ onToken: (t: string) => tokens.push(t), signal }));

    expect(tokens).toEqual(["An ", "answer."]);
    expect(out).toEqual({
      content: "An answer.",
      // Output tokens include the thinking: 9,000 for a ten-character answer.
      usage: { inputTokens: 400, outputTokens: 9000, totalTokens: 9400 },
    });
    expect(sdk.state.clients[0]).toMatchObject({
      apiKey: "test-key",
      baseURL: "https://api.anthropic.com",
    });
    expect(sdk.state.streams).toHaveLength(1);
    expect(sdk.state.streams[0].params).not.toHaveProperty("temperature");
    expect(sdk.state.streams[0].params.thinking).toEqual({ type: "adaptive" });
    expect(sdk.state.streams[0].options).toEqual({ signal });
  });

  it("counts cached input as input", async () => {
    sdk.state.final = final({
      usage: {
        input_tokens: 100,
        cache_read_input_tokens: 250,
        cache_creation_input_tokens: 50,
        output_tokens: 10,
      },
    });
    expect((await callClaude(model(), req())).usage).toEqual({
      inputTokens: 400,
      outputTokens: 10,
      totalTokens: 410,
    });
  });

  it("asks what a model supports once, and again after a lookup that failed", async () => {
    await callClaude(model(), req());
    await callClaude(model(), req());
    await callClaude(model({ modelId: "claude-opus-5-6" }), req());
    expect(sdk.state.retrieved).toEqual(["claude-fable-5-2", "claude-opus-5-6"]);

    forgetClaudeModelFacts();
    sdk.state.retrieved.length = 0;
    sdk.state.retrieve = async () => {
      throw new Error("network down");
    };
    await callClaude(model(), req());
    // No facts: the call still goes out, without the thinking field.
    expect(sdk.state.streams.at(-1)?.params).not.toHaveProperty("thinking");
    sdk.state.retrieve = async () => FABLE;
    await callClaude(model(), req());
    expect(sdk.state.retrieved).toEqual(["claude-fable-5-2", "claude-fable-5-2"]);
    expect(sdk.state.streams.at(-1)?.params.thinking).toEqual({ type: "adaptive" });
  });

  it("does not call the model with an effort it does not take", async () => {
    sdk.state.retrieve = async () => HAIKU_4_5;
    const m = model({ modelId: "claude-haiku-4-5-20251001", effort: "high" });
    await expect(callClaude(m, req())).rejects.toThrow("takes no effort setting");
    expect(sdk.state.streams).toHaveLength(0);
  });

  it("reports a refusal as an error, never as the answer", async () => {
    sdk.state.events = [text("Partial")];
    sdk.state.final = final({ stop_reason: "refusal", stop_details: { category: "cyber" } });
    await expect(callClaude(model(), req())).rejects.toThrow(
      "The model declined to answer (cyber)",
    );
    sdk.state.final = final({ stop_reason: "refusal", stop_details: null });
    await expect(callClaude(model(), req())).rejects.toThrow(/^The model declined to answer$/);
  });

  it("reports a limit used up by thinking, and keeps an answer the limit cut short", async () => {
    sdk.state.events = [thinking];
    sdk.state.final = final({ stop_reason: "max_tokens" });
    await expect(callClaude(model({ maxOutputTokens: 2000 }), req())).rejects.toThrow(
      'The 2000-token output limit was used up before the answer began. Thinking counts against it: raise "maxOutputTokens" or lower "effort" for this provider',
    );

    // The limit was reached after the answer began: its text is kept, and marked as cut.
    sdk.state.events = [text("Half an ans")];
    const cut = await callClaude(model(), req());
    expect(cut.content).toBe("Half an ans");
    expect(cut.cutOff).toBe(true);

    sdk.state.final = final({ stop_reason: "end_turn" });
    expect(await callClaude(model(), req())).not.toHaveProperty("cutOff");
  });

  it("gives the provider's own message and status for an API error", async () => {
    sdk.state.throwInStream = new sdk.APIError(
      400,
      "`temperature` is deprecated for this model.",
      '400 {"type":"error","error":{"type":"invalid_request_error"}}',
    );
    await expect(callClaude(model(), req())).rejects.toThrow(
      /^`temperature` is deprecated for this model\. — HTTP 400$/,
    );
    sdk.state.throwInStream = new sdk.APIError(undefined, null, "Connection error.");
    await expect(callClaude(model(), req())).rejects.toThrow(/^Connection error\.$/);
  });

  it("rethrows a stop as an AbortError", async () => {
    sdk.state.throwInStream = new sdk.APIUserAbortError();
    await expect(callClaude(model(), req())).rejects.toMatchObject({ name: "AbortError" });

    const controller = new AbortController();
    controller.abort();
    sdk.state.throwInStream = new Error("socket closed");
    await expect(callClaude(model(), req({ signal: controller.signal }))).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});
