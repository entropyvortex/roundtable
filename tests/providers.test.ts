import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  callSettings,
  getResolvedModels,
  getResolvedModelsAsync,
  getModelInfoListAsync,
  findResolvedModel,
} from "@/lib/providers";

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

  describe("getModelInfoListAsync", () => {
    it("returns client-safe model info with preferred flags", async () => {
      process.env.AI_PROVIDERS = PROVIDERS_JSON;
      process.env.GROK_API_KEY = "key";
      process.env.STRICT_MODELS = "true";

      const models = await getModelInfoListAsync();
      expect(models).toHaveLength(2);
      expect(models[0].id).toBe("grok:grok-3");
      expect(models[0].preferred).toBe(true);
      // No apiKey exposed
      expect((models[0] as unknown as Record<string, unknown>)["apiKey"]).toBeUndefined();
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

    it("keeps the settings out of what the browser is sent", async () => {
      process.env.STRICT_MODELS = "true";
      process.env.AI_PROVIDERS = JSON.stringify([entry({ effort: "max", maxOutputTokens: 64000 })]);
      expect(await getModelInfoListAsync()).toEqual([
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
