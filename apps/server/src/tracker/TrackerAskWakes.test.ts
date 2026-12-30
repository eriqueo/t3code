import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type TrackerAskAnsweredWake,
  type TrackerThreadLifecycle as TrackerThreadLifecycleChange,
  type TrackerV2Ask,
  type TrackerV2WorkDetail,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientRequest, HttpClientResponse, HttpRouter } from "effect/http";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { TestClock } from "effect/testing";

import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { requiresStartAdmission } from "./AutomaticStartAdmission.ts";
import * as TrackerAskWakes from "./TrackerAskWakes.ts";
import * as TrackerV2Hub from "./TrackerV2Hub.ts";
import * as TrackerThreadLifecycle from "./trackerThreadLifecycle.ts";
import * as TrackerWakeHttp from "./trackerWakeHttp.ts";
import { localHostName } from "./trackerCaller.ts";

const instanceId = ProviderInstanceId.make("codex");
const threadId = ThreadId.make("thread:tracker-wake");
const session = { surface: "t3", host: localHostName(), id: threadId };

const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("no turn runs in these tests"),
};

const ask: TrackerV2Ask = {
  id: "ask-1",
  workId: "work-1",
  domainId: "datax",
  title: "Ship backfill?",
  question: "Backfill on startup?",
  options: [{ id: "yes", label: "Approve", detail: "", recommended: true }],
  state: "answered",
  answerOptionId: "yes",
  answerNote: "after lunch",
  answeredBy: "eric",
  answeredAt: "2026-12-23T15:00:00Z",
  createdAt: "2026-12-23T14:00:00Z",
};
const work: TrackerV2WorkDetail = {
  id: "work-1",
  domainId: "datax",
  title: "Reservations",
  tag: "project",
  status: "active",
  summary: "",
  plan: "",
  parentId: null,
  session,
  openAskCount: 0,
  hasPlan: false,
  createdAt: "2026-12-22T10:00:00Z",
  updatedAt: "2026-12-23T15:00:00Z",
};
const grant = {
  grantId: "pg_1",
  enforcer: "operator-exec",
  action: "policy-activate",
  resource: "manifest/test",
  scopeHash: "scope",
  ttlSeconds: 3600,
  maxUses: 1,
  reason: "Turn on the reviewed commands.",
  threadId,
  status: "approved",
  expiresAt: 1_798_200_000,
  approvedAt: 1_798_196_400,
};
const wake: TrackerAskAnsweredWake = {
  schemaVersion: 2,
  event: "ask_answered",
  wakeId: "ask:ask-1",
  workId: "work-1",
  domainId: "datax",
  workTitle: "Reservations",
  askId: "ask-1",
  askTitle: "Ship backfill?",
  answerOptionId: "yes",
  answerLabel: "Approve",
  answerNote: "after lunch",
  answeredBy: "eric",
  session,
};

const layer = HttpRouter.serve(TrackerWakeHttp.layer, {
  disableListenLog: true,
  disableLogger: true,
}).pipe(
  Layer.provideMerge(TrackerAskWakes.layer),
  Layer.provide(
    TrackerV2Hub.layer.pipe(
      Layer.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request, url) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json(
                  url.pathname.endsWith("/grants/pg_1")
                    ? grant
                    : url.pathname.endsWith("/asks/ask-1/answer")
                      ? { schemaVersion: 2, ask }
                      : { schemaVersion: 2, work, asks: [ask], events: [] },
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  ),
  Layer.provideMerge(
    ProviderReplayHarness.layerWithRegistry(
      { name: "tracker-wake" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      { runEffectWorker: false },
    ),
  ),
  Layer.provideMerge(NodeHttpServer.layerTest),
  Layer.provideMerge(NodeCrypto.layer),
);

const createThread = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId: ProjectId.make("project:tracker-wake"),
    title: "Reservations",
    modelSelection: { instanceId, model: "test-model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: yield* checkpointWorkspace("tracker-wake"),
    createdBy: "user",
    creationSource: "web",
  });
});

const post = Effect.fn("post")(function* (
  body: unknown,
  headers: Record<string, string> = {},
  path: "wake" | "thread-lifecycle" = "wake",
) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    HttpClientRequest.post(`/api/tracker/${path}`, { headers }).pipe(
      HttpClientRequest.bodyJsonUnsafe(body),
    ),
  );
  return { status: response.status, body: yield* response.json };
});

it.effect("only the hub delivers an answer, once even when it retries", () =>
  Effect.gen(function* () {
    yield* createThread;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const wakes = yield* TrackerAskWakes.TrackerAskWakes;

    assert.deepStrictEqual((yield* wakes.answerAsk({ id: "ask-1", optionId: "yes" })).ask, ask);
    assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).messages, 0);
    for (const _ of [1, 2]) {
      assert.deepStrictEqual(yield* post(wake), {
        status: 200,
        body: { ok: true, dispatched: true },
      });
    }

    const { messages, runs } = yield* orchestrator.getThreadProjection(threadId);
    assert.lengthOf(runs, 1);
    assert.lengthOf(messages, 1);
    const message = messages[0]!;
    assert.strictEqual(
      message.text,
      "Eric answered your Ask on Reservations: Ship backfill? -> Approve [after lunch]",
    );
    assert.isTrue(message.systemWake);
    assert.strictEqual(message.creationSource, "server");
    // The admission hub skips threads it does not own, so gating this would drop the answer.
    assert.isFalse(requiresStartAdmission(message));
  }).pipe(Effect.provide(layer)),
);

it.effect("deduplicates unattended inbox work separately from an answer with the same id", () =>
  Effect.gen(function* () {
    yield* createThread;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const inbox = {
      schemaVersion: 2,
      event: "work_inbox",
      wakeId: wake.wakeId,
      workId: work.id,
      domainId: work.domainId,
      workTitle: work.title,
      workTag: work.tag,
      summary: "Review the backlog",
      session,
    };
    for (const body of [inbox, inbox, wake]) {
      assert.deepStrictEqual((yield* post(body)).body, { ok: true, dispatched: true });
    }
    const { messages } = yield* orchestrator.getThreadProjection(threadId);
    assert.lengthOf(messages, 2);
    const message = messages.find((entry) => entry.text.includes(inbox.summary));
    assert.isDefined(message);
    assert.isTrue(requiresStartAdmission(message));
    assert.strictEqual((yield* post({ ...inbox, wakeId: " " })).status, 400);
    assert.deepStrictEqual((yield* post({ ...inbox, session: null })).body, {
      ok: true,
      dispatched: false,
      reason: "not_a_t3_session",
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("a permission decision reaches its thread even when the card is gone", () =>
  Effect.gen(function* () {
    yield* createThread;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const decision = { ...wake, workId: "", domainId: "" };
    for (const askId of ["pg_1", "pg_1", "pg_unreadable"]) {
      assert.deepStrictEqual((yield* post({ ...decision, askId, wakeId: `grant:${askId}` })).body, {
        ok: true,
        dispatched: true,
      });
    }
    assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).messages, 2);
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses callers that are not local and reports threads it cannot wake", () =>
  Effect.gen(function* () {
    yield* createThread;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    for (const headers of [
      { "x-forwarded-for": "100.101.102.103" },
      { "cf-ray": "8f1-SJC" },
      { origin: "https://evil.example" },
    ]) {
      assert.strictEqual((yield* post(wake, headers)).status, 403);
    }
    assert.strictEqual((yield* post({ ...wake, event: "other" })).status, 400);
    assert.strictEqual(
      (yield* post({ ...wake, session: { ...session, host: "wrong-host" } })).status,
      403,
    );
    const skipped = (reason: string) => ({
      status: 200,
      body: { ok: true, dispatched: false, reason },
    });
    assert.deepStrictEqual(
      yield* post({ ...wake, session: { ...session, id: "elsewhere" } }),
      skipped("thread_not_found"),
    );
    assert.deepStrictEqual(
      yield* post({ ...wake, session: { ...session, surface: "cli" } }),
      skipped("not_a_t3_session"),
    );
    assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).messages, 0);

    yield* orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete"),
      threadId,
    });
    assert.deepStrictEqual(yield* post(wake), skipped("thread_not_found"));
  }).pipe(Effect.provide(layer)),
);

const change = Effect.fn("change")(function* (
  action: TrackerThreadLifecycleChange["action"],
  options: {
    readonly since?: string;
    readonly unsettle?: boolean;
    readonly headers?: Record<string, string>;
  } = {},
) {
  const since = options.since ?? DateTime.formatIso(yield* DateTime.now);
  return yield* post(
    { schemaVersion: 2, action, since, session, unsettle: options.unsettle ?? false },
    options.headers,
    "thread-lifecycle",
  );
});
const applied = { status: 200, body: { ok: true, applied: true } };
const notApplied = (reason: string) => ({
  status: 200,
  body: { ok: true, applied: false, reason },
});

it.effect("a status change puts a thread away, and a wake or a reopening brings it back", () =>
  Effect.gen(function* () {
    yield* createThread;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const thread = orchestrator.getThreadProjection(threadId).pipe(Effect.map((p) => p.thread));

    assert.deepStrictEqual(yield* change("settle"), applied);
    assert.strictEqual((yield* thread).settledOverride, "settled");
    assert.deepStrictEqual(yield* change("settle"), applied);
    assert.deepStrictEqual(yield* change("reopen"), applied);
    assert.strictEqual((yield* thread).settledOverride, "active");

    yield* TestClock.adjust("1 second");
    assert.deepStrictEqual(yield* change("snooze"), applied);
    const snoozed = yield* thread;
    assert.strictEqual(
      DateTime.formatIso(snoozed.snoozedUntil!),
      TrackerThreadLifecycle.TRACKER_SNOOZED_UNTIL,
    );
    assert.notStrictEqual(snoozed.settledOverride, "settled");
    assert.deepStrictEqual(yield* change("reopen"), applied);
    assert.isNull((yield* thread).snoozedUntil);

    yield* TestClock.adjust("1 second");
    for (const action of ["settle", "snooze"] as const) {
      assert.deepStrictEqual(yield* change(action), applied);
    }
    // The snooze found the thread settled by someone else and left it there.
    assert.isNull((yield* thread).snoozedUntil);

    // Its own work went from finished to waiting. A repeat changes nothing.
    yield* TestClock.adjust("1 second");
    for (let time = 0; time < 2; time++) {
      assert.deepStrictEqual(yield* change("snooze", { unsettle: true }), applied);
      const waiting = yield* thread;
      assert.strictEqual(waiting.settledOverride, "active");
      assert.isNotNull(waiting.snoozedUntil);
    }
    // Newly linked work ends a settlement, not a snooze.
    assert.deepStrictEqual(yield* change("unsettle"), applied);
    assert.isNotNull((yield* thread).snoozedUntil);
    yield* TestClock.adjust("1 second");
    assert.deepStrictEqual(yield* change("settle"), applied);
    assert.deepStrictEqual(yield* change("unsettle"), applied);
    assert.strictEqual((yield* thread).settledOverride, "active");

    yield* TestClock.adjust("1 second");
    assert.deepStrictEqual(yield* change("settle"), applied);
    yield* post(wake);
    assert.isNull((yield* thread).settledOverride);
  }).pipe(Effect.provide(layer)),
);

it.effect("a Tracker wake ends the snooze of waiting work", () =>
  Effect.gen(function* () {
    yield* createThread;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    assert.deepStrictEqual(yield* change("snooze"), applied);
    yield* post(wake);
    const { thread, runs } = yield* orchestrator.getThreadProjection(threadId);
    assert.isNull(thread.snoozedUntil);
    assert.lengthOf(runs, 1);
    // The run the wake started has not ended, and Tracker's own wake is not the user's word.
    for (const action of ["settle", "snooze"] as const) {
      assert.deepStrictEqual(
        yield* change(action, { since: "2020-01-01T00:00:00.000Z" }),
        notApplied("busy"),
      );
    }
  }).pipe(Effect.provide(layer)),
);

it.effect("closed work goes away again once the turn a wake started has ended", () =>
  Effect.gen(function* () {
    yield* createThread;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const random = yield* SecureRandom.SecureRandom;
    const since = yield* DateTime.now;
    assert.deepStrictEqual(yield* change("settle"), applied);
    yield* TestClock.adjust("1 minute");
    yield* post(wake);

    const sent: Array<string> = [];
    const result = yield* TrackerThreadLifecycle.applyThreadLifecycle(
      {
        ...threads,
        // No turn runs in these tests, so end it here.
        getThreadShell: (id) =>
          threads
            .getThreadShell(id)
            .pipe(
              Effect.map((shell) =>
                shell === null ? null : { ...shell, activeRunId: null, status: "completed" },
              ),
            ),
        dispatch: (command) => {
          sent.push(command.type);
          return Effect.succeed({ sequence: 1, storedEvents: [] });
        },
      },
      random,
      { schemaVersion: 2, action: "settle", since, session },
    );
    assert.deepStrictEqual(result, { applied: true });
    assert.deepStrictEqual(sent, ["thread.settle"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("what the user did after the change wins", () =>
  Effect.gen(function* () {
    yield* createThread;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const since = DateTime.formatIso(yield* DateTime.now);
    yield* TestClock.adjust("1 minute");
    yield* change("settle", { since });
    yield* change("reopen");
    for (const action of ["settle", "snooze"] as const) {
      assert.deepStrictEqual(yield* change(action, { since }), notApplied("superseded"));
    }

    yield* TestClock.adjust("1 minute");
    const monday = "2030-01-07T09:00:00.000Z";
    yield* orchestrator.dispatch({
      type: "thread.snooze",
      commandId: CommandId.make("until-monday"),
      threadId,
      snoozedUntil: monday,
    });
    assert.deepStrictEqual(yield* change("snooze"), applied);
    const { thread } = yield* orchestrator.getThreadProjection(threadId);
    assert.strictEqual(DateTime.formatIso(thread.snoozedUntil!), monday);

    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin"),
      threadId,
    });
    assert.deepStrictEqual(yield* change("settle"), notApplied("kept_by_user"));
  }).pipe(Effect.provide(layer)),
);

it.effect("a thread the user put away after the work reopened stays away", () =>
  Effect.gen(function* () {
    yield* createThread;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const thread = orchestrator.getThreadProjection(threadId).pipe(Effect.map((p) => p.thread));
    // The machine was away: the change reaches it after the user acted.
    const since = DateTime.formatIso(yield* DateTime.now);
    yield* TestClock.adjust("1 minute");
    yield* orchestrator.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("by-hand"),
      threadId,
    });
    for (const action of ["reopen", "unsettle"] as const) {
      assert.deepStrictEqual(yield* change(action, { since }), notApplied("superseded"));
    }
    assert.deepStrictEqual(yield* change("snooze", { since, unsettle: true }), applied);
    assert.strictEqual((yield* thread).settledOverride, "settled");

    yield* TestClock.adjust("1 minute");
    assert.deepStrictEqual(yield* change("reopen"), applied);
    const snoozeUntil = (snoozedUntil: string) =>
      orchestrator.dispatch({
        type: "thread.snooze",
        commandId: CommandId.make(`until:${snoozedUntil}`),
        threadId,
        snoozedUntil,
      });
    const reopened = DateTime.formatIso(yield* DateTime.now);
    yield* TestClock.adjust("1 minute");
    yield* snoozeUntil("2030-01-07T09:00:00.000Z");
    assert.deepStrictEqual(yield* change("reopen", { since: reopened }), applied);
    assert.isNotNull((yield* thread).snoozedUntil);
    // Tracker's own snooze can land just after the reopening it lost to.
    yield* snoozeUntil(TrackerThreadLifecycle.TRACKER_SNOOZED_UNTIL);
    assert.deepStrictEqual(yield* change("reopen", { since: reopened }), applied);
    assert.isNull((yield* thread).snoozedUntil);
  }).pipe(Effect.provide(layer)),
);

it.effect("a later snooze outlives a settlement, and a thread without work is released", () =>
  Effect.gen(function* () {
    yield* createThread;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const thread = orchestrator.getThreadProjection(threadId).pipe(Effect.map((p) => p.thread));
    const since = DateTime.formatIso(yield* DateTime.now);
    yield* TestClock.adjust("1 minute");
    const monday = "2030-01-07T09:00:00.000Z";
    yield* orchestrator.dispatch({
      type: "thread.snooze",
      commandId: CommandId.make("until-monday"),
      threadId,
      snoozedUntil: monday,
    });
    assert.deepStrictEqual(yield* change("settle", { since }), notApplied("superseded"));
    // Releasing the thread ends only what Tracker did to it.
    yield* change("unsettle");
    assert.strictEqual((yield* thread).settledOverride, "active");
    yield* TestClock.adjust("1 second");
    assert.deepStrictEqual(yield* change("release"), applied);
    assert.isNull((yield* thread).settledOverride);
    assert.strictEqual(DateTime.formatIso((yield* thread).snoozedUntil!), monday);

    yield* TestClock.adjust("1 second");
    yield* change("reopen");
    assert.isNull((yield* thread).snoozedUntil);
    yield* TestClock.adjust("1 second");
    yield* change("snooze");
    assert.isNotNull((yield* thread).snoozedUntil);
    yield* TestClock.adjust("1 second");
    assert.deepStrictEqual(yield* change("release"), applied);
    assert.isNull((yield* thread).snoozedUntil);
    assert.isNull((yield* thread).settledOverride);
  }).pipe(Effect.provide(layer)),
);

it.effect("a settlement decided before work was linked refuses", () =>
  Effect.gen(function* () {
    yield* createThread;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const thread = orchestrator.getThreadProjection(threadId).pipe(Effect.map((p) => p.thread));
    const read = yield* thread;
    yield* TestClock.adjust("1 second");
    assert.deepStrictEqual(yield* change("unsettle"), applied);
    const linked = yield* thread;
    assert.strictEqual(linked.settledOverride, "active");
    // Its place in Active stays.
    assert.deepStrictEqual(linked.unsettledAt ?? null, read.unsettledAt ?? null);
    const refused = yield* orchestrator
      .dispatch({
        type: "thread.auto-settle",
        commandId: CommandId.make("idle-sweep"),
        threadId,
        snapshotAt: read.updatedAt,
      })
      .pipe(Effect.flip);
    assert.strictEqual(refused._tag, "OrchestratorDispatchError");
    // Once that work is done, Tracker still settles the thread, dated from the work.
    yield* TestClock.adjust("1 second");
    const since = yield* DateTime.now;
    yield* TestClock.adjust("1 hour");
    assert.deepStrictEqual(yield* change("settle", { since: DateTime.formatIso(since) }), applied);
    assert.deepStrictEqual((yield* thread).settledAt, since);
  }).pipe(Effect.provide(layer)),
);

it.effect("a pin or an auto-settle choice made while a change is applied wins", () =>
  Effect.gen(function* () {
    yield* createThread;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const random = yield* SecureRandom.SecureRandom;
    for (const [command, field] of [
      [{ type: "thread.pin" }, "pinnedAt"],
      [{ type: "thread.auto-settle.set", enabled: false }, "autoSettleDisabledAt"],
    ] as const) {
      for (const action of ["settle", "snooze"] as const) {
        yield* TestClock.adjust("1 second");
        const refused = yield* TrackerThreadLifecycle.applyThreadLifecycle(
          {
            ...threads,
            // The user acts between the reads and the command.
            getThreadRecords: (...args: Parameters<typeof threads.getThreadRecords>) =>
              threads.getThreadRecords(...args).pipe(
                Effect.tap(() => TestClock.adjust("1 second")),
                Effect.tap(() =>
                  threads.dispatch({
                    ...command,
                    commandId: CommandId.make(`${command.type}:${action}`),
                    threadId,
                  }),
                ),
              ),
          } as typeof threads,
          random,
          { schemaVersion: 2, action, since: yield* DateTime.now, session },
        ).pipe(Effect.flip);
        assert.strictEqual(refused._tag, "OrchestratorDispatchError");
        const { thread } = yield* orchestrator.getThreadProjection(threadId);
        assert.isNotNull(thread[field] ?? null);
        assert.isNull(thread.settledOverride);
        assert.isNull(thread.snoozedUntil ?? null);
        for (const undo of [
          { type: "thread.unpin" },
          { type: "thread.auto-settle.set", enabled: true },
        ] as const) {
          yield* TestClock.adjust("1 second");
          yield* threads.dispatch({
            ...undo,
            commandId: CommandId.make(`undo:${undo.type}:${command.type}:${action}`),
            threadId,
          });
        }
      }
    }
  }).pipe(Effect.provide(layer)),
);

it.effect("a lifecycle change needs the hub's own request and a thread on this machine", () =>
  Effect.gen(function* () {
    yield* createThread;
    for (const headers of [
      { "x-forwarded-for": "100.101.102.103" },
      { "cf-ray": "8f1-SJC" },
      { origin: "https://evil.example" },
    ]) {
      assert.strictEqual((yield* change("settle", { headers })).status, 403);
    }
    const body = { schemaVersion: 2, action: "settle", since: "2026-12-30T00:00:00.000Z", session };
    const send = (fields: object) => post({ ...body, ...fields }, {}, "thread-lifecycle");
    assert.strictEqual((yield* send({ action: "archive" })).status, 400);
    assert.strictEqual((yield* send({ since: "yesterday" })).status, 400);
    assert.strictEqual((yield* send({ session: { ...session, host: "wrong-host" } })).status, 403);
    assert.deepStrictEqual(
      yield* send({ session: { ...session, id: "elsewhere" } }),
      notApplied("thread_not_found"),
    );
    assert.deepStrictEqual(
      yield* send({ session: { ...session, surface: "cli" } }),
      notApplied("not_a_t3_session"),
    );
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("archive"),
      threadId,
    });
    assert.deepStrictEqual(yield* send({}), notApplied("thread_archived"));
  }).pipe(Effect.provide(layer)),
);
