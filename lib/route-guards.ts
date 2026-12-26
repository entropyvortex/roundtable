// ─────────────────────────────────────────────────────────────
// RoundTable — request guards shared by the API routes
// ─────────────────────────────────────────────────────────────
// Rate limiting and server-side participant rebuilding for
// /api/consensus and /api/adjudicate. Client-supplied system prompts
// and model ids are never trusted: personas are rebuilt from their ids
// (or a sanitised custom spec) and models are re-resolved.

import type { Participant } from "./types";
import { composeCustomPersona, getPersona, sanitizeCustomPersonaSpec } from "./personas";
import { findResolvedModel } from "./providers";
import { compactId } from "./red-team";

/** How often an open event stream sends a comment line. */
export const SSE_HEARTBEAT_MS = 15_000;

/** An SSE comment: every reader skips it, this app's included. */
export const SSE_HEARTBEAT = ": keep-alive\n\n";

/**
 * Keep an event stream from going silent. A model working at high effort can
 * think for minutes before its first word (one live call took over ten), and
 * a proxy in front of the app may close a connection that carries nothing for
 * that long. Returns the function that stops the heartbeat.
 */
export function startSseHeartbeat(
  send: (chunk: string) => void,
  intervalMs = SSE_HEARTBEAT_MS,
): () => void {
  const timer = setInterval(() => send(SSE_HEARTBEAT), intervalMs);
  // A heartbeat must never be what keeps the process running.
  if (typeof timer === "object" && "unref" in timer) timer.unref();
  return () => clearInterval(timer);
}

/** JSON error response with the given status. */
export function jsonError(message: string, status = 400): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Best-effort client IP from proxy headers. */
export function clientIp(request: Request): string {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown"
  );
}

/**
 * Simple in-memory per-IP sliding-window limiter. Returns `isRateLimited`.
 *
 * Periodic cleanup prevents a memory leak. On Vercel serverless the module
 * is fresh per cold start, so the interval is harmless; in dev with HMR
 * the same module can be re-evaluated many times, so the interval is keyed
 * on a global symbol (`cleanupKey`) and never registered twice.
 */
export function createRateLimiter(
  cleanupKey: string,
  limit = 5,
  windowMs = 60_000,
): (ip: string) => boolean {
  const requestLog = new Map<string, number[]>();
  const key = Symbol.for(cleanupKey);
  const globalAny = globalThis as unknown as Record<symbol, NodeJS.Timeout | undefined>;
  if (!globalAny[key]) {
    globalAny[key] = setInterval(() => {
      const now = Date.now();
      for (const [ip, log] of requestLog.entries()) {
        const recent = log.filter((t) => now - t < windowMs);
        if (recent.length === 0) requestLog.delete(ip);
        else requestLog.set(ip, recent);
      }
    }, windowMs);
  }
  return (ip: string) => {
    const now = Date.now();
    const log = requestLog.get(ip) ?? [];
    const recent = log.filter((t) => now - t < windowMs);
    if (recent.length >= limit) return true;
    recent.push(now);
    requestLog.set(ip, recent);
    return false;
  };
}

/** Participant ids are written into prompts, so only this shape is accepted from a client. */
const SAFE_PARTICIPANT_ID = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * The id a seat runs under: the client's when it is a short plain token
 * nobody else on the panel uses, else `p-N` (the first free one). A
 * client id is free text that ends up next to model output in prompts,
 * so anything else would be a way to write instructions into them.
 */
export function safeParticipantId(raw: unknown, taken: ReadonlySet<string>): string {
  // Models name each other by id and are not careful with case or dashes,
  // so two ids that differ only that way ("p-1", "P1") count as the same.
  const used = new Set([...taken].map(compactId));
  if (typeof raw === "string" && SAFE_PARTICIPANT_ID.test(raw) && !used.has(compactId(raw))) {
    return raw;
  }
  for (let n = taken.size + 1; ; n++) {
    const id = `p-${n}`;
    if (!used.has(compactId(id))) return id;
  }
}

/**
 * Rebuild participants server-side. Never trusts client-supplied system
 * prompts, arbitrary model ids or free-text participant ids: models are
 * re-resolved, personas rebuilt from their ids (custom personas from a
 * sanitised axis spec) and ids reduced to short unique tokens.
 */
export function rebuildParticipants(
  raw: unknown[],
): { participants: Participant[] } | { error: string } {
  const participants: Participant[] = [];
  const taken = new Set<string>();
  for (const p of raw as Array<{
    id?: unknown;
    modelInfo?: { id?: unknown };
    persona?: { id?: unknown };
    customPersonaSpec?: unknown;
  }>) {
    const modelCompositeId = typeof p.modelInfo?.id === "string" ? p.modelInfo.id : "";
    const resolved = findResolvedModel(modelCompositeId);
    if (!resolved) return { error: `Model not available: ${modelCompositeId}` };

    const personaId = typeof p.persona?.id === "string" ? p.persona.id : "";
    let persona;
    let customSpec;
    if (personaId === "custom") {
      const sanitized = sanitizeCustomPersonaSpec(p.customPersonaSpec);
      if (!sanitized) return { error: "Invalid custom persona spec" };
      persona = composeCustomPersona(sanitized);
      customSpec = sanitized;
    } else {
      persona = getPersona(personaId);
    }

    const id = safeParticipantId(p.id, taken);
    taken.add(id);
    participants.push({
      id,
      modelInfo: {
        id: modelCompositeId,
        providerId: resolved.providerId,
        providerName: resolved.providerName,
        modelId: resolved.modelId,
      },
      persona,
      ...(customSpec ? { customPersonaSpec: customSpec } : {}),
    });
  }
  return { participants };
}

/** Error text when an enabled judge has no usable model, else null. */
export function judgeModelError(
  judgeEnabled: boolean,
  judgeModelId: string | undefined,
): string | null {
  if (!judgeEnabled) return null;
  if (!judgeModelId) return "Judge enabled but no judgeModelId was supplied";
  if (!findResolvedModel(judgeModelId)) return `Judge model not available: ${judgeModelId}`;
  return null;
}
