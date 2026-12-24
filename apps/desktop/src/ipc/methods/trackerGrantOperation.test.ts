import { afterEach, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { trackerGrantOperation } from "./trackerGrantOperation.ts";

afterEach(() => vi.unstubAllGlobals());

it.effect("only sends the scope-bound decision to the operator endpoint", () =>
  Effect.gen(function* () {
    const grant = {
      grantId: "pg_1",
      enforcer: "example",
      action: "write",
      resource: "doc",
      ttlSeconds: 900,
      scopeHash: "scope",
      maxUses: 1,
      reason: "test",
      status: "approved",
    };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        Response.json(
          { ...grant, claimSecret: "private" },
          { headers: { "X-Hwc-Tracker-Proxy": "1" } },
        ),
      );
    vi.stubGlobal("fetch", fetch);
    const decision = {
      decision: "approve" as const,
      expectedScopeHash: grant.scopeHash,
      ttlSeconds: 900,
    };
    const result = yield* trackerGrantOperation.handler({ grantId: grant.grantId, ...decision });
    expect(result).toEqual({ grants: [grant] });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://t3-work.hwc.iheartwoodcraft.com/api/tracker-eric/v2/grants/pg_1/decision",
    );
    expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error" });
    expect(JSON.parse(String(init?.body))).toEqual(decision);
    expect(new Headers(init?.headers).get("Origin")).toBe(new URL(String(url)).origin);
  }),
);

it.effect("refuses unmarked responses and invalid grant paths without retrying", () =>
  Effect.gen(function* () {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ grants: [] }));
    vi.stubGlobal("fetch", fetch);
    expect(Exit.isFailure(yield* Effect.exit(trackerGrantOperation.handler("pending")))).toBe(true);
    expect(
      Exit.isFailure(
        yield* Effect.exit(
          trackerGrantOperation.handler({ grantId: "../other", decision: "deny" }),
        ),
      ),
    ).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]![0])).toContain("/api/tracker-eric/v2/grants?status=pending");
  }),
);
