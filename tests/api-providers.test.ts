import { describe, it, expect, vi } from "vitest";

// Mock providers module
vi.mock("@/lib/providers", () => ({
  getModelCatalogAsync: vi.fn().mockResolvedValue({
    models: [
      {
        id: "grok:grok-3",
        providerId: "grok",
        providerName: "Grok",
        modelId: "grok-3",
        preferred: true,
      },
      {
        id: "openai:gpt-4o",
        providerId: "openai",
        providerName: "OpenAI",
        modelId: "gpt-4o",
        preferred: false,
      },
    ],
    outputProfiles: {
      "grok:grok-3": { outputLimit: 1500, thinks: false, effort: "high" },
      "openai:gpt-4o": { outputLimit: 1500, thinks: false },
    },
  }),
}));

const { GET } = await import("@/app/api/providers/route");

describe("GET /api/providers", () => {
  it("returns JSON with models array", async () => {
    const response = await GET();
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.models).toHaveLength(2);
    expect(body.models[0].id).toBe("grok:grok-3");
    expect(body.models[0].preferred).toBe(true);
  });

  it("returns each model's output profile beside the list, for the estimate", async () => {
    const body = await (await GET()).json();
    expect(Object.keys(body).sort()).toEqual(["models", "outputProfiles"]);
    expect(body.outputProfiles).toEqual({
      "grok:grok-3": { outputLimit: 1500, thinks: false, effort: "high" },
      "openai:gpt-4o": { outputLimit: 1500, thinks: false },
    });
  });

  it("does not expose API keys in response", async () => {
    const response = await GET();
    const body = await response.json();
    for (const model of body.models) {
      expect(model.apiKey).toBeUndefined();
      expect(model.baseUrl).toBeUndefined();
    }
  });

  it("asks the providers once a minute, not on every page load", async () => {
    // A route of its own, so its memory starts empty whatever ran before.
    vi.resetModules();
    const route = await import("@/app/api/providers/route");
    const providers = await import("@/lib/providers");
    await route.GET();
    await route.GET();
    expect(providers.getModelCatalogAsync).toHaveBeenCalledTimes(1);
  });
});
