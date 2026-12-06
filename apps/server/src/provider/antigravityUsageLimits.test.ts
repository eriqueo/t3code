import { describe, expect, it } from "vite-plus/test";

import {
  antigravityUsageToLimits,
  parseAntigravityOAuthTokenIdentity,
} from "./antigravityUsageLimits.ts";

const checkedAt = "2026-11-29T17:50:00.000Z";

// Trimmed from `agy -p /usage --output-format json` (agy 1.5.19).
const groups = [
  {
    name: "Gemini Models",
    description: "Models within this group: Gemini 4 Neon, Orchestrator (Neon), Gemini 3.8 Flash",
    buckets: [
      {
        id: "gemini-weekly",
        window: "weekly",
        remaining_fraction: 0.54,
        reset_time: "2026-12-05T21:19:42Z",
      },
      {
        id: "gemini-5h",
        window: "5h",
        remaining_fraction: 0.775,
        reset_time: "2026-11-30T03:56:28Z",
      },
    ],
  },
  {
    name: "Claude and GPT models",
    description: "Models within this group: Claude Opus 5.5, GPT-OSS 120B",
    buckets: [
      { id: "3p-5h", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
    ],
  },
];

const models = [
  { slug: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
  { slug: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
  { slug: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
  { slug: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
  { slug: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
];

describe("antigravityUsageToLimits", () => {
  it("maps each group's buckets to model-scoped bars", () => {
    expect(antigravityUsageToLimits(groups, models, checkedAt)).toEqual({
      checkedAt,
      windows: [
        {
          id: "3p-5h",
          kind: "session",
          label: "Session · Claude and GPT",
          modelIds: ["claude-opus-5-5-high", "gpt-oss-120b-medium"],
          usedPercent: 0,
          windowDurationMins: 300,
        },
        {
          id: "gemini-5h",
          kind: "session",
          label: "Session · Gemini",
          modelIds: [
            "gemini-4-neon-high",
            "gemini-pro-orchestrator-neon",
            "gemini-pro-orchestrator",
          ],
          usedPercent: 22.499999999999996,
          resetsAt: "2026-11-30T03:56:28.000Z",
          windowDurationMins: 300,
        },
        {
          id: "gemini-weekly",
          kind: "weekly",
          label: "Weekly · Gemini",
          modelIds: [
            "gemini-4-neon-high",
            "gemini-pro-orchestrator-neon",
            "gemini-pro-orchestrator",
          ],
          usedPercent: 46,
          resetsAt: "2026-12-05T21:19:42.000Z",
          windowDurationMins: 10080,
        },
      ],
    });
  });

  it("extracts email and stable credentialFingerprint so linked machines share one account row", () => {
    const laptop = parseAntigravityOAuthTokenIdentity(
      JSON.stringify({
        id_token_email: " Eric@Example.com ",
        token: { refresh_token: "laptop-refresh" },
      }),
    );
    const work = parseAntigravityOAuthTokenIdentity(
      JSON.stringify({
        id_token_email: "eric@example.com",
        token: { refresh_token: "work-refresh" },
      }),
    );
    expect(laptop.email).toBe("Eric@Example.com");
    expect(laptop.credentialFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(laptop.credentialFingerprint).toBe(work.credentialFingerprint);

    const tokenOnly = parseAntigravityOAuthTokenIdentity(
      JSON.stringify({ token: { refresh_token: "same-token" } }),
    );
    expect(tokenOnly.email).toBeUndefined();
    expect(tokenOnly.credentialFingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("leaves modelIds unset only when no group matches any known model, and isolates unrelated empty groups", () => {
    const allUnmatched = antigravityUsageToLimits(
      [
        {
          name: "Experimental Models",
          description: "Models within this group: Unknown Model X",
          buckets: [
            {
              id: "exp-5h",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-06T00:00:00Z",
            },
          ],
        },
      ],
      models,
      checkedAt,
    );
    expect(allUnmatched.windows).toEqual([
      {
        id: "exp-5h",
        kind: "session",
        label: "Session · Experimental",
        usedPercent: 100,
        resetsAt: "2026-12-06T00:00:00.000Z",
        windowDurationMins: 300,
      },
    ]);

    const mixed = antigravityUsageToLimits(
      [
        groups[0]!,
        {
          name: "Experimental Models",
          description: "Models within this group: Unknown Model X",
          buckets: [
            {
              id: "exp-5h",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-06T00:00:00Z",
            },
          ],
        },
      ],
      models,
      checkedAt,
    );
    const expWindow = mixed.windows.find((w) => w.id === "exp-5h");
    expect(expWindow?.modelIds).toEqual([]);
  });
});
