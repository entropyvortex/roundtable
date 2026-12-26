// ─────────────────────────────────────────────────────────────
// RoundTable — Claude through Anthropic's Messages API
// ─────────────────────────────────────────────────────────────
// A provider whose base URL is on anthropic.com is called here, with
// Anthropic's SDK, and not through the OpenAI-compatible endpoint the
// other providers share. That endpoint cannot do what a current Claude
// model needs:
//
//   - `temperature`: the engine sends one with every call and current
//     Claude models reject it. Nothing is sent here.
//   - effort and thinking: the compatible endpoint ignores them. Here a
//     model that supports adaptive thinking runs with it, and the
//     provider's `effort` goes out as `output_config.effort`.
//   - the output limit: thinking counts against `max_tokens`, so the
//     engine's limit for a visible answer would be spent before the
//     answer starts. A thinking model gets room for both.
//
// What a model accepts is read from the Models API, once per model, so
// an older model is sent only the fields it supports.
//
// A refusal is reported as that seat's error. Server-side refusal
// fallbacks are left off on purpose: a seat answered by a different
// model from the one on its card would mislead the reader.

import Anthropic from "@anthropic-ai/sdk";
import type { ModelCallRequest, ModelCallResponse } from "ai-consensus-core";
import type { ResolvedModel } from "./types";

/**
 * Output limit for a model that thinks, unless the provider entry sets
 * `maxOutputTokens`. Thinking and the answer share it. No current model's
 * own maximum is lower, and a higher one is never needed at any effort
 * seen so far (the largest call in a `max` effort run used about 40,000).
 */
export const CLAUDE_THINKING_MAX_TOKENS = 64_000;

/**
 * A `max` effort call can think for many minutes before its first word, so
 * the whole request gets an hour. The SDK also ends a stream that receives
 * nothing at all for five minutes; that is left as it is, because the API
 * keeps sending events while a model thinks (a six-minute call whose first
 * word came after 5 min 53 s completed on these settings).
 */
const CLAUDE_TIMEOUT_MS = 60 * 60 * 1000;

export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type ClaudeEffort = (typeof CLAUDE_EFFORTS)[number];

const isClaudeEffort = (value: string): value is ClaudeEffort =>
  (CLAUDE_EFFORTS as readonly string[]).includes(value);

/** What the Models API says a model accepts. */
export interface ClaudeModelFacts {
  /** The model's own ceiling for `max_tokens`, when it reports one. */
  maxTokens: number | null;
  /** Whether `thinking: { type: "adaptive" }` is accepted. */
  adaptiveThinking: boolean;
  /** The effort levels the model accepts; empty when it takes no effort setting. */
  efforts: readonly ClaudeEffort[];
}

/**
 * The SDK's base URL is the host. Provider entries written for the
 * OpenAI-compatible endpoint end in `/v1`, which the SDK adds itself.
 */
export function anthropicBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/v1$/i, "");
}

export function toModelFacts(info: Anthropic.ModelInfo): ClaudeModelFacts {
  const effort = info.capabilities?.effort;
  return {
    maxTokens: info.max_tokens,
    adaptiveThinking: info.capabilities?.thinking.types.adaptive.supported === true,
    efforts: effort?.supported
      ? CLAUDE_EFFORTS.filter((level) => effort[level]?.supported === true)
      : [],
  };
}

const factsByModel = new Map<string, Promise<ClaudeModelFacts | null>>();

/**
 * A model's facts, asked for once per base URL and model. A failed lookup
 * is not kept, so the next call asks again; that call then goes out with
 * nothing model-specific (`null`).
 */
function modelFacts(
  client: Anthropic,
  baseURL: string,
  modelId: string,
): Promise<ClaudeModelFacts | null> {
  const key = `${baseURL}\n${modelId}`;
  let facts = factsByModel.get(key);
  if (!facts) {
    facts = client.models.retrieve(modelId).then(toModelFacts, (err: unknown) => {
      factsByModel.delete(key);
      console.warn(
        "[RoundTable] Could not read what %s supports:",
        modelId,
        err instanceof Error ? err.message : err,
      );
      return null;
    });
    factsByModel.set(key, facts);
  }
  return facts;
}

/** For tests: forget every model's facts. */
export function forgetClaudeModelFacts(): void {
  factsByModel.clear();
}

type CallText = Pick<ModelCallRequest, "system" | "user" | "maxOutputTokens">;

/**
 * The Messages API request for one call. Throws when the provider's
 * `effort` is not one the model takes: running at another effort without
 * saying so would misreport what the seat did.
 */
export function buildClaudeRequest(
  model: ResolvedModel,
  facts: ClaudeModelFacts | null,
  call: CallText,
): Anthropic.MessageStreamParams {
  const { effort } = model;
  if (effort !== undefined) {
    if (!isClaudeEffort(effort)) {
      throw new Error(
        `effort "${effort}" is not a Claude effort level: use ${CLAUDE_EFFORTS.join(", ")}`,
      );
    }
    if (facts && !facts.efforts.includes(effort)) {
      throw new Error(
        facts.efforts.length === 0
          ? `${model.modelId} takes no effort setting: remove "effort" from its provider entry`
          : `${model.modelId} does not support effort "${effort}": it takes ${facts.efforts.join(", ")}`,
      );
    }
  }

  // Not knowing is treated as thinking: a current model thinks unasked, and
  // too small a limit costs the whole answer where too large a one costs nothing.
  const thinks = facts ? facts.adaptiveThinking : true;
  const wanted =
    model.maxOutputTokens ?? (thinks ? CLAUDE_THINKING_MAX_TOKENS : call.maxOutputTokens);
  const maxTokens = facts?.maxTokens ? Math.min(wanted, facts.maxTokens) : wanted;

  return {
    model: model.modelId,
    max_tokens: maxTokens,
    ...(call.system ? { system: call.system } : {}),
    messages: [{ role: "user", content: call.user }],
    ...(facts?.adaptiveThinking ? { thinking: { type: "adaptive" as const } } : {}),
    ...(effort !== undefined ? { output_config: { effort } } : {}),
  };
}

function describeFailure(err: unknown): string {
  if (err instanceof Anthropic.APIError) {
    const message = err.apiMessage ?? err.message;
    return typeof err.status === "number" ? `${message} — HTTP ${err.status}` : message;
  }
  return err instanceof Error ? err.message : String(err);
}

/** One call to a Claude model: streams the answer's text, returns it with the usage. */
export async function callClaude(
  model: ResolvedModel,
  req: ModelCallRequest,
): Promise<ModelCallResponse> {
  const baseURL = anthropicBaseUrl(model.baseUrl);
  const client = new Anthropic({ apiKey: model.apiKey, baseURL, timeout: CLAUDE_TIMEOUT_MS });
  const params = buildClaudeRequest(model, await modelFacts(client, baseURL, model.modelId), req);

  let content = "";
  let final: Anthropic.Message;
  try {
    const stream = client.messages.stream(params, { signal: req.signal });
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        content += event.delta.text;
        req.onToken?.(event.delta.text);
      }
    }
    final = await stream.finalMessage();
  } catch (err) {
    if (req.signal?.aborted || err instanceof Anthropic.APIUserAbortError) {
      throw new DOMException("Aborted", "AbortError");
    }
    throw new Error(describeFailure(err));
  }

  // Read why it stopped before treating the text as an answer.
  if (final.stop_reason === "refusal") {
    const category = final.stop_details?.category;
    throw new Error(`The model declined to answer${category ? ` (${category})` : ""}`);
  }
  if (final.stop_reason === "max_tokens" && content.trim() === "") {
    throw new Error(
      `The ${params.max_tokens}-token output limit was used up before the answer began. ` +
        `Thinking counts against it: raise "maxOutputTokens" or lower "effort" for this provider`,
    );
  }

  const inputTokens =
    final.usage.input_tokens +
    (final.usage.cache_read_input_tokens ?? 0) +
    (final.usage.cache_creation_input_tokens ?? 0);
  // Output tokens include the thinking, which is billed as output.
  const outputTokens = final.usage.output_tokens;
  return {
    content,
    usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
  };
}
