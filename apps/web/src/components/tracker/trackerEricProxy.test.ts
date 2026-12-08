import { afterEach, expect, it, vi } from "vite-plus/test";

import { withTrackerEricProxy } from "./trackerEricProxy";

const input = {
  workId: "my-project",
  card: { id: "1", title: "Ship", ask: "Ship now?", status: "open", comments: 0 },
  status: "approved" as const,
  comment: "",
};
const answer = () => withTrackerEricProxy((proxy) => proxy.answerCard(input), "https:");
const mockFetch = () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
const revision = (value: string) => Response.json({ revision: value });
const project = (title = input.card.title) =>
  Response.json({ cards: [{ ...input.card, id: 1, title, comments: [] }] });

afterEach(() => vi.unstubAllGlobals());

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
    withTrackerEricProxy((proxy) => proxy.answerCard(input), "http:"),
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
      "https:",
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
