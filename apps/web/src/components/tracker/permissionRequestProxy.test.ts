import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  fetchTrackerGrant,
  requestTrackerGrantDecision,
  type TrackerPermissionGrant,
} from "./trackerEricProxy";

const ENV_ID = EnvironmentId.make("env-test-1");

/** Exact flat JSON shape emitted by Tracker `GrantRow::to_public`. */
function makeTrackerPayload(
  status: TrackerPermissionGrant["status"] = "pending",
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    grantId: "grant-test-1",
    enforcer: "firestore-broker",
    action: "write",
    resource: "projects/p/databases/(default)/documents/jobs/123",
    threadId: "thread-1",
    host: "hwc-work",
    project: null,
    reason: "Write job status",
    status,
    storedStatus: status === "exhausted" || status === "expired" ? "approved" : status,
    ttlSeconds: 14400,
    maxUses: 2,
    uses: status === "exhausted" ? 2 : 0,
    remainingUses: status === "exhausted" ? 0 : 2,
    scopeHash: "scope-hash-abc123",
    createdAt: 1796850000,
    approvedAt:
      status === "approved" || status === "revoked" || status === "exhausted" ? 1796850060 : null,
    expiresAt: status === "approved" ? 1796864460 : null,
    deniedAt: status === "denied" ? 1796850060 : null,
    revokedAt: status === "revoked" ? 1796850300 : null,
    decidedBy: status === "pending" ? null : "eric",
    decisionNote: null,
  };
}

function setBrowserHttpsWindow() {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { protocol: "https:" },
      desktopBridge: undefined,
    },
  });
}

describe("permissionRequest trackerEricProxy client", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses responses without X-Hwc-Tracker-Proxy: 1 marker (no false success)", async () => {
    setBrowserHttpsWindow();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(makeTrackerPayload("approved")), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await expect(
      requestTrackerGrantDecision(ENV_ID, "grant-test-1", "approve", {
        expectedScopeHash: "scope-hash-abc123",
      }),
    ).rejects.toThrow(/proxy marker missing/i);
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("approves with expectedScopeHash, denies, and revokes through /api/tracker-eric/v1/grants/*", async () => {
    setBrowserHttpsWindow();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeTrackerPayload("approved")), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Hwc-Tracker-Proxy": "1",
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeTrackerPayload("denied")), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Hwc-Tracker-Proxy": "1",
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeTrackerPayload("revoked")), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Hwc-Tracker-Proxy": "1",
          },
        }),
      );

    const approved = await requestTrackerGrantDecision(ENV_ID, "grant-test-1", "approve", {
      expectedScopeHash: "scope-hash-abc123",
      ttlSeconds: 1800,
    });
    expect(approved.id).toBe("grant-test-1");
    expect(approved.status).toBe("approved");
    expect(approved.expiresAt).toBe(new Date(1796864460 * 1000).toISOString());
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/tracker-eric/v1/grants/grant-test-1/approve");
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toEqual({
      expectedScopeHash: "scope-hash-abc123",
      ttlSeconds: 1800,
    });

    const denied = await requestTrackerGrantDecision(ENV_ID, "grant-test-1", "deny");
    expect(denied.status).toBe("denied");
    expect(fetchSpy.mock.calls[1]?.[0]).toBe("/api/tracker-eric/v1/grants/grant-test-1/deny");

    const revoked = await requestTrackerGrantDecision(ENV_ID, "grant-test-1", "revoke");
    expect(revoked.status).toBe("revoked");
    expect(fetchSpy.mock.calls[2]?.[0]).toBe("/api/tracker-eric/v1/grants/grant-test-1/revoke");
  });

  it("reconciles authoritative state when POST fails ambiguously after Tracker applied decision", async () => {
    setBrowserHttpsWindow();
    vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("socket hang up"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeTrackerPayload("approved")), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Hwc-Tracker-Proxy": "1",
          },
        }),
      );

    const grant = await requestTrackerGrantDecision(ENV_ID, "grant-test-1", "approve", {
      expectedScopeHash: "scope-hash-abc123",
    });
    expect(grant.status).toBe("approved");
  });

  it("fetches authoritative flat Tracker grant state including exhausted status", async () => {
    setBrowserHttpsWindow();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify(makeTrackerPayload("exhausted")), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "X-Hwc-Tracker-Proxy": "1",
        },
      }),
    );

    const grant = await fetchTrackerGrant(ENV_ID, "grant-test-1");
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/tracker-eric/v1/grants/grant-test-1");
    expect(grant.id).toBe("grant-test-1");
    expect(grant.status).toBe("exhausted");
    expect(grant.uses).toBe(2);
  });
});
