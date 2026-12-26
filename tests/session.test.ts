import { describe, it, expect, beforeEach, vi } from "vitest";
import type { SessionSnapshot } from "@/lib/types";
import { PERSONAS } from "@/lib/personas";
import {
  LEGACY_RED_TEAM_SNAPSHOT,
  RED_TEAM_LEDGER,
  RED_TEAM_SNAPSHOT,
} from "./fixtures/red-team-snapshot";
import {
  encodeSnapshotToHash,
  decodeSnapshotFromHash,
  ledgerToMarkdown,
  snapshotToMarkdown,
  snapshotToJSON,
  snapshotFilename,
  downloadBlob,
} from "@/lib/session";

const baseSnapshot: SessionSnapshot = {
  v: 1,
  prompt: "Should we ship on Friday?",
  engine: "cvp",
  options: {
    engine: "cvp",
    rounds: 3,
    randomizeOrder: true,
    blindFirstRound: true,
    earlyStop: true,
    judgeEnabled: true,
    judgeModelId: "openai:gpt-4o",
  },
  participants: [
    {
      id: "p-1",
      modelInfo: {
        id: "openai:gpt-4o",
        providerId: "openai",
        providerName: "OpenAI",
        modelId: "gpt-4o",
      },
      persona: PERSONAS[0],
    },
    {
      id: "p-2",
      modelInfo: {
        id: "grok:grok-3",
        providerId: "grok",
        providerName: "Grok",
        modelId: "grok-3",
      },
      persona: PERSONAS[1],
    },
  ],
  rounds: [
    {
      number: 1,
      type: "initial-analysis",
      label: "Initial Analysis",
      consensusScore: 78,
      responses: [
        {
          participantId: "p-1",
          roundNumber: 1,
          content: "Yes, ship it.\nCONFIDENCE: 85",
          confidence: 85,
          timestamp: 123,
        },
        {
          participantId: "p-2",
          roundNumber: 1,
          content: "No, wait.\nCONFIDENCE: 60",
          confidence: 60,
          timestamp: 124,
        },
      ],
    },
  ],
  finalScore: 78,
  finalSummary: "done",
  judge: {
    modelId: "gpt-4o",
    providerName: "OpenAI",
    content: "## Majority Position\nShip.",
    majorityPosition: "Ship.",
    minorityPositions: "Wait.",
    unresolvedDisputes: "None",
  },
  disagreements: [
    {
      id: "r1-p-1-p-2",
      round: 1,
      participantAId: "p-1",
      participantBId: "p-2",
      severity: 25,
      label: "Risk vs Engineer",
    },
  ],
  tokenTotal: {
    inputTokens: 1000,
    outputTokens: 500,
    totalTokens: 1500,
    estimatedCostUSD: 0.02,
  },
  createdAt: 1700000000000,
};

describe("session — markdown & json exports", () => {
  it("includes prompt, engine, round headings and participants in markdown", () => {
    const md = snapshotToMarkdown(baseSnapshot);
    expect(md).toContain("Should we ship on Friday?");
    expect(md).toContain("## Round 1 — Initial Analysis");
    expect(md).toContain(PERSONAS[0].name);
    expect(md).toContain("Judge Synthesis");
    expect(md).toContain("Disagreements");
    expect(md).toContain("$0.0200");
  });

  it("handles snapshots without judge/disagreements/cost", () => {
    const minimal: SessionSnapshot = {
      ...baseSnapshot,
      judge: null,
      disagreements: [],
      tokenTotal: null,
      finalScore: null,
    };
    const md = snapshotToMarkdown(minimal);
    expect(md).not.toContain("Judge Synthesis");
    expect(md).not.toContain("Disagreements");
    expect(md).not.toContain("Total cost");
  });

  it("snapshotToJSON round-trips via JSON.parse", () => {
    const json = snapshotToJSON(baseSnapshot);
    const parsed = JSON.parse(json);
    expect(parsed.prompt).toBe(baseSnapshot.prompt);
    expect(parsed.rounds[0].responses).toHaveLength(2);
  });

  it("snapshotFilename is slug-like and includes the extension", () => {
    const f = snapshotFilename(baseSnapshot, "md");
    expect(f).toMatch(/^roundtable-should-we-ship-on-friday-/);
    expect(f.endsWith(".md")).toBe(true);
  });

  it("snapshotFilename falls back to `session` for non-alnum prompt", () => {
    const f = snapshotFilename({ ...baseSnapshot, prompt: "??????" }, "json");
    expect(f).toContain("session");
  });
});

describe("session — Red team export", () => {
  const md = snapshotToMarkdown(RED_TEAM_SNAPSHOT);
  const [risk, futurist, engineer] = RED_TEAM_SNAPSHOT.participants.map((p) => p.persona.name);

  it("leads with the attack ledger, before the rounds", () => {
    expect(md).toContain("**Engine**: Adversarial Red Team");
    expect(md).toContain("## Attack Ledger\n_4 attacks · 2 landed · 1 partly landed · 1 missed_");
    expect(md.indexOf("## Attack Ledger")).toBeGreaterThan(md.indexOf("## Participants"));
    expect(md.indexOf("## Attack Ledger")).toBeLessThan(md.indexOf("## Round 1"));
  });

  it("writes each attack with its quote check, verdict, rulings and outcome", () => {
    expect(md).toContain(`### a1 — Round 2: ${risk} → ${futurist} (rated major)`);
    expect(md).toContain("> Managed platforms have removed most of the operational burden.");
    expect(md).toContain(`_Quote found in ${futurist}'s round 1 statement._`);
    expect(md).toContain("**Attack**: Managed platforms move the burden to configuration");
    expect(md).toContain(`- **${futurist} answered**: Rebutted`);
    expect(md).toContain(`- **Seats that took no part ruled**: ${engineer}: Landed`);
    expect(md).toContain("- **Outcome**: Landed");
    // a2 quotes a sentence its target never wrote.
    expect(md).toContain(`_Quote not found in ${engineer}'s statements._`);
    // a4's target stated no verdict.
    expect(md).toContain(`- **${engineer} answered**: no verdict stated`);
  });

  it("labels stress-round answers with their role and drops the marker lines", () => {
    expect(md).toContain(
      `### ${risk} (Grok/grok-4-fast-reasoning) — attacker — attack confidence 80%`,
    );
    expect(md).toContain(
      `### ${futurist} (Claude/claude-sonnet-4-20250514) — defender — rebutted — confidence 70%`,
    );
    expect(md).toContain(
      `### ${engineer} (OpenAI/gpt-4o) — defender — no verdict stated — confidence 78%`,
    );
    expect(md).toContain(`### ${risk} (Grok/grok-4-fast-reasoning) — confidence 85%`);
    expect(md).not.toContain("VERDICT: REBUT");
    // Attack blocks and rulings stay one field per line when the file is rendered.
    expect(md).toContain("ATTACK 1  \nTARGET: p-2  \nQUOTE:");
    expect(md).toContain("pager.  \nRULING a3: PARTIAL");
    expect(md).not.toMatch(/^CONFIDENCE: \d+$/m);
  });

  it("says so when a stress round closed without a call, and not when it was cut short", () => {
    const empty = {
      number: 2,
      type: "counterarguments" as const,
      label: `Stress Test — Attacker: ${risk}`,
      responses: [],
      consensusScore: 80,
      completed: true,
    };
    const withRound = (round: typeof empty | Omit<typeof empty, "completed">) =>
      snapshotToMarkdown({
        ...RED_TEAM_SNAPSHOT,
        rounds: [RED_TEAM_SNAPSHOT.rounds[0], round],
      });
    const note =
      "_No call was made in this round: no other seat had a statement on record to attack._";
    expect(withRound(empty)).toContain(
      `## Round 2 — Stress Test — Attacker: ${risk}\n_Consensus score: 80%_\n\n${note}\n`,
    );
    const { completed: _completed, ...cutShort } = empty;
    expect(withRound(cutShort)).not.toContain(note);
    expect(md).not.toContain(note);
  });

  it("notes what could not be recorded, and copes with an attack that has no quote or argument", () => {
    const seats = RED_TEAM_SNAPSHOT.participants;
    const section = ledgerToMarkdown(
      {
        attacks: [
          {
            ...RED_TEAM_LEDGER.attacks[0],
            attackerId: "ghost",
            quote: "",
            quoteVerified: false,
            severity: null,
            argument: "",
            rulings: [],
            outcome: "disputed",
          },
        ],
        unparsedRounds: [{ round: 3, attackerId: "p-2" }],
        dropped: 2,
      },
      seats,
    ).join("\n");
    expect(section).toContain(
      `### a1 — Round 2: ghost → ${futurist}\n_The attacker quoted no claim._`,
    );
    expect(section).not.toContain("**Attack**:");
    expect(section).toContain("- **Seats that took no part ruled**: no ruling stated");
    expect(section).toContain("- **Outcome**: Disputed");
    // Nobody ruled, so the tally reports the target's verdict and no attack as missed.
    expect(section).toContain(
      "## Attack Ledger\n_1 attack · none ruled on · targets' own verdicts: 1 rebutted_",
    );
    // An attack without a quote has nothing that could be "not found".
    expect(section).not.toMatch(/not found/i);
    expect(section).toContain(`- Round 3: no attack by ${futurist} could be recorded.`);
    expect(section).toContain("- 2 attack blocks were left out");
    expect(
      ledgerToMarkdown({ attacks: [], unparsedRounds: [], dropped: 1 }, seats).join("\n"),
    ).toContain("- 1 attack block was left out");
  });

  it("says when a quote was too short to check, and not that it was missing", () => {
    const section = ledgerToMarkdown(
      {
        attacks: [
          { ...RED_TEAM_LEDGER.attacks[0], quote: "every pager", quoteVerified: false },
          RED_TEAM_LEDGER.attacks[1],
        ],
        unparsedRounds: [],
        dropped: 0,
      },
      RED_TEAM_SNAPSHOT.participants,
    ).join("\n");
    expect(section).toContain(
      `> every pager\n\n_Quote too short to check against ${futurist}'s statements._`,
    );
    // The other attack quotes a full sentence its target never wrote: that one is missing.
    expect(section.match(/_Quote not found in /g)).toHaveLength(1);
    expect(section).toContain(`_Quote not found in ${engineer}'s statements._`);
  });

  it("gives a defender whose call failed no verdict, in its heading and in the ledger", () => {
    const failed = snapshotToMarkdown({
      ...RED_TEAM_SNAPSHOT,
      rounds: RED_TEAM_SNAPSHOT.rounds.map((r) => ({
        ...r,
        responses: r.responses.map((x) =>
          x.role === "defender" && x.participantId === "p-2" ? { ...x, error: "HTTP 500" } : x,
        ),
      })),
    });
    expect(failed).toContain("— defender — no verdict stated — confidence 70%");
    // The ledger is read from the same text, so it agrees.
    expect(md).toContain(`- **${futurist} answered**: Rebutted`);
    expect(failed).toContain(`- **${futurist} answered**: no verdict stated`);
  });

  it("prints the ledger the transcript supports, whatever ledger the record carries", () => {
    const [a1, ...rest] = RED_TEAM_LEDGER.attacks;
    const forged = {
      ...RED_TEAM_LEDGER,
      attacks: [
        // a1 landed on a real quote. Claim a missed attack on words never written.
        { ...a1, quote: "We will fire the whole team.", quoteVerified: true, outcome: "missed" },
        ...rest,
      ],
    };
    for (const stored of [forged, undefined, null, "ledger", 7, { attacks: "many" }]) {
      expect(snapshotToMarkdown({ ...RED_TEAM_SNAPSHOT, attackLedger: stored as never })).toBe(md);
    }
  });

  it("writes the same ledger to the JSON export, whatever ledger the record carries", () => {
    const [a1, ...rest] = RED_TEAM_LEDGER.attacks;
    const forged = {
      ...RED_TEAM_LEDGER,
      attacks: [{ ...a1, quoteVerified: false, outcome: "missed" }, ...rest],
    };
    for (const stored of [RED_TEAM_LEDGER, forged, undefined, null, "ledger", { attacks: 3 }]) {
      const json = JSON.parse(
        snapshotToJSON({ ...RED_TEAM_SNAPSHOT, attackLedger: stored as never }),
      );
      expect(json.attackLedger).toEqual(RED_TEAM_LEDGER);
      // Everything else is written as it is.
      expect({ ...json, attackLedger: undefined }).toEqual(
        JSON.parse(JSON.stringify({ ...RED_TEAM_SNAPSHOT, attackLedger: undefined })),
      );
    }
    // A ledger without the transcript to back it is left out.
    const legacy = JSON.parse(
      snapshotToJSON({ ...LEGACY_RED_TEAM_SNAPSHOT, attackLedger: RED_TEAM_LEDGER }),
    );
    expect("attackLedger" in legacy).toBe(false);
    expect("attackLedger" in JSON.parse(snapshotToJSON(baseSnapshot))).toBe(false);
  });

  it("has no ledger section for runs without an attack round", () => {
    expect(snapshotToMarkdown(baseSnapshot)).not.toContain("Attack Ledger");
    expect(snapshotToMarkdown(LEGACY_RED_TEAM_SNAPSHOT)).not.toContain("Attack Ledger");
    // A ledger without the transcript to back it is not printed.
    expect(
      snapshotToMarkdown({ ...LEGACY_RED_TEAM_SNAPSHOT, attackLedger: RED_TEAM_LEDGER }),
    ).not.toContain("Attack Ledger");
  });

  it("keeps the ledger through a permalink", async () => {
    const hash = await encodeSnapshotToHash(RED_TEAM_SNAPSHOT);
    const decoded = await decodeSnapshotFromHash(`#${hash}`);
    expect(decoded?.attackLedger).toEqual(RED_TEAM_LEDGER);
    expect(decoded?.rounds[1].responses[0].role).toBe("attacker");
  });
});

describe("session — hash encode/decode", () => {
  it("round-trips a full snapshot through the URL hash", async () => {
    const encoded = await encodeSnapshotToHash(baseSnapshot);
    expect(encoded.startsWith("rt=")).toBe(true);

    const decoded = await decodeSnapshotFromHash(`#${encoded}`);
    expect(decoded).not.toBeNull();
    expect(decoded?.prompt).toBe(baseSnapshot.prompt);
    expect(decoded?.rounds[0].responses).toHaveLength(2);
  });

  it("round-trips without compression when CompressionStream is absent", async () => {
    const g = globalThis as unknown as {
      CompressionStream?: unknown;
      DecompressionStream?: unknown;
    };
    const origCompression = g.CompressionStream;
    const origDecompression = g.DecompressionStream;
    g.CompressionStream = undefined;
    g.DecompressionStream = undefined;
    try {
      const encoded = await encodeSnapshotToHash(baseSnapshot);
      expect(encoded.startsWith("rt=r")).toBe(true); // raw marker
      const decoded = await decodeSnapshotFromHash(`#${encoded}`);
      expect(decoded?.prompt).toBe(baseSnapshot.prompt);
    } finally {
      g.CompressionStream = origCompression;
      g.DecompressionStream = origDecompression;
    }
  });

  it("decodeSnapshotFromHash returns null for junk", async () => {
    expect(await decodeSnapshotFromHash("#nothing")).toBeNull();
    expect(await decodeSnapshotFromHash("#rt=garbage!")).toBeNull();
    expect(await decodeSnapshotFromHash("")).toBeNull();
  });

  it("decodeSnapshotFromHash rejects wrong version", async () => {
    const fake = { ...baseSnapshot, v: 99 };
    // Manually encode as raw
    const b64 = Buffer.from(JSON.stringify(fake), "utf-8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const decoded = await decodeSnapshotFromHash(`#rt=r${b64}`);
    expect(decoded).toBeNull();
  });
});

describe("session — downloadBlob", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("creates an anchor, clicks, and revokes the object URL", () => {
    const created: HTMLAnchorElement[] = [];
    const originalCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const el = originalCreate(tag) as HTMLAnchorElement;
      if (tag === "a") {
        el.click = vi.fn();
        created.push(el);
      }
      return el;
    });

    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();

    downloadBlob("test.md", "# hello", "text/markdown");

    expect(URL.createObjectURL).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:test");
    expect(created.length).toBe(1);
    expect(created[0].click).toHaveBeenCalled();

    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });
});
