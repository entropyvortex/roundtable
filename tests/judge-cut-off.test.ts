// A judge synthesis that hits its output limit. The Vercel AI SDK and the
// OpenAI provider are the real ones here: only `fetch` is a stand-in, which
// answers as a chat-completions endpoint does and ends a stream with the
// finish reason a test asks for. So these tests cover the whole path from a
// provider's `finish_reason: "length"` to what the next turn's panel is told.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ENGINE_MAX_OUTPUT_TOKENS, JUDGE_LENGTH_RULE, JUDGE_WORD_BUDGET } from "@/lib/limits";
import { JUDGE_PERSONA, PERSONAS } from "@/lib/personas";
import { RED_TEAM_JUDGE_SYSTEM_PROMPT } from "@/lib/red-team";
import { snapshotToMarkdown } from "@/lib/session";
import { DEFAULT_OPTIONS } from "@/lib/store";
import { OMISSION_MARK, digestOf } from "@/lib/thread";
import { JUDGE_CUT_OFF_NOTE } from "@/lib/format";
import type {
  ConsensusEvent,
  ConsensusOptions,
  JudgeResult,
  Participant,
  SessionSnapshot,
} from "@/lib/types";
import { FIXTURE_SNAPSHOT } from "./fixtures/snapshot";

vi.mock("@/lib/providers", () => ({
  findResolvedModel: (id: string) => ({
    providerId: "stub",
    providerName: "Stub",
    modelId: id.split(":")[1] ?? id,
    baseUrl: "https://stub.test/v1",
    apiKey: "test-key",
  }),
}));

const { runConsensus } = await import("@/lib/consensus-engine");
const { createVercelCaller } = await import("@/lib/core-caller");

/** What the stand-in provider was sent, and how it ends each model's stream. */
interface Sent {
  model: string;
  system: string;
  user: string;
  body: Record<string, unknown>;
}
let sent: Sent[] = [];
let answers: Record<string, { text: string; finish: string | null }> = {};

const SEAT_ANSWER = "The monolith should stay for now.\nCONFIDENCE: 80";
const WHOLE_SYNTHESIS = [
  "## Majority Position",
  "Both seats keep the monolith this year.",
  "",
  "## Minority Positions",
  "None.",
  "",
  "## Unresolved Disputes",
  "- Whether the deploy queue is a symptom of the monolith.",
  "",
  "## Synthesis Confidence",
  "88",
  "JUDGE_CONFIDENCE: 88",
].join("\n");
/** The same synthesis, stopped by the provider in the middle of its last bullet. */
const CUT_SYNTHESIS = [
  "## Majority Position",
  "Both seats keep the monolith this year.",
  "",
  "## Minority Positions",
  "The Risk Analyst would split if an isolation mandate arrives.",
  "",
  "## Unresolved Disputes",
  "- Whether the deploy queue is a symptom of the monolith.",
  "- Whether flags and canaries cover behavior, not",
].join("\n");

function chunk(model: string, delta: Record<string, unknown>, finish: string | null) {
  return `data: ${JSON.stringify({
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1,
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}

function standInProvider() {
  return vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const model = String(body.model);
    const messages = body.messages as Array<{ role: string; content: unknown }>;
    const textOf = (role: string) =>
      messages
        .filter((m) => m.role === role)
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
        .join("\n");
    sent.push({ model, system: textOf("system"), user: textOf("user"), body });
    const { text, finish } = answers[model] ?? { text: SEAT_ANSWER, finish: "stop" };
    const half = Math.ceil(text.length / 2);
    const usage = { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 };
    const stream =
      chunk(model, { role: "assistant", content: text.slice(0, half) }, null) +
      chunk(model, { content: text.slice(half) }, null) +
      (finish === null ? "" : chunk(model, {}, finish)) +
      `data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model, choices: [], usage })}\n\n` +
      "data: [DONE]\n\n";
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  });
}

const seat = (id: string, persona: number): Participant => ({
  id,
  modelInfo: {
    id: "stub:seat-model",
    providerId: "stub",
    providerName: "Stub",
    modelId: "seat-model",
  },
  persona: PERSONAS[persona],
});

const options = (over: Partial<ConsensusOptions> = {}): ConsensusOptions => ({
  ...DEFAULT_OPTIONS,
  engine: "blind-jury",
  rounds: 1,
  randomizeOrder: false,
  extractClaimsEnabled: false,
  judgeEnabled: true,
  judgeModelId: "stub:judge-model",
  ...over,
});

async function judgeOf(over: Partial<ConsensusOptions> = {}): Promise<JudgeResult> {
  const events: ConsensusEvent[] = [];
  await runConsensus("Split the monolith?", [seat("p-1", 0), seat("p-2", 1)], options(over), (e) =>
    events.push(e),
  );
  const end = events.find((e) => e.type === "judge-end");
  if (end?.type !== "judge-end") throw new Error("the judge did not finish");
  return end.result;
}

const callRequest = {
  participantId: "p-1",
  modelId: "seat-model",
  round: 1,
  phase: "initial-analysis" as const,
  system: "SYS",
  user: "USER",
  temperature: 0.4,
  maxOutputTokens: 321,
};

const realFetch = global.fetch;
beforeEach(() => {
  sent = [];
  answers = {};
  global.fetch = standInProvider() as unknown as typeof fetch;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  global.fetch = realFetch;
  vi.restoreAllMocks();
});

describe("a call the provider stops at the output limit", () => {
  it("comes back marked as cut, with the text there is", async () => {
    answers["seat-model"] = { text: "Half a sen", finish: "length" };
    const out = await createVercelCaller(() => "stub:seat-model")(callRequest);
    expect(out).toEqual({
      content: "Half a sen",
      usage: { inputTokens: 40, outputTokens: 20, totalTokens: 60 },
      cutOff: true,
    });
    expect(sent[0].body).toMatchObject({ model: "seat-model", stream: true });
  });

  it.each([["stop"], ["content_filter"], [null]])(
    "is not marked when the stream ends with %s",
    async (finish) => {
      answers["seat-model"] = { text: "A whole answer.", finish };
      const out = await createVercelCaller(() => "stub:seat-model")(callRequest);
      expect(out.content).toBe("A whole answer.");
      expect(out).not.toHaveProperty("cutOff");
    },
  );
});

describe("the judge's synthesis", () => {
  it("is recorded as cut when the provider stopped it at the limit", async () => {
    answers["judge-model"] = { text: CUT_SYNTHESIS, finish: "length" };
    const judge = await judgeOf();
    expect(judge.cutOff).toBe(true);
    expect(judge.content).toBe(CUT_SYNTHESIS);
    // The sections are parsed as before: the flag is the only thing added.
    expect(judge.majorityPosition).toBe("Both seats keep the monolith this year.");
    expect(judge.unresolvedDisputes).toContain("cover behavior, not");
  });

  it("carries no flag when it finished on its own", async () => {
    answers["judge-model"] = { text: WHOLE_SYNTHESIS, finish: "stop" };
    const judge = await judgeOf();
    expect(judge).not.toHaveProperty("cutOff");
    expect(judge.majorityPosition).toBe("Both seats keep the monolith this year.");
  });

  it("is recorded as cut on a Red team run too", async () => {
    answers["judge-model"] = { text: CUT_SYNTHESIS, finish: "length" };
    const judge = await judgeOf({ engine: "adversarial", rounds: 3 });
    expect(judge.cutOff).toBe(true);
  });

  it("a seat's cut answer does not mark the judge", async () => {
    answers["seat-model"] = { text: "Half an ans", finish: "length" };
    answers["judge-model"] = { text: WHOLE_SYNTHESIS, finish: "stop" };
    expect(await judgeOf()).not.toHaveProperty("cutOff");
  });

  it("a judge that failed is an error, not a cut synthesis", async () => {
    global.fetch = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
      const model = String((JSON.parse(String(init?.body)) as { model: unknown }).model);
      // 400: an error the SDK does not retry.
      if (model === "judge-model") {
        return new Response(JSON.stringify({ error: { message: "no such model" } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      return standInProvider()(_url, init);
    }) as unknown as typeof fetch;
    const judge = await judgeOf();
    expect(judge.content).toContain("[Judge error:");
    expect(judge).not.toHaveProperty("cutOff");
  });
});

describe("the judge is told how long it may write", () => {
  const judgeCall = () => sent.find((s) => s.model === "judge-model")!;

  it("the default judge: the rule joins its list of rules, and the call keeps the engine's limit", async () => {
    await judgeOf();
    const { system, body } = judgeCall();
    expect(system).toContain(JUDGE_PERSONA.systemPrompt);
    expect(system).toContain(
      `- Do not collapse a minority view with a conditional exception into the majority.\n- ${JUDGE_LENGTH_RULE}`,
    );
    expect(JSON.stringify(body)).toContain(String(ENGINE_MAX_OUTPUT_TOKENS));
    expect(Object.values(body)).toContain(ENGINE_MAX_OUTPUT_TOKENS);
  });

  it("the Red team judge: the rule is among its rules", async () => {
    expect(RED_TEAM_JUDGE_SYSTEM_PROMPT).toContain(`\n- ${JUDGE_LENGTH_RULE}\n`);
    await judgeOf({ engine: "adversarial", rounds: 3 });
    expect(judgeCall().system).toBe(RED_TEAM_JUDGE_SYSTEM_PROMPT);
  });

  it("the persona itself is unchanged: Compare attempts hands it to its own judge", () => {
    expect(JUDGE_PERSONA.systemPrompt).not.toContain("words");
  });

  it("states the budget, and why", () => {
    expect(JUDGE_LENGTH_RULE).toBe(
      `Stay under ${JUDGE_WORD_BUDGET} words in all, so that every section and the confidence line fit: a longer synthesis is cut off before its last lines.`,
    );
  });

  it("the budget fits the engine's output limit with room to spare", () => {
    // The arithmetic the Red team budgets use (tests/red-team.test.ts): about
    // 1.35 tokens per word, and half as much again for a model that spends
    // more tokens on a word.
    const TOKENS_PER_WORD = 1.35 * 1.5;
    // Five headings at about 8 tokens, the confidence figure and its marker line.
    const SCAFFOLD = 5 * 8 + 20;
    const used = JUDGE_WORD_BUDGET * TOKENS_PER_WORD + SCAFFOLD;
    expect(used).toBeLessThanOrEqual(ENGINE_MAX_OUTPUT_TOKENS);
    // A judge that runs 8% over the budget still fits.
    expect(JUDGE_WORD_BUDGET * 1.08 * TOKENS_PER_WORD + SCAFFOLD).toBeLessThanOrEqual(
      ENGINE_MAX_OUTPUT_TOKENS,
    );
    // And the budget is not so small that it starves a five-section synthesis.
    expect(JUDGE_WORD_BUDGET).toBeGreaterThanOrEqual(500);
  });
});

describe("what a cut synthesis hands to the next turn, and to the reader", () => {
  const withJudge = (judge: JudgeResult): SessionSnapshot => ({ ...FIXTURE_SNAPSHOT, judge });

  it("the next panel is told the end is missing, and is not handed the half sentence", async () => {
    answers["judge-model"] = { text: CUT_SYNTHESIS, finish: "length" };
    const digest = digestOf(withJudge(await judgeOf()));
    expect(digest).toContain(
      "The judge's synthesis (the judge ran out of room while writing it, so its end is missing):",
    );
    expect(digest).not.toContain("cover behavior, not");
    expect(digest).not.toContain("flags and canaries");
    // The section keeps what was whole, and shows that something followed.
    expect(digest).toContain(
      `Unresolved disputes:\n- Whether the deploy queue is a symptom of the monolith. ${OMISSION_MARK}`,
    );
    expect(digest).toContain(
      "Minority positions:\nThe Risk Analyst would split if an isolation mandate arrives.",
    );
  });

  it("a synthesis that finished is handed over as it was", async () => {
    answers["judge-model"] = { text: WHOLE_SYNTHESIS, finish: "stop" };
    const digest = digestOf(withJudge(await judgeOf()));
    expect(digest).toContain("The judge's synthesis:\n");
    expect(digest).not.toContain("ran out of room");
    expect(digest).not.toContain(OMISSION_MARK);
  });

  it("the export says so above the synthesis, and only then", async () => {
    answers["judge-model"] = { text: CUT_SYNTHESIS, finish: "length" };
    const cut = snapshotToMarkdown(withJudge(await judgeOf()));
    expect(cut).toContain(`> ${JUDGE_CUT_OFF_NOTE}\n\n## Majority Position`);
    answers["judge-model"] = { text: WHOLE_SYNTHESIS, finish: "stop" };
    expect(snapshotToMarkdown(withJudge(await judgeOf()))).not.toContain("Cut off");
  });
});
