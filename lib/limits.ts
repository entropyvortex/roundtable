// ─────────────────────────────────────────────────────────────
// RoundTable — Input limits the Setup view enforces
// ─────────────────────────────────────────────────────────────
// The maxima mirror the guards in app/api/consensus/route.ts so the UI
// blocks a run the server would reject. MIN_SEATS is a UI rule: the
// route accepts one participant, but a consensus of one is not useful.

/** `MAX_PROMPT_LENGTH` in the consensus route. */
export const MAX_PROMPT_LENGTH = 10_000;

/** `MAX_PARTICIPANTS` in the consensus route. */
export const MAX_SEATS = 8;

/** A run needs at least this many seats. */
export const MIN_SEATS = 2;

/** The route clamps `costCapUSD` to this ceiling. */
export const MAX_COST_CAP_USD = 50;

/**
 * Output tokens the engines allow one call for its visible answer. A provider
 * entry's `maxOutputTokens` replaces it, and a Claude model that thinks gets
 * room for the thinking as well (`claudeOutputLimit`). The pre-run estimate
 * reads the same figure.
 */
export const ENGINE_MAX_OUTPUT_TOKENS = 1_500;

/**
 * Words a judge's synthesis may run to. The judge's call goes out with the
 * engine's output limit like any other, and a synthesis that reaches it stops
 * mid-sentence, before its confidence line. 650 words fit that limit with
 * room to spare at about two tokens a word, the worst rate the Red team
 * budgets are sized for (the arithmetic is in tests/judge-cut-off.test.ts).
 */
export const JUDGE_WORD_BUDGET = 650;

/** The length rule both judge prompts state. */
export const JUDGE_LENGTH_RULE = `Stay under ${JUDGE_WORD_BUDGET} words in all, so that every section and the confidence line fit: a longer synthesis is cut off before its last lines.`;

/** Compare attempts: candidates per run (`/api/adjudicate`). */
export const MIN_ATTEMPTS = 2;
export const MAX_ATTEMPTS = 6;

/** Compare attempts: characters per candidate and across all candidates. */
export const MAX_ATTEMPT_CHARS = 60_000;
export const MAX_ATTEMPTS_TOTAL_CHARS = 200_000;

/** Compare attempts: checks per candidate, and their field sizes. */
export const MAX_CHECKS_PER_ATTEMPT = 8;
export const MAX_CHECK_NAME_CHARS = 80;
export const MAX_CHECK_OUTPUT_CHARS = 4_000;
export const MAX_ATTEMPT_LABEL_CHARS = 60;

/**
 * Follow-up turns. The earlier turns of a conversation travel with the
 * request (`thread`) and are trimmed to these sizes by `sanitizeThread`
 * in lib/thread.ts, on the server and in the page alike. Nothing here
 * rejects a request: what does not fit is left out, oldest first.
 */
/** Earlier turns a request may carry. */
export const MAX_THREAD_TURNS = 12;
/** Characters of an earlier turn's question. */
export const MAX_TURN_QUESTION_CHARS = 1_500;
/** Characters of an earlier turn's question when its conclusion no longer fits. */
export const MAX_TURN_QUESTION_ONLY_CHARS = 300;
/** Characters of what an earlier turn concluded. */
export const MAX_TURN_DIGEST_CHARS = 4_000;
/**
 * Characters of earlier turns given to the panel, however long the
 * conversation is. Every call of the run reads them, so this bounds what
 * a follow-up adds to each call's input.
 */
export const MAX_THREAD_CONTEXT_CHARS = 12_000;
