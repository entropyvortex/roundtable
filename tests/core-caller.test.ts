import { describe, it, expect, vi, beforeEach } from "vitest";

// Contract: the ModelCaller adapter streams through the Vercel AI SDK,
// forwards every chunk to onToken, maps usage (reported, else the chars/4
// heuristic), honours the abort signal, and turns provider failures into
// thrown errors carrying the provider-formatted message. A provider entry's
// effort and output limit apply to every call, and a provider reached
// through Anthropic's API is handed to the Claude caller.

const created: Array<{ baseURL: string; apiKey: string }> = [];
vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: (cfg: { baseURL: string; apiKey: string }) => {
    created.push(cfg);
    const make = (modelId: string) => ({ modelId });
    const p = make as ((m: string) => { modelId: string }) & { chat: typeof make };
    p.chat = make;
    return p;
  },
}));

type Behaviour = {
  chunks?: string[];
  usage?: unknown;
  /** Why the stream ended, as the SDK hands it over: a promise. Left out when undefined. */
  finishReason?: unknown;
  onError?: unknown;
  throwInStream?: unknown;
};
let behaviour: Behaviour = {};
const seen: Array<Record<string, unknown>> = [];

vi.mock("ai", () => ({
  streamText: vi.fn(
    (opts: Record<string, unknown> & { onError?: (e: { error: unknown }) => void }) => {
      seen.push(opts);
      if (behaviour.onError) opts.onError?.({ error: behaviour.onError });
      return {
        textStream: (async function* () {
          for (const c of behaviour.chunks ?? []) yield c;
          if (behaviour.throwInStream) throw behaviour.throwInStream;
        })(),
        ...(behaviour.usage === undefined ? {} : { usage: Promise.resolve(behaviour.usage) }),
        ...(behaviour.finishReason === undefined ? {} : { finishReason: behaviour.finishReason }),
      };
    },
  ),
}));

/** Extra fields on the resolved model, as a provider entry would set them. */
let entry: Record<string, unknown> = {};
vi.mock("@/lib/providers", () => ({
  findResolvedModel: (id: string) =>
    id === "missing:model"
      ? undefined
      : {
          providerId: "p",
          providerName: "Prov",
          modelId: "the-model",
          baseUrl: "https://x/v1",
          apiKey: "k",
          ...entry,
        },
}));

const callClaude = vi.fn();
vi.mock("@/lib/anthropic-caller", () => ({
  callClaude: (...args: unknown[]) => callClaude(...args),
}));

const { createVercelCaller } = await import("@/lib/core-caller");

const req = (over: Record<string, unknown> = {}) => ({
  participantId: "p-1",
  modelId: "display",
  round: 1,
  phase: "initial-analysis" as const,
  system: "SYS",
  user: "USER",
  temperature: 0.4,
  maxOutputTokens: 321,
  ...over,
});

describe("createVercelCaller — ModelCaller over the Vercel AI SDK", () => {
  beforeEach(() => {
    behaviour = {};
    entry = {};
    seen.length = 0;
    created.length = 0;
    callClaude.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("routes by participant id, streams every chunk to onToken and returns the content", async () => {
    behaviour = { chunks: ["Hel", "lo"], usage: { inputTokens: 7, outputTokens: 3 } };
    const route = vi.fn(() => "prov:the-model");
    const tokens: string[] = [];
    const out = await createVercelCaller(route)(req({ onToken: (t: string) => tokens.push(t) }));
    expect(route).toHaveBeenCalledWith("p-1");
    expect(tokens).toEqual(["Hel", "lo"]);
    expect(out).toEqual({
      content: "Hello",
      usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 },
    });
    expect(created).toEqual([{ baseURL: "https://x/v1", apiKey: "k" }]);
    expect(seen[0]).toMatchObject({
      model: { modelId: "the-model" },
      system: "SYS",
      prompt: "USER",
      temperature: 0.4,
      maxOutputTokens: 321,
    });
  });

  it("marks an answer the provider stopped at the output limit, and keeps its text", async () => {
    const usage = { inputTokens: 7, outputTokens: 3 };
    behaviour = { chunks: ["Half a sen"], usage, finishReason: Promise.resolve("length") };
    expect(await createVercelCaller(() => "prov:m")(req())).toEqual({
      content: "Half a sen",
      usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 },
      cutOff: true,
    });
    // An SDK that hands over the reason itself, not a promise of it.
    behaviour = { chunks: ["Half a sen"], usage, finishReason: "length" };
    expect((await createVercelCaller(() => "prov:m")(req())).cutOff).toBe(true);
  });

  it("does not mark an answer that ended any other way, or whose ending is unknown", async () => {
    const usage = { inputTokens: 7, outputTokens: 3 };
    const failed = Promise.reject(new Error("no finish reason"));
    failed.catch(() => undefined);
    const endings: unknown[] = [
      undefined,
      Promise.resolve("stop"),
      Promise.resolve("content-filter"),
      Promise.resolve("other"),
      Promise.resolve(undefined),
      Promise.resolve("LENGTH"),
      failed,
    ];
    for (const finishReason of endings) {
      behaviour = { chunks: ["Whole."], usage, finishReason };
      const out = await createVercelCaller(() => "prov:m")(req());
      expect(out.content).toBe("Whole.");
      expect(out).not.toHaveProperty("cutOff");
    }
  });

  it("accepts legacy promptTokens/completionTokens usage", async () => {
    behaviour = { chunks: ["x"], usage: { promptTokens: 2, completionTokens: 5 } };
    const out = await createVercelCaller(() => "prov:m")(req());
    expect(out.usage).toEqual({ inputTokens: 2, outputTokens: 5, totalTokens: 7 });
  });

  it("counts reasoning a provider reports outside its completion tokens", async () => {
    // One live xAI call: 448 completion tokens, 1,265 reasoning tokens billed
    // as output on top of them, total 3,221.
    const raw = { prompt_tokens: 1508, completion_tokens: 448, total_tokens: 3221 };
    behaviour = { chunks: ["x"], usage: { inputTokens: 1508, outputTokens: 448, raw } };
    const out = await createVercelCaller(() => "prov:m")(req());
    expect(out.usage).toEqual({ inputTokens: 1508, outputTokens: 1713, totalTokens: 3221 });
  });

  it("leaves usage alone when reasoning is already inside the completion tokens", async () => {
    const raw = { prompt_tokens: 100, completion_tokens: 900, total_tokens: 1000 };
    behaviour = { chunks: ["x"], usage: { inputTokens: 100, outputTokens: 900, raw } };
    expect((await createVercelCaller(() => "prov:m")(req())).usage).toEqual({
      inputTokens: 100,
      outputTokens: 900,
      totalTokens: 1000,
    });
    // A record without both totals says nothing.
    behaviour = { chunks: ["x"], usage: { inputTokens: 100, outputTokens: 900, raw: {} } };
    expect((await createVercelCaller(() => "prov:m")(req())).usage?.outputTokens).toBe(900);
  });

  it("estimates usage at chars/4 when the SDK reports none", async () => {
    behaviour = { chunks: ["12345678"] };
    const out = await createVercelCaller(() => "prov:m")(req({ system: "abcd", user: "efgh" }));
    expect(out.usage).toEqual({ inputTokens: 2, outputTokens: 2, totalTokens: 4 });
  });

  it("passes the abort signal to the SDK and rethrows AbortError", async () => {
    const ac = new AbortController();
    behaviour = { chunks: ["a", "b"] };
    const caller = createVercelCaller(() => "prov:m");
    const p = caller(req({ signal: ac.signal, onToken: () => ac.abort() }));
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(seen[0]!.abortSignal).toBe(ac.signal);
  });

  it("throws the provider-formatted message for onError-reported and in-stream failures", async () => {
    behaviour = { onError: Object.assign(new Error("Not Found"), { statusCode: 404 }) };
    await expect(createVercelCaller(() => "prov:m")(req())).rejects.toThrow("Not Found — HTTP 404");
    behaviour = { chunks: ["part"], throwInStream: new Error("socket hang up") };
    await expect(createVercelCaller(() => "prov:m")(req())).rejects.toThrow("socket hang up");
  });

  it("sends no reasoning effort unless the provider entry sets one", async () => {
    behaviour = { chunks: ["x"] };
    await createVercelCaller(() => "prov:m")(req());
    expect(seen[0]).not.toHaveProperty("providerOptions");

    entry = { effort: "xhigh" };
    await createVercelCaller(() => "prov:m")(req());
    expect(seen[1]!.providerOptions).toEqual({ openai: { reasoningEffort: "xhigh" } });
  });

  it("refuses an effort the SDK would not send, before calling anything", async () => {
    entry = { effort: "max" };
    await expect(createVercelCaller(() => "prov:m")(req())).rejects.toThrow(
      'effort "max" cannot be sent to an OpenAI-compatible provider: use none, minimal, low, medium, high, xhigh',
    );
    expect(seen).toHaveLength(0);
  });

  it("uses the provider entry's output limit in place of the engine's", async () => {
    behaviour = { chunks: ["x"] };
    entry = { maxOutputTokens: 9000 };
    await createVercelCaller(() => "prov:m")(req());
    expect(seen[0]!.maxOutputTokens).toBe(9000);
  });

  it("hands a provider reached through Anthropic's API to the Claude caller", async () => {
    entry = { api: "anthropic", baseUrl: "https://api.anthropic.com/v1", effort: "max" };
    const answer = {
      content: "From Claude",
      usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
    };
    callClaude.mockResolvedValue(answer);
    const request = req();
    expect(await createVercelCaller(() => "prov:m")(request)).toEqual(answer);
    expect(callClaude).toHaveBeenCalledWith(expect.objectContaining(entry), request);
    // Nothing goes to the OpenAI-compatible endpoint, a temperature least of all.
    expect(seen).toHaveLength(0);
    expect(created).toHaveLength(0);

    callClaude.mockRejectedValue(new Error("The model declined to answer (cyber)"));
    await expect(createVercelCaller(() => "prov:m")(req())).rejects.toThrow(
      /^The model declined to answer \(cyber\)$/,
    );
    callClaude.mockRejectedValue(new DOMException("Aborted", "AbortError"));
    await expect(createVercelCaller(() => "prov:m")(req())).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("throws when the model cannot be resolved", async () => {
    await expect(createVercelCaller(() => "missing:model")(req())).rejects.toThrow(
      "Model not available: missing:model",
    );
    await expect(createVercelCaller(() => undefined)(req())).rejects.toThrow(
      "Model not available: display",
    );
  });
});
