// ─────────────────────────────────────────────────────────────
// RoundTable — Provider Resolution (Server-side only)
// ─────────────────────────────────────────────────────────────
// Parses AI_PROVIDERS env var, resolves API keys.
//
// Model listing behavior:
//   STRICT_MODELS=true  → Only the exact models listed in AI_PROVIDERS
//   STRICT_MODELS=false → Fetches all models from provider API,
//                          with listed models marked as "preferred"
//                          and sorted to the top. Filters to chat models.

import {
  claudeModelFacts,
  claudeOutputLimit,
  claudeThinks,
  factsFromListing,
  type ClaudeModelFacts,
} from "./anthropic-caller";
import { ENGINE_MAX_OUTPUT_TOKENS } from "./limits";
import type {
  ModelCatalog,
  ModelOutputProfile,
  ProviderCallSettings,
  ProviderConfig,
  ResolvedModel,
} from "./types";

const isStrictMode = () => process.env.STRICT_MODELS?.toLowerCase() === "true";

// ── Parsing ────────────────────────────────────────────────

function parseProviders(): ProviderConfig[] {
  const raw = process.env.AI_PROVIDERS;
  if (!raw) {
    console.warn("AI_PROVIDERS env var not set — no models available");
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as ProviderConfig[];
    if (!Array.isArray(parsed)) throw new Error("AI_PROVIDERS must be a JSON array");
    return parsed;
  } catch (err) {
    console.error("Failed to parse AI_PROVIDERS:", err);
    return [];
  }
}

function resolveApiKey(keyRef: string): string {
  if (keyRef.startsWith("env:")) {
    const envVar = keyRef.slice(4);
    const value = process.env[envVar];
    if (!value) {
      console.warn(`Environment variable ${envVar} is not set`);
      return "";
    }
    return value;
  }
  return keyRef;
}

/**
 * How a provider's models are called. Its API follows from the base URL: a
 * provider on anthropic.com is reached through the Messages API, every other
 * through its OpenAI-compatible endpoint. The entry's optional settings are
 * kept only when they are usable: `effort` a non-empty string (which levels a
 * provider takes is its caller's business), `maxOutputTokens` a positive
 * whole number. Anything else is reported and left out, so the call runs on
 * the defaults and not on a value nobody chose.
 */
export function callSettings(provider: ProviderConfig): ProviderCallSettings {
  const settings: ProviderCallSettings = {};
  if (isAnthropicApi(provider.baseUrl)) settings.api = "anthropic";
  const { effort, maxOutputTokens } = provider as {
    effort?: unknown;
    maxOutputTokens?: unknown;
  };
  if (effort !== undefined && effort !== null) {
    if (typeof effort === "string" && effort.trim() !== "") {
      settings.effort = effort.trim().toLowerCase();
    } else {
      console.warn(`Provider ${provider.id}: "effort" must be a non-empty string; ignored`);
    }
  }
  if (maxOutputTokens !== undefined && maxOutputTokens !== null) {
    if (
      typeof maxOutputTokens === "number" &&
      Number.isInteger(maxOutputTokens) &&
      maxOutputTokens > 0
    ) {
      settings.maxOutputTokens = maxOutputTokens;
    } else {
      console.warn(
        `Provider ${provider.id}: "maxOutputTokens" must be a positive whole number; ignored`,
      );
    }
  }
  return settings;
}

// ── API Model Fetching ─────────────────────────────────────

/** Patterns that indicate a model is NOT a chat/text-generation model */
const NON_CHAT_PATTERNS = [
  /embed/i,
  /tts/i,
  /whisper/i,
  /dall-e/i,
  /moderation/i,
  /text-search/i,
  /text-similarity/i,
  /code-search/i,
  /audio/i,
  /realtime/i,
  /transcri/i,
  /imagine/i,
  /image/i,
  /video/i,
  /multi-agent/i,
  /multi_agent/i, // not supported (e.g. grok multi-agent)
  /chatgpt-4o-latest/i, // alias, not a real model
  /babbage/i,
  /davinci/i, // legacy completion models
  /o1-pro/i, // not generally available
];

function isChatModel(modelId: string): boolean {
  return !NON_CHAT_PATTERNS.some((p) => p.test(modelId));
}

interface ApiModel {
  id?: string;
  type?: string;
  object?: string;
  // Anthropic-specific fields
  display_name?: string;
  // xAI: `{ reasoning_effort: [...], default_reasoning_effort }` on models that take an effort
  capabilities?: unknown;
}

/** Detect if this is an Anthropic-style API based on the URL hostname. */
function isAnthropicApi(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "anthropic.com" || host.endsWith(".anthropic.com");
  } catch {
    return false;
  }
}

/**
 * Detect xAI's API by hostname. Its models reason before they answer and the
 * reasoning is billed as output on top of the output limit a call goes out
 * with, which bounds only the answer. A Grok model behind a gateway on another
 * host is not recognised and is treated like any other provider's.
 */
function isXaiApi(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "x.ai" || host.endsWith(".x.ai");
  } catch {
    return false;
  }
}

/**
 * The reasoning effort an xAI model runs at when a call names none, as its
 * entry in xAI's model list states it (`capabilities.default_reasoning_effort`).
 */
export function xaiDefaultEffort(entry: { capabilities?: unknown }): string | undefined {
  const caps = entry.capabilities;
  if (!caps || typeof caps !== "object") return undefined;
  const level = (caps as Record<string, unknown>).default_reasoning_effort;
  return typeof level === "string" && level.trim() !== "" ? level.trim().toLowerCase() : undefined;
}

/**
 * What the providers' own model lists say about their models, by
 * `provider:model`: what a Claude model accepts, and the effort an xAI model
 * reasons at by default.
 */
interface ListedFacts {
  claude: Map<string, ClaudeModelFacts>;
  xaiDefaultEffort: Map<string, string>;
}

/**
 * Fetch models from a provider's API.
 * Handles both OpenAI-compatible and Anthropic APIs. Anthropic's list says
 * what each model accepts and xAI's the effort each model reasons at by
 * default; both are kept in `listed` when one is passed.
 */
async function fetchModelsFromApi(
  baseUrl: string,
  apiKey: string,
  providerId: string,
  listed?: ListedFacts,
): Promise<string[]> {
  try {
    const base = baseUrl.replace(/\/+$/, "");
    const isAnthropic = isAnthropicApi(base);

    const url = `${base}/models`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };

    if (isAnthropic) {
      // Anthropic uses x-api-key + anthropic-version header
      headers["x-api-key"] = apiKey;
      headers["anthropic-version"] = "2023-06-01";
    } else {
      headers["Authorization"] = `Bearer ${apiKey}`;
    }

    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      console.warn(`Failed to fetch models from ${providerId}: HTTP ${res.status}`);
      return [];
    }

    const data = await res.json();

    // Anthropic response format: { data: [{ id, type, display_name }] }
    // OpenAI response format:    { data: [{ id, object, ... }] }
    if (data?.data && Array.isArray(data.data)) {
      const models = (data.data as ApiModel[]).filter((m) => {
        if (!m.id || typeof m.id !== "string") return false;
        // Anthropic: filter by type if present
        if (isAnthropic && m.type && m.type !== "model") return false;
        // OpenAI: use API-reported type if available
        if (!isAnthropic && m.type && m.type !== "chat") return false;
        // Heuristic filter for all providers
        return isChatModel(m.id);
      });
      if (isAnthropic && listed) {
        for (const m of models) {
          const facts = factsFromListing(m);
          if (facts) listed.claude.set(`${providerId}:${m.id}`, facts);
        }
      }
      if (listed && isXaiApi(base)) {
        for (const m of models) {
          const level = xaiDefaultEffort(m);
          if (level) listed.xaiDefaultEffort.set(`${providerId}:${m.id}`, level);
        }
      }
      return models.map((m) => m.id as string).sort();
    }

    return [];
  } catch (err) {
    console.warn(
      `Error fetching models from ${providerId}:`,
      err instanceof Error ? err.message : err,
    );
    return [];
  }
}

// ── Model Resolution ───────────────────────────────────────

/**
 * Async — returns all models for all providers.
 * In strict mode: only statically listed models.
 * In default mode: fetches from API, marks listed models as preferred.
 */
export async function getResolvedModelsAsync(
  listed?: ListedFacts,
): Promise<Array<ResolvedModel & { preferred: boolean }>> {
  const providers = parseProviders();
  const strict = isStrictMode();
  const results: Array<ResolvedModel & { preferred: boolean }> = [];

  for (const provider of providers) {
    const apiKey = resolveApiKey(provider.apiKey);
    if (!apiKey) continue;

    const preferredIds = new Set(provider.models ?? []);
    const settings = callSettings(provider);

    if (strict) {
      // Strict: only the listed models
      for (const modelId of preferredIds) {
        results.push({
          providerId: provider.id,
          providerName: provider.name,
          modelId,
          baseUrl: provider.baseUrl,
          apiKey,
          ...settings,
          preferred: true,
        });
      }
    } else {
      // Default: fetch all from API, merge with preferred
      const apiModels = await fetchModelsFromApi(provider.baseUrl, apiKey, provider.id, listed);

      // Combine: preferred first, then API-discovered (deduped)
      const seen = new Set<string>();

      // Add preferred models first (even if not in API response — user knows best)
      for (const modelId of preferredIds) {
        seen.add(modelId);
        results.push({
          providerId: provider.id,
          providerName: provider.name,
          modelId,
          baseUrl: provider.baseUrl,
          apiKey,
          ...settings,
          preferred: true,
        });
      }

      // Add remaining API models
      for (const modelId of apiModels) {
        if (seen.has(modelId)) continue;
        seen.add(modelId);
        results.push({
          providerId: provider.id,
          providerName: provider.name,
          modelId,
          baseUrl: provider.baseUrl,
          apiKey,
          ...settings,
          preferred: false,
        });
      }

      // If no models at all (API failed + no preferred), warn
      if (seen.size === 0) {
        console.warn(`No models available for provider ${provider.id}`);
      }
    }
  }

  return results;
}

/** Sync — only statically defined models (used by consensus engine) */
export function getResolvedModels(): ResolvedModel[] {
  const providers = parseProviders();
  const models: ResolvedModel[] = [];

  for (const provider of providers) {
    const apiKey = resolveApiKey(provider.apiKey);
    if (!apiKey) continue;

    const settings = callSettings(provider);
    for (const modelId of provider.models ?? []) {
      models.push({
        providerId: provider.id,
        providerName: provider.name,
        modelId,
        baseUrl: provider.baseUrl,
        apiKey,
        ...settings,
      });
    }
  }

  return models;
}

/**
 * The output limit a call to the model goes out with, for the pre-run
 * estimate. A Claude model's limit follows the rule its caller applies
 * (`claudeOutputLimit`): what the estimate prices is what is sent. Its facts
 * come from the provider's list when that carried them, else from the lookup
 * the caller makes before a first call. A Claude model's effort is passed on
 * only when the model thinks: thinking is the one way an effort changes its
 * bill, and Anthropic bills nothing outside the limit.
 *
 * Any other provider's limit bounds the visible answer. An xAI model reasons
 * first and is billed that reasoning on top of the limit, so its profile says
 * so, with the effort it reasons at: the entry's, else the default xAI's list
 * gives for the model, else none (the estimate then takes the usual default).
 * A model xAI names as non-reasoning is left out. For every other provider
 * whether the limit also bounds reasoning is not known here, so its effort is
 * passed on for the estimate to name the model as not fully counted.
 */
async function outputProfile(
  model: ResolvedModel,
  listed: ListedFacts,
): Promise<ModelOutputProfile> {
  const key = `${model.providerId}:${model.modelId}`;
  const effort = model.effort !== undefined ? { effort: model.effort } : {};
  if (model.api !== "anthropic") {
    const answer = {
      outputLimit: model.maxOutputTokens ?? ENGINE_MAX_OUTPUT_TOKENS,
      thinks: false,
    };
    if (isXaiApi(model.baseUrl) && !/non-reasoning/i.test(model.modelId)) {
      const level = model.effort ?? listed.xaiDefaultEffort.get(key);
      return {
        ...answer,
        reasonsOutsideLimit: true,
        ...(level !== undefined ? { effort: level } : {}),
      };
    }
    return { ...answer, ...effort };
  }
  const facts = listed.claude.get(key) ?? (await claudeModelFacts(model).catch(() => null));
  const thinks = claudeThinks(facts);
  return {
    outputLimit: claudeOutputLimit(model, facts, ENGINE_MAX_OUTPUT_TOKENS),
    thinks,
    ...(thinks ? effort : {}),
  };
}

/** Client-safe model list with each model's output profile (async) */
export async function getModelCatalogAsync(): Promise<ModelCatalog> {
  const listed: ListedFacts = { claude: new Map(), xaiDefaultEffort: new Map() };
  const resolved = await getResolvedModelsAsync(listed);
  const ids = resolved.map((m) => `${m.providerId}:${m.modelId}`);
  const profiles = await Promise.all(resolved.map((m) => outputProfile(m, listed)));
  return {
    models: resolved.map((m, i) => ({
      id: ids[i],
      providerId: m.providerId,
      providerName: m.providerName,
      modelId: m.modelId,
      preferred: m.preferred,
    })),
    outputProfiles: Object.fromEntries(ids.map((id, i) => [id, profiles[i]])),
  };
}

/** Find a resolved model by composite ID — works for any model */
export function findResolvedModel(compositeId: string): ResolvedModel | undefined {
  const [providerId, ...rest] = compositeId.split(":");
  const modelId = rest.join(":");

  // Check static models first
  const staticMatch = getResolvedModels().find(
    (m) => m.providerId === providerId && m.modelId === modelId,
  );
  if (staticMatch) return staticMatch;

  // For dynamically discovered models, resolve on the fly from provider config
  const providers = parseProviders();
  const provider = providers.find((p) => p.id === providerId);
  if (!provider) return undefined;

  const apiKey = resolveApiKey(provider.apiKey);
  if (!apiKey) return undefined;

  return {
    providerId: provider.id,
    providerName: provider.name,
    modelId,
    baseUrl: provider.baseUrl,
    apiKey,
    ...callSettings(provider),
  };
}
