// ─────────────────────────────────────────────────────────────
// RoundTable — Session Export / Import / Share
// ─────────────────────────────────────────────────────────────
// Serialises a completed run to Markdown, JSON, or a URL-hash
// permalink. The permalink is reversible — loading a URL with
// `#rt=<payload>` rehydrates the store in read-only view mode.

import {
  DEFENSE_LABELS,
  OUTCOME_LABELS,
  RULING_LABELS,
  SKIPPED_STRESS_ROUND_NOTE,
  formatLedgerTally,
  isSkippedStressRound,
  keepLineBreaks,
  ledgerFromTranscript,
  parseDefenseVerdict,
  quoteCheck,
  stripRoundMarkers,
  summarizeLedger,
} from "./red-team";
import { JUDGE_CUT_OFF_NOTE } from "./format";
import { sanitizeThread, turnNumber } from "./thread";
import type { AttackLedger, Participant, RoundResponse, SessionSnapshot } from "./types";

const HASH_KEY = "rt";

// ── Snapshot → Markdown ────────────────────────────────────

export function snapshotToMarkdown(snapshot: SessionSnapshot): string {
  const date = new Date(snapshot.createdAt).toISOString();
  const engineName =
    snapshot.engine === "blind-jury"
      ? "Blind Jury"
      : snapshot.engine === "adversarial"
        ? "Adversarial Red Team"
        : "CVP";

  const lines: string[] = [];
  lines.push("# RoundTable Session");
  lines.push("");
  lines.push(`**Prompt**: ${snapshot.prompt}`);
  lines.push(`**Engine**: ${engineName}`);
  // A record from a link or from storage: trimmed as a request's would be.
  const thread = sanitizeThread(snapshot.thread);
  if (thread.length > 0) {
    lines.push(`**Conversation**: turn ${turnNumber(thread)}, a follow-up`);
  }
  lines.push(`**Date**: ${date}`);
  if (snapshot.finalScore !== null) {
    lines.push(`**Final consensus score**: ${snapshot.finalScore}%`);
  }
  if (snapshot.tokenTotal && snapshot.tokenTotal.totalTokens > 0) {
    lines.push(
      `**Total cost**: $${snapshot.tokenTotal.estimatedCostUSD.toFixed(4)} (${snapshot.tokenTotal.totalTokens.toLocaleString()} tokens)`,
    );
  }
  lines.push("");

  lines.push("## Participants");
  for (const p of snapshot.participants) {
    lines.push(`- **${p.persona.name}** — ${p.modelInfo.providerName} / ${p.modelInfo.modelId}`);
  }
  lines.push("");

  if (thread.length > 0) {
    lines.push("## Earlier in this conversation");
    lines.push(
      "_What this run's panel was given about the turns before it, as background. Each of those turns is a run of its own; this is the hand-over, not their transcripts._",
    );
    lines.push("");
    for (const t of thread) {
      lines.push(`### Turn ${t.turn}`);
      lines.push(`**Question**: ${t.question}`);
      lines.push("");
      lines.push(t.digest || "_Only the question was handed over._");
      lines.push("");
    }
  }

  // A saved run is read back from storage anyone can edit, so the ledger is
  // computed from the transcript being exported, not taken from the record.
  const ledger = ledgerFromTranscript(snapshot.participants, snapshot.rounds);
  if (ledger) lines.push(...ledgerToMarkdown(ledger, snapshot.participants));

  for (const round of snapshot.rounds) {
    lines.push(`## Round ${round.number} — ${round.label}`);
    lines.push(`_Consensus score: ${round.consensusScore}%_`);
    lines.push("");
    if (snapshot.engine === "adversarial" && isSkippedStressRound(round)) {
      lines.push(`_${SKIPPED_STRESS_ROUND_NOTE}_`);
      lines.push("");
    }
    for (const r of round.responses) {
      const p = snapshot.participants.find((x) => x.id === r.participantId);
      const heading = p
        ? `${p.persona.name} (${p.modelInfo.providerName}/${p.modelInfo.modelId})`
        : r.participantId;
      lines.push(`### ${heading} — ${responseStance(r)}`);
      const body = r.role
        ? stripRoundMarkers(r.content)
        : r.content.replace(/\nCONFIDENCE:\s*\d+\s*$/i, "").trim();
      // Attack blocks and rulings are one field per line; keep them that way in Markdown.
      lines.push(snapshot.engine === "adversarial" ? keepLineBreaks(body, r.role) : body);
      lines.push("");
    }
  }

  if (snapshot.disagreements.length > 0) {
    lines.push("## Disagreements");
    for (const d of snapshot.disagreements) {
      lines.push(`- Round ${d.round}: ${d.label} (severity ${d.severity})`);
    }
    lines.push("");
  }

  if (snapshot.judge) {
    lines.push(`## Judge Synthesis — ${snapshot.judge.providerName} / ${snapshot.judge.modelId}`);
    if (snapshot.judge.cutOff === true) lines.push(`> ${JUDGE_CUT_OFF_NOTE}`, "");
    lines.push(snapshot.judge.content);
    lines.push("");
  }

  if (snapshot.claims && snapshot.claims.contradictions.length > 0) {
    lines.push(
      `## Claim-Level Contradictions — ${snapshot.claims.providerName} / ${snapshot.claims.modelId}`,
    );
    for (const c of snapshot.claims.contradictions) {
      lines.push(`### ${c.claim}`);
      for (const side of c.sides) {
        const names = side.participantIds
          .map((pid) => snapshot.participants.find((p) => p.id === pid)?.persona.name ?? pid)
          .join(", ");
        lines.push(`- **${side.stance}** (${names})`);
        lines.push(`  > ${side.quote}`);
      }
      lines.push("");
    }
  }

  return lines.join("\n");
}

/** What follows a response's heading: its confidence, and in a Red team stress round its role. */
function responseStance(r: RoundResponse): string {
  if (r.role === "attacker") return `attacker — attack confidence ${r.confidence}%`;
  if (r.role === "defender") {
    const verdict = r.error ? null : parseDefenseVerdict(r.content);
    return `defender — ${verdict ? DEFENSE_LABELS[verdict].toLowerCase() : "no verdict stated"} — confidence ${r.confidence}%`;
  }
  return `confidence ${r.confidence}%`;
}

/** The Red team attack ledger as a Markdown section: the tally, then one entry per attack. */
export function ledgerToMarkdown(
  ledger: AttackLedger,
  participants: readonly Participant[],
): string[] {
  const name = (id: string) => participants.find((p) => p.id === id)?.persona.name ?? id;
  const lines: string[] = ["## Attack Ledger"];
  lines.push(`_${formatLedgerTally(summarizeLedger(ledger, participants))}_`);
  lines.push("");
  for (const a of ledger.attacks) {
    lines.push(
      `### ${a.id} — Round ${a.round}: ${name(a.attackerId)} → ${name(a.targetId)}${
        a.severity ? ` (rated ${a.severity})` : ""
      }`,
    );
    const check = quoteCheck(a);
    if (check === "none") {
      lines.push("_The attacker quoted no claim._");
    } else {
      lines.push(`> ${a.quote}`);
      lines.push("");
      lines.push(
        check === "found"
          ? `_Quote found in ${name(a.targetId)}'s ${
              a.quoteRound !== undefined ? `round ${a.quoteRound} statement` : "statements"
            }._`
          : check === "tooShort"
            ? `_Quote too short to check against ${name(a.targetId)}'s statements._`
            : `_Quote not found in ${name(a.targetId)}'s statements._`,
      );
    }
    lines.push("");
    if (a.argument) {
      lines.push(`**Attack**: ${a.argument}`);
      lines.push("");
    }
    lines.push(
      `- **${name(a.targetId)} answered**: ${a.defense ? DEFENSE_LABELS[a.defense] : "no verdict stated"}`,
    );
    lines.push(
      `- **Seats that took no part ruled**: ${
        a.rulings.length > 0
          ? a.rulings.map((r) => `${name(r.participantId)}: ${RULING_LABELS[r.ruling]}`).join("; ")
          : "no ruling stated"
      }`,
    );
    lines.push(`- **Outcome**: ${OUTCOME_LABELS[a.outcome].label}`);
    lines.push("");
  }
  for (const { round, attackerId } of ledger.unparsedRounds) {
    lines.push(`- Round ${round}: no attack by ${name(attackerId)} could be recorded.`);
  }
  if (ledger.dropped > 0) {
    lines.push(
      `- ${ledger.dropped} attack ${ledger.dropped === 1 ? "block was" : "blocks were"} left out (no identifiable target, a target with nothing on record, or a second attack on the same seat in one round).`,
    );
  }
  if (ledger.unparsedRounds.length > 0 || ledger.dropped > 0) lines.push("");
  return lines;
}

// ── Snapshot → JSON ────────────────────────────────────────

/**
 * The snapshot as JSON. A Red team ledger is written as the transcript
 * gives it, as everywhere else a saved run is shown: the copy a record
 * carries is not read.
 */
export function snapshotToJSON(snapshot: SessionSnapshot): string {
  const out: SessionSnapshot = { ...snapshot };
  delete out.attackLedger;
  const ledger = ledgerFromTranscript(snapshot.participants, snapshot.rounds);
  if (ledger) out.attackLedger = ledger;
  // The earlier turns as a run would be given them, not as the record spells them.
  delete out.thread;
  const thread = sanitizeThread(snapshot.thread);
  if (thread.length > 0) out.thread = thread;
  return JSON.stringify(out, null, 2);
}

// ── Snapshot ↔ URL hash ────────────────────────────────────

/**
 * Encode to a base64url payload. Uses `CompressionStream` when
 * available to keep the URL short, falls back to plain base64
 * otherwise.
 */
export async function encodeSnapshotToHash(snapshot: SessionSnapshot): Promise<string> {
  const json = JSON.stringify(snapshot);
  const bytes = new TextEncoder().encode(json);

  // Attempt compression
  const gz = await maybeCompress(bytes);
  const payload = gz ?? bytes;
  const marker = gz ? "c" : "r";
  const base64 = bytesToBase64Url(payload);
  return `${HASH_KEY}=${marker}${base64}`;
}

/** Reverse of encodeSnapshotToHash. Returns null on any failure. */
export async function decodeSnapshotFromHash(hash: string): Promise<SessionSnapshot | null> {
  try {
    const trimmed = hash.replace(/^#/, "");
    const params = new URLSearchParams(trimmed);
    const value = params.get(HASH_KEY);
    if (!value) return null;
    const marker = value[0];
    const encoded = value.slice(1);
    const bytes = base64UrlToBytes(encoded);
    let raw: Uint8Array;
    if (marker === "c") {
      const decompressed = await maybeDecompress(bytes);
      if (!decompressed) return null;
      raw = decompressed;
    } else {
      raw = bytes;
    }
    const json = new TextDecoder().decode(raw);
    const parsed = JSON.parse(json) as SessionSnapshot;
    if (parsed.v !== 1 || !Array.isArray(parsed.rounds)) return null;
    return parsed;
  } catch {
    return null;
  }
}

// ── Compression helpers ────────────────────────────────────

type CompressionStreamCtor = new (format: string) => {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
};
type DecompressionStreamCtor = new (format: string) => {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
};

function getCompressionCtor(): CompressionStreamCtor | null {
  const g = globalThis as unknown as { CompressionStream?: CompressionStreamCtor };
  return typeof g.CompressionStream === "function" ? g.CompressionStream : null;
}

function getDecompressionCtor(): DecompressionStreamCtor | null {
  const g = globalThis as unknown as { DecompressionStream?: DecompressionStreamCtor };
  return typeof g.DecompressionStream === "function" ? g.DecompressionStream : null;
}

async function maybeCompress(bytes: Uint8Array): Promise<Uint8Array | null> {
  const Ctor = getCompressionCtor();
  if (!Ctor) return null;
  try {
    const cs = new Ctor("deflate-raw");
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const out = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(out);
  } catch {
    return null;
  }
}

async function maybeDecompress(bytes: Uint8Array): Promise<Uint8Array | null> {
  const Ctor = getDecompressionCtor();
  if (!Ctor) return null;
  try {
    const ds = new Ctor("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const out = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(out);
  } catch {
    return null;
  }
}

// ── base64url ──────────────────────────────────────────────

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  // `btoa` is available in both browser and Node 18+
  const base64 =
    typeof btoa === "function" ? btoa(binary) : Buffer.from(binary, "binary").toString("base64");
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(b64: string): Uint8Array {
  const padded = b64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64.length + 3) % 4);
  const binary =
    typeof atob === "function" ? atob(padded) : Buffer.from(padded, "base64").toString("binary");
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// ── Browser file download ──────────────────────────────────

export function downloadBlob(filename: string, data: string, mime: string): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function snapshotFilename(snapshot: SessionSnapshot, ext: string): string {
  const stamp = new Date(snapshot.createdAt).toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const slug =
    snapshot.prompt
      .slice(0, 40)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "session";
  return `roundtable-${slug}-${stamp}.${ext}`;
}
