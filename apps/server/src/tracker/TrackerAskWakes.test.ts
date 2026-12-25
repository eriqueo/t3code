import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type TrackerAskAnsweredWake,
  type TrackerV2Ask,
  type TrackerV2WorkDetail,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientRequest, HttpClientResponse, HttpRouter } from "effect/http";

import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { requiresStartAdmission } from "./AutomaticStartAdmission.ts";
import * as TrackerAskWakes from "./TrackerAskWakes.ts";
import * as TrackerV2Hub from "./TrackerV2Hub.ts";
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

const post = Effect.fn("post")(function* (body: unknown, headers: Record<string, string> = {}) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    HttpClientRequest.post("/api/tracker/wake", { headers }).pipe(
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
