import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../rpc/atomRegistry";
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

  it("falls over to a linked Caddy-proxied environment in desktop mode when the local HTTPS route lacks the proxy marker", async () => {
    const localEnv = EnvironmentId.make("env-laptop");
    const workEnv = EnvironmentId.make("env-work");
    const fetchTrackerEricProxy = vi
      .fn()
      .mockResolvedValueOnce({
        status: 404,
        ok: false,
        proxyHeader: null,
        text: "Not Found",
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        proxyHeader: "1",
        text: JSON.stringify(makeTrackerPayload("approved")),
      });

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        location: { protocol: "http:" },
        desktopBridge: { fetchTrackerEricProxy },
      },
    });
    vi.spyOn(appAtomRegistry, "get").mockReturnValue({
      entries: new Map([
        [
          localEnv,
          {
            enabled: true,
            target: {
              _tag: "PrimaryConnectionTarget",
              httpBaseUrl: "https://hwc-laptop.example.ts.net/",
            },
            profile: Option.none(),
          },
        ],
        [
          workEnv,
          {
            enabled: true,
            target: {
              _tag: "PrimaryConnectionTarget",
              httpBaseUrl: "https://t3-work.example.test/",
            },
            profile: Option.none(),
          },
        ],
      ]),
    } as never);

    const approved = await requestTrackerGrantDecision(localEnv, "grant-test-1", "approve", {
      expectedScopeHash: "scope-hash-abc123",
    });

    expect(approved.status).toBe("approved");
    expect(fetchTrackerEricProxy).toHaveBeenCalledTimes(2);
    expect(fetchTrackerEricProxy.mock.calls[0]?.[0]).toMatchObject({
      origin: "https://hwc-laptop.example.ts.net",
      path: "/api/tracker-eric/v1/grants/grant-test-1/approve",
      method: "POST",
    });
    expect(fetchTrackerEricProxy.mock.calls[1]?.[0]).toMatchObject({
      origin: "https://t3-work.example.test",
      path: "/api/tracker-eric/v1/grants/grant-test-1/approve",
      method: "POST",
    });
  });

  it("does not fail over when the primary environment returns a verified proxy error", async () => {
    const localEnv = EnvironmentId.make("env-work-primary");
    const backupEnv = EnvironmentId.make("env-home-backup");
    const fetchTrackerEricProxy = vi
      .fn()
      .mockResolvedValueOnce({
        status: 409,
        ok: false,
        proxyHeader: "1",
        text: JSON.stringify({ error: "grant already decided" }),
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        proxyHeader: "1",
        text: JSON.stringify(makeTrackerPayload("denied")),
      });

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        location: { protocol: "http:" },
        desktopBridge: { fetchTrackerEricProxy },
      },
    });
    vi.spyOn(appAtomRegistry, "get").mockReturnValue({
      entries: new Map([
        [
          localEnv,
          {
            enabled: true,
            target: {
              _tag: "PrimaryConnectionTarget",
              httpBaseUrl: "https://t3-work.example.test/",
            },
            profile: Option.none(),
          },
        ],
        [
          backupEnv,
          {
            enabled: true,
            target: {
              _tag: "PrimaryConnectionTarget",
              httpBaseUrl: "https://t3.example.test/",
            },
            profile: Option.none(),
          },
        ],
      ]),
    } as never);

    await expect(
      requestTrackerGrantDecision(localEnv, "grant-test-1", "approve", {
        expectedScopeHash: "scope-hash-abc123",
      }),
    ).rejects.toThrow("grant already decided");
    // 1 POST to primary (verified 409) + 1 GET reconcile to primary (no call to backup).
    expect(fetchTrackerEricProxy).toHaveBeenCalledTimes(2);
    expect(
      fetchTrackerEricProxy.mock.calls.every(
        ([call]) => call.origin === "https://t3-work.example.test",
      ),
    ).toBe(true);
  });

  it("falls back to canonical Caddy Tracker proxy origins when the desktop catalog only has Tailscale Serve URLs", async () => {
    const localEnv = EnvironmentId.make("env-laptop-only");
    const fetchTrackerEricProxy = vi
      .fn()
      .mockResolvedValueOnce({
        status: 404,
        ok: false,
        proxyHeader: null,
        text: "Not Found",
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        proxyHeader: "1",
        text: JSON.stringify(makeTrackerPayload("approved")),
      });

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        location: { protocol: "http:" },
        desktopBridge: { fetchTrackerEricProxy },
      },
    });
    vi.spyOn(appAtomRegistry, "get").mockReturnValue({
      entries: new Map([
        [
          localEnv,
          {
            enabled: true,
            target: {
              _tag: "PrimaryConnectionTarget",
              httpBaseUrl: "https://hwc-laptop.ocelot-wahoo.ts.net/",
            },
            profile: Option.none(),
          },
        ],
      ]),
    } as never);

    const approved = await requestTrackerGrantDecision(localEnv, "grant-test-1", "approve", {
      expectedScopeHash: "scope-hash-abc123",
    });

    expect(approved.status).toBe("approved");
    expect(fetchTrackerEricProxy).toHaveBeenCalledTimes(2);
    expect(fetchTrackerEricProxy.mock.calls[0]?.[0]).toMatchObject({
      origin: "https://hwc-laptop.ocelot-wahoo.ts.net",
      path: "/api/tracker-eric/v1/grants/grant-test-1/approve",
      method: "POST",
    });
    expect(fetchTrackerEricProxy.mock.calls[1]?.[0]).toMatchObject({
      origin: "https://t3-work.hwc.iheartwoodcraft.com",
      path: "/api/tracker-eric/v1/grants/grant-test-1/approve",
      method: "POST",
    });
  });
});
