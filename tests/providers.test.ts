import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ClaudeModelFacts } from "@/lib/anthropic-caller";
import type { ResolvedModel } from "@/lib/types";

// The lookup a Claude model's caller makes before a first call. Mocked: no
// test here reaches Anthropic.
const lookup = vi.hoisted(() => ({
  facts: vi.fn<(model: { modelId: string }) => Promise<unknown>>(),
}));
vi.mock("@/lib/anthropic-caller", async (original) => ({
  ...(await original<typeof import("@/lib/anthropic-caller")>()),
  claudeModelFacts: lookup.facts,
}));

const {
  callSettings,
  getResolvedModels,
  getResolvedModelsAsync,
  getModelCatalogAsync,
  findResolvedModel,
  xaiDefaultEffort,
} = await import("@/lib/providers");
const { CLAUDE_THINKING_MAX_TOKENS, buildClaudeRequest } = await import("@/lib/anthropic-caller");
const { ENGINE_MAX_OUTPUT_TOKENS } = await import("@/lib/limits");

const PROVIDERS_JSON = JSON.stringify([
  {
    id: "grok",
    name: "Grok",
    baseUrl: "https://api.x.ai/v1",
    apiKey: "env:GROK_API_KEY",
    models: ["grok-3"],
  },
  {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "literal-key-123",
    models: ["gpt-4o"],
  },
]);

describe("providers", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    lookup.facts.mockReset().mockResolvedValue(null);
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe("getResolvedModels (sync)", () => {
    it("returns empty when AI_PROVIDERS not set", () => {
      delete process.env.AI_PROVIDERS;
      expect(getResolvedModels()).toEqual([]);
    });

    it("returns empty when AI_PROVIDERS is invalid JSON", () => {
      process.env.AI_PROVIDERS = "not-json";
      expect(getResolvedModels()).toEqual([]);
    });

    it("returns empty when AI_PROVIDERS is not an array", () => {
      process.env.AI_PROVIDERS = '{"not": "array"}';
      expect(getResolvedModels()).toEqual([]);
    });

    it("resolves env: API key references", () => {
      process.env.AI_PROVIDERS = PROVIDERS_JSON;
      process.env.GROK_API_KEY = "resolved-key";
      const models = getResolvedModels();
      const grok = models.find((m) => m.providerId === "grok");
      expect(grok?.apiKey).toBe("resolved-key");
    });

    it("uses literal API keys directly", () => {
      process.env.AI_PROVIDERS = PROVIDERS_JSON;
      process.env.GROK_API_KEY = "key";
      const models = getResolvedModels();
      const openai = models.find((m) => m.providerId === "openai");
      expect(openai?.apiKey).toBe("literal-key-123");
    });

    it("skips providers with missing API keys", () => {
      process.env.AI_PROVIDERS = PROVIDERS_JSON;
      // GROK_API_KEY not set
      const models = getResolvedModels();
      expect(models.every((m) => m.providerId !== "grok")).toBe(true);
      expect(models.some((m) => m.providerId === "openai")).toBe(true);
    });

    it("handles providers with no models field", () => {
      process.env.AI_PROVIDERS = JSON.stringify([
        { id: "x", name: "X", baseUrl: "http://x", apiKey: "key" },
      ]);
      expect(getResolvedModels()).toEqual([]);
    });
  });

  describe("getResolvedModelsAsync", () => {
    it("in strict mode only returns listed models", async () => {
      process.env.AI_PROVIDERS = PROVIDERS_JSON;
      process.env.GROK_API_KEY = "key";
      process.env.STRICT_MODELS = "true";

      const models = await getResolvedModelsAsync();
      expect(models).toHaveLength(2);
      expect(models.every((m) => m.preferred)).toBe(true);
    });

    it("in default mode fetches from API and merges with preferred", async () => {
      process.env.AI_PROVIDERS = JSON.stringify([
        {
          id: "test",
          name: "Test",
          baseUrl: "https://test.com/v1",
          apiKey: "key",
          models: ["preferred-model"],
        },
      ]);
      delete process.env.STRICT_MODELS;

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            data: [
              { id: "preferred-model" },
              { id: "other-model" },
              { id: "text-embedding-ada-002" }, // should be filtered
            ],
          }),
      });
      vi.stubGlobal("fetch", mockFetch);

      const models = await getResolvedModelsAsync();
      expect(models).toHaveLength(2); // preferred + other (embedding filtered)
      expect(models[0].modelId).toBe("preferred-model");
      expect(models[0].preferred).toBe(true);
      expect(models[1].modelId).toBe("other-model");
      expect(models[1].preferred).toBe(false);
    });

    it("handles fetch failure gracefully, still returns preferred", async () => {
      process.env.AI_PROVIDERS = JSON.stringify([
        {
          id: "test",
          name: "Test",
          baseUrl: "https://test.com/v1",
          apiKey: "key",
          models: ["fallback-model"],
        },
      ]);
      delete process.env.STRICT_MODELS;

      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network error")));

      const models = await getResolvedModelsAsync();
      expect(models).toHaveLength(1);
      expect(models[0].modelId).toBe("fallback-model");
      expect(models[0].preferred).toBe(true);
    });

    it("handles non-ok HTTP response", async () => {
      process.env.AI_PROVIDERS = JSON.stringify([
        { id: "test", name: "Test", baseUrl: "https://test.com/v1", apiKey: "key", models: ["m1"] },
      ]);
      delete process.env.STRICT_MODELS;

      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401 }));

      const models = await getResolvedModelsAsync();
      expect(models).toHaveLength(1); // just the preferred one
    });

    it("filters non-chat models by pattern", async () => {
      process.env.AI_PROVIDERS = JSON.stringify([
        { id: "test", name: "Test", baseUrl: "https://test.com/v1", apiKey: "key" },
      ]);
      delete process.env.STRICT_MODELS;

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: () =>
            Promise.resolve({
              data: [
                { id: "gpt-4o" },
                { id: "dall-e-3" },
                { id: "tts-1" },
                { id: "whisper-1" },
                { id: "text-embedding-3-large" },
                { id: "grok-4.20-multi-agent-0309" },
                { id: "claude-sonnet-4" },
                { id: "grok-imagine-image" },
                { id: "babbage-002" },
              ],
            }),
        }),
      );

      const models = await getResolvedModelsAsync();
      const ids = models.map((m) => m.modelId);
      expect(ids).toContain("gpt-4o");
      expect(ids).toContain("claude-sonnet-4");
      expect(ids).not.toContain("dall-e-3");
      expect(ids).not.toContain("tts-1");
      expect(ids).not.toContain("whisper-1");
      expect(ids).not.toContain("text-embedding-3-large");
      expect(ids).not.toContain("grok-4.20-multi-agent-0309");
      expect(ids).not.toContain("grok-imagine-image");
      expect(ids).not.toContain("babbage-002");
    });

    it("uses Anthropic headers for anthropic.com URLs", async () => {
      process.env.AI_PROVIDERS = JSON.stringify([
        {
          id: "claude",
          name: "Claude",
          baseUrl: "https://api.anthropic.com/v1",
          apiKey: "sk-ant-key",
        },
      ]);
      delete process.env.STRICT_MODELS;

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ data: [{ id: "claude-sonnet-4", type: "model" }] }),
      });
      vi.stubGlobal("fetch", mockFetch);

      await getResolvedModelsAsync();

      const callHeaders = mockFetch.mock.calls[0][1].headers;
      expect(callHeaders["x-api-key"]).toBe("sk-ant-key");
      expect(callHeaders["anthropic-version"]).toBe("2023-06-01");
      expect(callHeaders["Authorization"]).toBeUndefined();
    });

    it("does not treat substring or lookalike hosts as Anthropic", async () => {
      process.env.AI_PROVIDERS = JSON.stringify([
        {
          id: "evil",
          name: "Evil",
          baseUrl: "https://evil.example/?next=anthropic.com",
          apiKey: "sk-key",
        },
      ]);
      delete process.env.STRICT_MODELS;

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ data: [{ id: "gpt-4o" }] }),
      });
      vi.stubGlobal("fetch", mockFetch);

      await getResolvedModelsAsync();

      const callHeaders = mockFetch.mock.calls[0][1].headers;
      expect(callHeaders["Authorization"]).toBe("Bearer sk-key");
      expect(callHeaders["x-api-key"]).toBeUndefined();
    });

    it("uses Bearer auth for non-Anthropic URLs", async () => {
      process.env.AI_PROVIDERS = JSON.stringify([
        { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", apiKey: "sk-key" },
      ]);
      delete process.env.STRICT_MODELS;

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ data: [{ id: "gpt-4o" }] }),
      });
      vi.stubGlobal("fetch", mockFetch);

      await getResolvedModelsAsync();

      const callHeaders = mockFetch.mock.calls[0][1].headers;
      expect(callHeaders["Authorization"]).toBe("Bearer sk-key");
      expect(callHeaders["x-api-key"]).toBeUndefined();
    });
  });

  describe("getModelCatalogAsync", () => {
    it("returns client-safe model info with preferred flags", async () => {
      process.env.AI_PROVIDERS = PROVIDERS_JSON;
      process.env.GROK_API_KEY = "key";
      process.env.STRICT_MODELS = "true";

      const { models } = await getModelCatalogAsync();
      expect(models).toHaveLength(2);
      expect(models[0].id).toBe("grok:grok-3");
      expect(models[0].preferred).toBe(true);
      // No apiKey exposed
      expect((models[0] as unknown as Record<string, unknown>)["apiKey"]).toBeUndefined();
    });
  });

  describe("output profiles, for the pre-run estimate", () => {
    const claude = (over: Record<string, unknown> = {}) => ({
      id: "claude",
      name: "Claude",
      baseUrl: "https://api.anthropic.com/v1",
      apiKey: "secret-claude-key",
      models: ["claude-fable-5-2"],
      ...over,
    });
    const thinks: ClaudeModelFacts = {
      maxTokens: 128_000,
      adaptiveThinking: true,
      efforts: ["low", "medium", "high", "xhigh", "max"],
    };
    const plain: ClaudeModelFacts = { maxTokens: 64_000, adaptiveThinking: false, efforts: [] };
    /** A Models API list entry, as Anthropic's list returns it. */
    const listed = (id: string, maxTokens: number, adaptive: boolean) => ({
      id,
      type: "model",
      max_tokens: maxTokens,
      capabilities: {
        effort: { supported: false },
        thinking: { supported: true, types: { adaptive: { supported: adaptive } } },
      },
    });
    const listing = (...data: unknown[]) =>
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ data }) });

    it("any other provider: its own limit or the engine's, no thinking, its effort", async () => {
      process.env.STRICT_MODELS = "true";
      process.env.AI_PROVIDERS = JSON.stringify([
        { id: "plain", name: "Plain", baseUrl: "https://one.test/v1", apiKey: "k", models: ["a"] },
        {
          id: "big",
          name: "Big",
          baseUrl: "https://example.test/v1",
          apiKey: "k",
          models: ["b"],
          effort: "High",
          maxOutputTokens: 8000,
        },
      ]);
      const { outputProfiles } = await getModelCatalogAsync();
      expect(outputProfiles).toEqual({
        "plain:a": { outputLimit: ENGINE_MAX_OUTPUT_TOKENS, thinks: false },
        "big:b": { outputLimit: 8000, thinks: false, effort: "high" },
      });
      expect(lookup.facts).not.toHaveBeenCalled();
    });

    describe("an xAI model: it reasons, and that is billed on top of its limit", () => {
      const xai = (over: Record<string, unknown> = {}) => ({
        id: "grok",
        name: "Grok",
        baseUrl: "https://api.x.ai/v1",
        apiKey: "secret-grok-key",
        models: ["grok-4.7"],
        ...over,
      });
      /** An entry of xAI's model list: an effort is stated only for models that take one. */
      const grok = (id: string, defaultEffort?: unknown) => ({
        id,
        object: "model",
        ...(defaultEffort !== undefined
          ? {
              capabilities: {
                reasoning_effort: ["low", "medium", "high", "xhigh"],
                default_reasoning_effort: defaultEffort,
              },
            }
          : {}),
      });
      const profilesOf = async (...providers: unknown[]) => {
        process.env.AI_PROVIDERS = JSON.stringify(providers);
        return (await getModelCatalogAsync()).outputProfiles;
      };

      it("reasons at the default its provider's list states, when the entry sets no effort", async () => {
        global.fetch = listing(
          grok("grok-4.7", "high"),
          grok("grok-4.3", " Low "),
          grok("grok-4.20-0309-reasoning"),
        );
        expect(await profilesOf(xai())).toEqual({
          // No default stated for it: no effort, and the estimate takes its own default.
          "grok:grok-4.20-0309-reasoning": {
            outputLimit: ENGINE_MAX_OUTPUT_TOKENS,
            thinks: false,
            reasonsOutsideLimit: true,
          },
          "grok:grok-4.3": {
            outputLimit: ENGINE_MAX_OUTPUT_TOKENS,
            thinks: false,
            reasonsOutsideLimit: true,
            effort: "low",
          },
          "grok:grok-4.7": {
            outputLimit: ENGINE_MAX_OUTPUT_TOKENS,
            thinks: false,
            reasonsOutsideLimit: true,
            effort: "high",
          },
        });
        expect(lookup.facts).not.toHaveBeenCalled();
      });

      it("the entry's effort is the one sent, so it wins over the list's default", async () => {
        global.fetch = listing(grok("grok-4.7", "high"));
        expect(await profilesOf(xai({ effort: "XHigh", maxOutputTokens: 3000 }))).toEqual({
          "grok:grok-4.7": {
            outputLimit: 3000,
            thinks: false,
            reasonsOutsideLimit: true,
            effort: "xhigh",
          },
        });
      });

      it("in strict mode there is no list to read: it reasons, at an effort not known", async () => {
        process.env.STRICT_MODELS = "true";
        const fetchSpy = vi.fn();
        global.fetch = fetchSpy;
        expect(await profilesOf(xai())).toEqual({
          "grok:grok-4.7": {
            outputLimit: ENGINE_MAX_OUTPUT_TOKENS,
            thinks: false,
            reasonsOutsideLimit: true,
          },
        });
        expect(fetchSpy).not.toHaveBeenCalled();
      });

      it("a model xAI names as non-reasoning is counted like any other provider's", async () => {
        process.env.STRICT_MODELS = "true";
        expect(
          await profilesOf(
            xai({
              models: ["grok-4.20-0309-non-reasoning", "Grok-NON-Reasoning-x"],
              effort: "low",
            }),
          ),
        ).toEqual({
          "grok:grok-4.20-0309-non-reasoning": {
            outputLimit: ENGINE_MAX_OUTPUT_TOKENS,
            thinks: false,
            effort: "low",
          },
          "grok:Grok-NON-Reasoning-x": {
            outputLimit: ENGINE_MAX_OUTPUT_TOKENS,
            thinks: false,
            effort: "low",
          },
        });
      });

      it("is recognised by its host: x.ai and its subdomains, in any case, and no look-alike", async () => {
        process.env.STRICT_MODELS = "true";
        const hosts: Array<[string, boolean]> = [
          ["https://api.x.ai/v1", true],
          ["https://API.X.AI/v1", true],
          ["https://x.ai/v1", true],
          ["https://eu-west-1.api.x.ai/v1", true],
          ["https://api.x.ai.example.test/v1", false],
          ["https://notx.ai/v1", false],
          ["https://gateway.example.test/x.ai/v1", false],
          ["https://openrouter.test/api/v1", false],
          // Not a URL at all: no host to recognise.
          ["api.x.ai/v1", false],
          ["", false],
        ];
        for (const [baseUrl, reasons] of hosts) {
          const profile = (await profilesOf(xai({ baseUrl })))["grok:grok-4.7"];
          expect(profile.reasonsOutsideLimit === true, baseUrl).toBe(reasons);
          expect(profile.thinks).toBe(false);
        }
      });

      it("another provider's list is not read for a default effort, whatever it carries", async () => {
        global.fetch = listing(grok("some-model", "xhigh"));
        expect(
          await profilesOf(xai({ id: "other", baseUrl: "https://example.test/v1", models: [] })),
        ).toEqual({
          "other:some-model": { outputLimit: ENGINE_MAX_OUTPUT_TOKENS, thinks: false },
        });
      });

      it("one provider's default is not another's: the effort is kept by provider and model", async () => {
        const byHost = vi.fn(async (url: string) => ({
          ok: true,
          json: () =>
            Promise.resolve({
              data: [grok("grok-4.7", url.includes("eu.x.ai") ? "low" : "high")],
            }),
        }));
        global.fetch = byHost as unknown as typeof fetch;
        const profiles = await profilesOf(
          xai({ models: [] }),
          xai({ id: "grok-eu", baseUrl: "https://eu.x.ai/v1", models: [] }),
        );
        expect(profiles["grok:grok-4.7"].effort).toBe("high");
        expect(profiles["grok-eu:grok-4.7"].effort).toBe("low");
      });

      it("reads the default effort only when the list states one as text", () => {
        expect(xaiDefaultEffort({ capabilities: { default_reasoning_effort: "High" } })).toBe(
          "high",
        );
        const none: unknown[] = [
          undefined,
          null,
          "high",
          42,
          [],
          {},
          { reasoning_effort: ["low", "high"] },
          { default_reasoning_effort: "" },
          { default_reasoning_effort: "   " },
          { default_reasoning_effort: 3 },
          { default_reasoning_effort: null },
          { default_reasoning_effort: ["high"] },
        ];
        for (const capabilities of none) {
          expect(xaiDefaultEffort({ capabilities }), JSON.stringify(capabilities)).toBeUndefined();
        }
        expect(xaiDefaultEffort({})).toBeUndefined();
      });

      it("sends the browser the profile and nothing else of the entry", async () => {
        global.fetch = listing(grok("grok-4.7", "high"));
        process.env.AI_PROVIDERS = JSON.stringify([xai({ effort: "xhigh" })]);
        const sent = JSON.stringify(await getModelCatalogAsync());
        expect(sent).not.toContain("secret-grok-key");
        expect(sent).not.toContain("api.x.ai");
        expect(sent).not.toContain("default_reasoning_effort");
      });
    });

    it("a Claude model takes its facts from the provider's list, at no extra request", async () => {
      process.env.AI_PROVIDERS = JSON.stringify([claude({ effort: "max" })]);
      global.fetch = listing(
        listed("claude-fable-5-2", 128_000, true),
        listed("claude-haiku-4-5-20251001", 64_000, false),
        { id: "claude-listed-by-id-only", type: "model" },
      );
      lookup.facts.mockImplementation(async (m) =>
        m.modelId === "claude-listed-by-id-only" ? thinks : null,
      );

      const { models, outputProfiles } = await getModelCatalogAsync();
      expect(models.map((m) => m.id)).toEqual(Object.keys(outputProfiles));
      expect(outputProfiles).toEqual({
        // Thinks: room for the thinking and the answer.
        "claude:claude-fable-5-2": {
          outputLimit: CLAUDE_THINKING_MAX_TOKENS,
          thinks: true,
          effort: "max",
        },
        // Does not think: the engine's limit for an answer, and no effort, so
        // the estimate does not list it as reasoning outside its limit.
        "claude:claude-haiku-4-5-20251001": {
          outputLimit: ENGINE_MAX_OUTPUT_TOKENS,
          thinks: false,
        },
        // The list said nothing about it: looked up as its caller would.
        "claude:claude-listed-by-id-only": {
          outputLimit: CLAUDE_THINKING_MAX_TOKENS,
          thinks: true,
          effort: "max",
        },
      });
      expect(lookup.facts).toHaveBeenCalledTimes(1);
      expect(lookup.facts.mock.calls[0][0]).toMatchObject({ modelId: "claude-listed-by-id-only" });
    });

    it("in strict mode, with no list to read, each listed Claude model is looked up", async () => {
      process.env.STRICT_MODELS = "true";
      process.env.AI_PROVIDERS = JSON.stringify([
        claude({ models: ["claude-fable-5-2", "claude-haiku-4-5-20251001"] }),
      ]);
      lookup.facts.mockImplementation(async (m) =>
        m.modelId === "claude-fable-5-2" ? thinks : plain,
      );
      expect((await getModelCatalogAsync()).outputProfiles).toEqual({
        "claude:claude-fable-5-2": { outputLimit: CLAUDE_THINKING_MAX_TOKENS, thinks: true },
        "claude:claude-haiku-4-5-20251001": {
          outputLimit: ENGINE_MAX_OUTPUT_TOKENS,
          thinks: false,
        },
      });
      expect(lookup.facts).toHaveBeenCalledTimes(2);
      expect(lookup.facts.mock.calls[0][0]).toMatchObject({
        modelId: "claude-fable-5-2",
        baseUrl: "https://api.anthropic.com/v1",
        apiKey: "secret-claude-key",
      });
    });

    it("a lookup that fails counts the model as thinking, like its caller, and never fails the list", async () => {
      process.env.STRICT_MODELS = "true";
      process.env.AI_PROVIDERS = JSON.stringify([claude({ models: ["unknown-a", "unknown-b"] })]);
      lookup.facts.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("no route to host"));
      const { models, outputProfiles } = await getModelCatalogAsync();
      expect(models).toHaveLength(2);
      expect(outputProfiles).toEqual({
        "claude:unknown-a": { outputLimit: CLAUDE_THINKING_MAX_TOKENS, thinks: true },
        "claude:unknown-b": { outputLimit: CLAUDE_THINKING_MAX_TOKENS, thinks: true },
      });
    });

    it("the provider entry's limit wins, and the model's own maximum caps it", async () => {
      process.env.STRICT_MODELS = "true";
      lookup.facts.mockResolvedValue(thinks);
      process.env.AI_PROVIDERS = JSON.stringify([claude({ maxOutputTokens: 8000 })]);
      expect((await getModelCatalogAsync()).outputProfiles["claude:claude-fable-5-2"]).toEqual({
        outputLimit: 8000,
        thinks: true,
      });
      process.env.AI_PROVIDERS = JSON.stringify([claude({ maxOutputTokens: 500_000 })]);
      expect(
        (await getModelCatalogAsync()).outputProfiles["claude:claude-fable-5-2"].outputLimit,
      ).toBe(128_000);
    });

    it("is the limit the call goes out with, whatever the entry and the model", async () => {
      process.env.STRICT_MODELS = "true";
      const cases: Array<[Record<string, unknown>, ClaudeModelFacts | null]> = [
        [{}, thinks],
        [{}, plain],
        [{}, null],
        [{ effort: "max" }, thinks],
        [{ maxOutputTokens: 8000 }, thinks],
        [{ maxOutputTokens: 8000 }, plain],
        [{ maxOutputTokens: 500_000 }, plain],
        [{ maxOutputTokens: 900 }, null],
      ];
      for (const [settings, facts] of cases) {
        process.env.AI_PROVIDERS = JSON.stringify([claude(settings)]);
        lookup.facts.mockResolvedValue(facts);
        const profile = (await getModelCatalogAsync()).outputProfiles["claude:claude-fable-5-2"];
        const sent = buildClaudeRequest(
          findResolvedModel("claude:claude-fable-5-2") as ResolvedModel,
          facts,
          { system: "s", user: "u", maxOutputTokens: ENGINE_MAX_OUTPUT_TOKENS },
        );
        expect(profile.outputLimit, JSON.stringify([settings, facts])).toBe(sent.max_tokens);
        // It thinks exactly when the request leaves room for thinking unasked.
        expect(profile.thinks).toBe(facts ? facts.adaptiveThinking : true);
      }
    });

    it("sends the browser the profile and nothing else of a provider entry", async () => {
      process.env.AI_PROVIDERS = JSON.stringify([claude({ effort: "max", maxOutputTokens: 9000 })]);
      global.fetch = listing(listed("claude-fable-5-2", 128_000, true));
      const sent = JSON.stringify(await getModelCatalogAsync());
      expect(sent).not.toContain("secret-claude-key");
      expect(sent).not.toContain("api.anthropic.com");
      expect(JSON.parse(sent).outputProfiles).toEqual({
        "claude:claude-fable-5-2": { outputLimit: 9000, thinks: true, effort: "max" },
      });
    });
  });

  describe("findResolvedModel", () => {
    it("finds a statically defined model", () => {
      process.env.AI_PROVIDERS = PROVIDERS_JSON;
      process.env.GROK_API_KEY = "key";
      const model = findResolvedModel("grok:grok-3");
      expect(model?.modelId).toBe("grok-3");
      expect(model?.apiKey).toBe("key");
    });

    it("resolves dynamically discovered models on the fly", () => {
      process.env.AI_PROVIDERS = PROVIDERS_JSON;
      process.env.GROK_API_KEY = "key";
      const model = findResolvedModel("grok:grok-4-turbo");
      expect(model?.modelId).toBe("grok-4-turbo");
      expect(model?.providerId).toBe("grok");
    });

    it("returns undefined for unknown provider", () => {
      process.env.AI_PROVIDERS = PROVIDERS_JSON;
      expect(findResolvedModel("unknown:model")).toBeUndefined();
    });

    it("returns undefined when provider has no API key", () => {
      process.env.AI_PROVIDERS = JSON.stringify([
        { id: "nokey", name: "NoKey", baseUrl: "http://x", apiKey: "env:MISSING_KEY" },
      ]);
      expect(findResolvedModel("nokey:model")).toBeUndefined();
    });

    it("handles model IDs containing colons", () => {
      process.env.AI_PROVIDERS = JSON.stringify([
        { id: "test", name: "Test", baseUrl: "http://x", apiKey: "key", models: ["org:model:v2"] },
      ]);
      const model = findResolvedModel("test:org:model:v2");
      expect(model?.modelId).toBe("org:model:v2");
    });
  });

  describe("how a provider's models are called", () => {
    const entry = (over: Record<string, unknown> = {}) => ({
      id: "claude",
      name: "Claude",
      baseUrl: "https://api.anthropic.com/v1",
      apiKey: "key",
      models: ["claude-opus-5-6"],
      ...over,
    });

    it("reaches a provider on anthropic.com through Anthropic's API, and no other", () => {
      expect(callSettings(entry())).toEqual({ api: "anthropic" });
      expect(callSettings(entry({ baseUrl: "https://api.x.ai/v1" }))).toEqual({});
      // A lookalike host is an OpenAI-compatible provider like any other.
      expect(callSettings(entry({ baseUrl: "https://anthropic.com.example.org/v1" }))).toEqual({});
    });

    it("keeps a usable effort and output limit", () => {
      expect(callSettings(entry({ effort: " XHigh ", maxOutputTokens: 32000 }))).toEqual({
        api: "anthropic",
        effort: "xhigh",
        maxOutputTokens: 32000,
      });
    });

    it("reports and leaves out a setting it cannot use", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      for (const bad of [{ effort: 3 }, { effort: "  " }, { effort: true }]) {
        expect(callSettings(entry(bad))).toEqual({ api: "anthropic" });
      }
      for (const bad of [0, -5, 1.5, "8000", Number.NaN]) {
        expect(callSettings(entry({ maxOutputTokens: bad }))).toEqual({ api: "anthropic" });
      }
      expect(warn).toHaveBeenCalledTimes(8);
      expect(warn.mock.calls[0][0]).toContain('Provider claude: "effort"');
      expect(warn.mock.calls[3][0]).toContain('Provider claude: "maxOutputTokens"');
      // Absent or null is not a mistake.
      warn.mockClear();
      expect(callSettings(entry({ effort: null, maxOutputTokens: null }))).toEqual({
        api: "anthropic",
      });
      expect(warn).not.toHaveBeenCalled();
    });

    it("carries the settings on every resolved model, listed or discovered", async () => {
      process.env.STRICT_MODELS = "true";
      process.env.AI_PROVIDERS = JSON.stringify([
        entry({ effort: "max", maxOutputTokens: 64000 }),
        { id: "grok", name: "Grok", baseUrl: "https://api.x.ai/v1", apiKey: "k", effort: "high" },
      ]);
      const claude = { api: "anthropic", effort: "max", maxOutputTokens: 64000 };
      expect(getResolvedModels()[0]).toMatchObject(claude);
      expect((await getResolvedModelsAsync())[0]).toMatchObject(claude);
      expect(findResolvedModel("claude:claude-opus-5-6")).toMatchObject(claude);
      // A model the entry does not list is resolved from the entry all the same.
      expect(findResolvedModel("claude:claude-fable-5-2")).toMatchObject(claude);
      const grok = findResolvedModel("grok:grok-4.7");
      expect(grok).toMatchObject({ effort: "high" });
      expect(grok).not.toHaveProperty("api");
      expect(grok).not.toHaveProperty("maxOutputTokens");
    });

    it("keeps the settings out of the model list: a seat does not carry them", async () => {
      process.env.STRICT_MODELS = "true";
      process.env.AI_PROVIDERS = JSON.stringify([entry({ effort: "max", maxOutputTokens: 64000 })]);
      expect((await getModelCatalogAsync()).models).toEqual([
        {
          id: "claude:claude-opus-5-6",
          providerId: "claude",
          providerName: "Claude",
          modelId: "claude-opus-5-6",
          preferred: true,
        },
      ]);
    });
  });
});
