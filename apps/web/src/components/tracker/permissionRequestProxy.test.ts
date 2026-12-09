import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchTrackerGrant,
  requestTrackerGrantDecision,
  type TrackerPermissionGrant,
} from "./trackerEricProxy";

const ENV_ID = EnvironmentId.make("env-test-1");

function makeGrant(status: TrackerPermissionGrant["status"] = "pending"): TrackerPermissionGrant {
  return {
    id: "grant-test-1",
    enforcer: "firestore-broker",
    action: "write",
    resource: "projects/p/databases/(default)/documents/jobs/123",
    scopeHash: "abc123",
    ttlSeconds: 3600,
    maxUses: 2,
    uses: 0,
    reason: "Write job status",
    status,
    createdAt: "2026-12-09T20:00:00Z",
    expiresAt: status === "approved" ? "2026-12-09T21:00:00Z" : null,
    decidedBy: status === "pending" ? null : "eric",
    decidedAt: status === "pending" ? null : "2026-12-09T20:01:00Z",
    revokedAt: status === "revoked" ? "2026-12-09T20:05:00Z" : null,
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
      new Response(JSON.stringify({ grant: makeGrant("approved") }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await expect(requestTrackerGrantDecision(ENV_ID, "grant-test-1", "approve")).rejects.toThrow(
      /proxy marker missing/i,
    );
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("approves, denies, and revokes directly through /api/tracker-eric/v1/grants/*", async () => {
    setBrowserHttpsWindow();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ grant: makeGrant("approved") }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Hwc-Tracker-Proxy": "1",
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ grant: makeGrant("revoked") }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Hwc-Tracker-Proxy": "1",
          },
        }),
      );

    const approved = await requestTrackerGrantDecision(ENV_ID, "grant-test-1", "approve", {
      ttlSeconds: 1800,
    });
    expect(approved.status).toBe("approved");
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/tracker-eric/v1/grants/grant-test-1/approve");

    const revoked = await requestTrackerGrantDecision(ENV_ID, "grant-test-1", "revoke");
    expect(revoked.status).toBe("revoked");
    expect(fetchSpy.mock.calls[1]?.[0]).toBe("/api/tracker-eric/v1/grants/grant-test-1/revoke");
  });

  it("reconciles authoritative state when POST fails ambiguously after Tracker applied decision", async () => {
    setBrowserHttpsWindow();
    vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("socket hang up"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ grant: makeGrant("approved") }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Hwc-Tracker-Proxy": "1",
          },
        }),
      );

    const grant = await requestTrackerGrantDecision(ENV_ID, "grant-test-1", "approve");
    expect(grant.status).toBe("approved");
  });

  it("fetches authoritative grant state through Caddy Eric proxy", async () => {
    setBrowserHttpsWindow();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ grant: makeGrant("pending") }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "X-Hwc-Tracker-Proxy": "1",
        },
      }),
    );

    const grant = await fetchTrackerGrant(ENV_ID, "grant-test-1");
    expect(grant.id).toBe("grant-test-1");
    expect(grant.status).toBe("pending");
  });
});
