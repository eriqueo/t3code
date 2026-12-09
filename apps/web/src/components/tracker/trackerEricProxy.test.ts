import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { requestTrackerReleaseDecision, withTrackerEricProxy } from "./trackerEricProxy";

const { readPreparedConnection } = vi.hoisted(() => ({ readPreparedConnection: vi.fn() }));
vi.mock("../../state/session", () => ({ readPreparedConnection }));

const input = {
  workId: "my-project",
  card: { id: "1", title: "Ship", ask: "Ship now?", status: "open", comments: 0 },
  status: "approved" as const,
  comment: "",
};
const answer = () =>
  withTrackerEricProxy((proxy) => proxy.answerCard(input), { protocol: "https:" });
const mockFetch = () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
const revision = (value: string) => Response.json({ revision: value });
const project = (title = input.card.title) =>
  Response.json({ cards: [{ ...input.card, id: 1, title, comments: [] }] });

afterEach(() => {
  vi.unstubAllGlobals();
  readPreparedConnection.mockReset();
});

it.each(["http:", "file:"])("answers via desktop IPC from a %s renderer", async (protocol) => {
  const environmentId = EnvironmentId.make("tracker-environment");
  const origin = "https://t3-work.example.test";
  readPreparedConnection.mockReturnValue({ httpBaseUrl: `${origin}/` });
  const fetchTrackerEricProxy = vi
    .fn()
    .mockResolvedValueOnce({
      status: 200,
      ok: true,
      proxyHeader: "1",
      text: await revision("r1").text(),
    })
    .mockResolvedValueOnce({
      status: 200,
      ok: true,
      proxyHeader: "1",
      text: await project().text(),
    })
    .mockResolvedValueOnce({ status: 200, ok: true, proxyHeader: "1", text: "{}" });
  vi.stubGlobal("window", { location: { protocol }, desktopBridge: { fetchTrackerEricProxy } });
  const fetch = mockFetch();

  await expect(
    withTrackerEricProxy((proxy) => proxy.answerCard(input), { environmentId }),
  ).resolves.toBe(true);
  expect(readPreparedConnection).toHaveBeenCalledWith(environmentId);
  expect(fetch).not.toHaveBeenCalled();
  expect(fetchTrackerEricProxy.mock.calls).toEqual([
    [{ origin, method: "GET", path: "/api/tracker-eric/v1/projects/my-project" }],
    [{ origin, method: "GET", path: "/api/tracker-eric/projects/my-project" }],
    [
      {
        origin,
        method: "POST",
        path: "/api/tracker-eric/v1/projects/my-project/cards/1/answer",
        body: JSON.stringify({ schemaVersion: 1, expectedRevision: "r1", status: "approved" }),
      },
    ],
  ]);
});

it("uses the linked HTTPS environment for releases from a loopback desktop renderer", async () => {
  const primary = EnvironmentId.make("desktop-local");
  const linked = EnvironmentId.make("work");
  const origin = "https://t3-work.example.test";
  readPreparedConnection.mockImplementation((environmentId) => ({
    httpBaseUrl: environmentId === linked ? origin : "http://127.0.0.1:3773",
  }));
  const fetchTrackerEricProxy = vi.fn().mockResolvedValue({
    status: 200,
    ok: true,
    proxyHeader: null,
    text: "{}",
  });
  vi.stubGlobal("window", {
    location: { protocol: "http:" },
    desktopBridge: { fetchTrackerEricProxy },
  });
  const fetch = mockFetch();

  await expect(
    requestTrackerReleaseDecision(primary, "release-1", "approve"),
  ).resolves.toBeUndefined();
  await expect(
    requestTrackerReleaseDecision(linked, "release-1", "approve"),
  ).resolves.toMatchObject({ ok: true });
  await expect(requestTrackerReleaseDecision(linked, "release-2", "reject")).resolves.toMatchObject(
    { ok: true },
  );

  expect(fetchTrackerEricProxy.mock.calls).toEqual([
    [{ origin, method: "POST", path: "/api/tracker-eric/v1/releases/release-1/approve" }],
    [{ origin, method: "POST", path: "/api/tracker-eric/v1/releases/release-2/reject" }],
  ]);
  expect(fetch).not.toHaveBeenCalled();
});

it("rechecks the card before retrying a stale revision", async () => {
  const fetch = mockFetch()
    .mockResolvedValueOnce(revision("r1"))
    .mockResolvedValueOnce(project())
    .mockResolvedValueOnce(Response.json({ code: "stale-revision" }, { status: 409 }))
    .mockResolvedValueOnce(revision("r2"))
    .mockResolvedValueOnce(project())
    .mockResolvedValueOnce(Response.json({ revision: "r3" }));
  await expect(answer()).resolves.toBe(true);
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([
    "/api/tracker-eric/v1/projects/my-project",
    "/api/tracker-eric/projects/my-project",
    "/api/tracker-eric/v1/projects/my-project/cards/1/answer",
    "/api/tracker-eric/v1/projects/my-project",
    "/api/tracker-eric/projects/my-project",
    "/api/tracker-eric/v1/projects/my-project/cards/1/answer",
  ]);
  expect(fetch.mock.calls[5]?.[1]).toMatchObject({
    method: "POST",
    credentials: "same-origin",
    body: JSON.stringify({ schemaVersion: 1, expectedRevision: "r2", status: "approved" }),
  });
});

it("keeps a changed card from being written", async () => {
  const fetch = mockFetch()
    .mockResolvedValueOnce(revision("r1"))
    .mockResolvedValueOnce(project("Updated"));
  await expect(answer()).rejects.toThrow("changed while you read it");
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("falls back on HTTP or a missing proxy and surfaces a Tracker 404", async () => {
  const fetch = mockFetch();
  await expect(
    withTrackerEricProxy((proxy) => proxy.answerCard(input), { protocol: "http:" }),
  ).resolves.toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(answer()).resolves.toBeUndefined();
  fetch.mockResolvedValueOnce(new Response(null, { status: 405 }));
  await expect(answer()).resolves.toBeUndefined();
  fetch.mockResolvedValueOnce(
    Response.json(
      { error: { code: "no-such-project", detail: "Project was removed" } },
      { status: 404, headers: { "X-Hwc-Tracker-Proxy": "1" } },
    ),
  );
  await expect(answer()).rejects.toThrow("HTTP 404: Project was removed");
});

it("reports the handoff failure after a saved answer without falling back to RPC", async () => {
  const fetch = mockFetch()
    .mockResolvedValueOnce(revision("r1"))
    .mockResolvedValueOnce(project())
    .mockResolvedValueOnce(Response.json({ revision: "r2", card: { routing: "none" } }))
    .mockResolvedValueOnce(new Response("Handoff endpoint unavailable", { status: 405 }));
  await expect(
    withTrackerEricProxy(
      (proxy) =>
        proxy.answerDomainCard({
          domain: "infra",
          workId: input.workId,
          cardId: "1",
          expectedVersion: "",
          option: "approved",
          comment: "",
          autoHandoff: true,
        }),
      { protocol: "https:" },
    ),
  ).resolves.toEqual({ handoffError: "HTTP 405: Handoff endpoint unavailable" });
  expect(fetch.mock.calls[2]?.[1]?.body).toBe(
    JSON.stringify({ schemaVersion: 1, expectedRevision: "r1", status: "approved" }),
  );
  expect(fetch.mock.calls[3]).toEqual([
    "/api/tracker-eric/v1/projects/my-project/handoff",
    expect.objectContaining({
      body: JSON.stringify({ schemaVersion: 1, expectedRevision: "r2" }),
    }),
  ]);
  expect(fetch).toHaveBeenCalledTimes(4);
});

it("keeps the status with empty or truncated plain-text failures", async () => {
  mockFetch()
    .mockResolvedValueOnce(new Response("  ", { status: 502 }))
    .mockResolvedValueOnce(new Response("x".repeat(300), { status: 503 }));
  await expect(answer()).rejects.toThrow(/^HTTP 502$/);
  await expect(answer()).rejects.toThrow(new RegExp(`^HTTP 503: ${"x".repeat(240)}$`));
});
