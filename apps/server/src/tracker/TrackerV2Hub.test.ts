import { assert, describe, it } from "@effect/vitest";
import type { TrackerV2Error } from "@t3tools/contracts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";

import * as TrackerV2Hub from "./TrackerV2Hub.ts";

const session = { surface: "t3", host: "hwc-work", id: "thread-1" };
const domain = {
  id: "datax",
  label: "DataX",
  paused: false,
  pauseReason: null,
  tags: ["project", "ticket"],
  activeCount: 1,
  openAskCount: 1,
  updatedAt: "2026-12-23T16:00:00Z",
};
const summary = {
  id: "a/b",
  domainId: "datax",
  title: "Reservations",
  tag: "project",
  status: "active",
  summary: "PR open",
  parentId: null,
  session,
  openAskCount: 1,
  hasPlan: true,
  createdAt: "2026-12-22T10:00:00Z",
  updatedAt: "2026-12-23T15:30:00Z",
};
const work = { ...summary, plan: "# Plan" };
const option = { id: "opt-1", label: "Approve", detail: "Ships enabled", recommended: true };
const ask = {
  id: "ask-1",
  workId: "a/b",
  domainId: "datax",
  title: "Ship?",
  question: "Backfill on startup?",
  options: [option],
  state: "open",
  answerOptionId: null,
  answerNote: null,
  answeredBy: null,
  answeredAt: null,
  createdAt: "2026-12-23T14:00:00Z",
};
const event = {
  id: 42,
  workId: "a/b",
  at: "2026-12-23T15:30:00Z",
  actor: "agent",
  kind: "brief",
  summary: "Opened PR",
  refs: [{ label: "PR #412", url: "https://github.com/o/r/pull/412", path: null, kind: "pr" }],
};

type Hub = TrackerV2Hub.TrackerV2Hub["Service"];

/** Answers every request with `answer`; null drops the connection and "hang" never answers. */
const hubAnswering = (
  answer: { readonly status?: number; readonly body: unknown } | "hang" | null,
  config: Record<string, string> = {},
) => {
  const sent: Array<{ request: string; body: unknown; key: string | undefined }> = [];
  const client = HttpClient.make((request, url) => {
    sent.push({
      request: `${request.method} ${url.href}`,
      body:
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : null,
      key:
        request.headers["x-hwc-caller-key"] === undefined
          ? undefined
          : request.headers["x-hwc-caller-key"] === "fake-key"
            ? "fake-key"
            : "unexpected-key",
    });
    if (answer === "hang") return Effect.never;
    if (answer === null) {
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause: new Error("refused") }),
        }),
      );
    }
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        Response.json(answer.body, { status: answer.status ?? 200 }),
      ),
    );
  });
  const layer = TrackerV2Hub.layer.pipe(
    Layer.orDie,
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(config))),
  );
  const run = <A>(use: (hub: Hub) => Effect.Effect<A, TrackerV2Error>) =>
    Effect.flatMap(TrackerV2Hub.TrackerV2Hub, use).pipe(Effect.provide(layer));
  return { sent, run };
};

const BASE = "http://127.0.0.1:8766/api/v2";
const routes: ReadonlyArray<
  readonly [
    name: string,
    call: (hub: Hub) => Effect.Effect<unknown, TrackerV2Error>,
    request: string,
    body: unknown,
    reply: Record<string, unknown>,
  ]
> = [
  [
    "health",
    (hub) => hub.health,
    "GET /health",
    null,
    { status: "ok", release: "abc", counts: { domains: 6, activeWork: 1, openAsks: 1 } },
  ],
  ["domains", (hub) => hub.domains, "GET /domains", null, { domains: [domain] }],
  [
    "updateDomain",
    (hub) => hub.updateDomain({ id: "datax", paused: false, pauseReason: null }),
    "PATCH /domains/datax",
    { paused: false, pauseReason: null },
    { domain },
  ],
  [
    "workList",
    (hub) => hub.workList({ sessionId: "thread-1", status: "all" }),
    "GET /work?sessionId=thread-1&status=all",
    null,
    { items: [summary] },
  ],
  [
    "workDetail",
    (hub) => hub.workDetail({ id: "a/b" }),
    "GET /work/a%2Fb",
    null,
    { work, asks: [ask], events: [event] },
  ],
  [
    "workCreate",
    (hub) => hub.workCreate({ id: "a/b", domainId: "datax", title: "Reservations", session }),
    "POST /work",
    { id: "a/b", domainId: "datax", title: "Reservations", session },
    { work },
  ],
  [
    "workUpdate",
    (hub) => hub.workUpdate({ id: "a/b", tag: "ticket", session: null, actor: "eric" }),
    "PATCH /work/a%2Fb",
    { tag: "ticket", session: null, actor: "eric" },
    { work },
  ],
  [
    "inbox",
    (hub) => hub.inbox({}),
    "GET /inbox",
    null,
    { asks: [{ ...ask, workTitle: "Reservations", workTag: "project", workSession: null }] },
  ],
  [
    "askCreate",
    (hub) => hub.askCreate({ workId: "a/b", title: "Ship?", question: "Now?", options: [option] }),
    "POST /work/a%2Fb/asks",
    { title: "Ship?", question: "Now?", options: [option] },
    { ask },
  ],
  [
    "askAnswer",
    (hub) => hub.askAnswer({ id: "ask-1", optionId: "opt-1", note: null, by: "eric" }),
    "POST /asks/ask-1/answer",
    { optionId: "opt-1", note: null, by: "eric" },
    { ask: { ...ask, state: "answered", answerOptionId: "opt-1" } },
  ],
  [
    "askDismiss",
    (hub) => hub.askDismiss({ id: "ask-1", by: "eric" }),
    "POST /asks/ask-1/dismiss",
    { by: "eric" },
    { ask: { ...ask, state: "dismissed" } },
  ],
  [
    "eventAdd",
    (hub) => hub.eventAdd({ workId: "a/b", kind: "evidence", summary: "Merged" }),
    "POST /work/a%2Fb/events",
    { kind: "evidence", summary: "Merged" },
    { event },
  ],
];

describe("TrackerV2Hub", () => {
  it.effect.each(routes)("%s follows the v2 contract", ([, call, request, body, reply]) =>
    Effect.gen(function* () {
      const envelope = { schemaVersion: 2, ...reply };
      const { sent, run } = hubAnswering({ body: envelope });
      assert.deepStrictEqual(yield* run(call), envelope);
      assert.deepStrictEqual(sent, [
        { request: request.replace(" ", ` ${BASE}`), body, key: undefined },
      ]);
    }),
  );

  it.effect("reads grant status without forwarding private claim material", () =>
    Effect.gen(function* () {
      const grant = {
        grantId: "pg_1",
        enforcer: "test",
        action: "write",
        resource: "doc",
        scopeHash: "scope",
        ttlSeconds: 900,
        maxUses: 1,
        reason: "test",
        status: "approved" as const,
      };
      const { sent, run } = hubAnswering(
        {
          body: { ...grant, claimSecret: "private", grantToken: "private" },
        },
        { TRACKER_V2_CALLER_KEY: "fake-key" },
      );
      assert.deepStrictEqual(yield* run((hub) => hub.grant({ grantId: grant.grantId })), grant);
      assert.deepStrictEqual(sent, [
        { request: `GET ${BASE}/grants/pg_1`, body: null, key: "fake-key" },
      ]);
    }),
  );

  it.effect("uses the configured URL and sends the caller key when one is set", () =>
    Effect.gen(function* () {
      const { sent, run } = hubAnswering(
        { body: { schemaVersion: 2, domains: [] } },
        { TRACKER_V2_URL: "https://hub.test/", TRACKER_V2_CALLER_KEY: "fake-key" },
      );
      yield* run((hub) => hub.domains);
      assert.deepStrictEqual(sent, [
        { request: "GET https://hub.test/api/v2/domains", body: null, key: "fake-key" },
      ]);
    }),
  );

  it.effect.each([
    [404, { error: "work x not found" }, "notFound", "work x not found"],
    [409, { error: { message: "already answered" } }, "conflict", "already answered"],
    [500, null, "refused", "Tracker refused the request (HTTP 500)."],
    [200, { schemaVersion: 1, ask }, "invalidResponse", null],
  ] as const)("maps HTTP %s to a typed error", ([status, body, reason, detail]) =>
    Effect.gen(function* () {
      const { run } = hubAnswering({ status, body });
      const error = yield* run((hub) => hub.askAnswer({ id: "ask-1" })).pipe(Effect.flip);
      assert.strictEqual(error.reason, reason);
      if (detail !== null) assert.strictEqual(error.detail, detail);
    }),
  );

  it.effect("reports a hub that is down or silent as unreachable", () =>
    Effect.gen(function* () {
      const down = yield* hubAnswering(null)
        .run((hub) => hub.health)
        .pipe(Effect.flip);
      assert.strictEqual(down.reason, "unreachable");

      const silent = yield* hubAnswering("hang")
        .run((hub) => hub.health)
        .pipe(Effect.option, Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("5 seconds");
      assert.isTrue(Option.isNone(yield* Fiber.join(silent)));
    }),
  );
});
