import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ReleaseAdmission from "../releaseAdmission.ts";
import * as FileSystem from "effect/FileSystem";
import { assert, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthOrchestrationOperateScope,
  CommandId,
  MessageId,
  ThreadId,
  ProjectId,
  ProviderInstanceId,
  ProviderDriverKind,
  EnvironmentHttpApi,
  EnvironmentVoiceBodyLimit,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentAuthInvalidError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiTest } from "effect/http-api";
import { HttpServer, HttpServerRequest } from "effect/http";
import * as DispatchHttp from "./dispatchHttp.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Startup from "../serverRuntimeStartup.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
} from "@t3tools/contracts";
const protocolHeaders = {
  [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
} as const;

const auth = Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (!request.headers.authorization)
      return yield* new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "missing_credential",
        traceId: "test",
      });
    return yield* effect.pipe(
      Effect.provideService(EnvironmentAuthenticatedPrincipal, {
        sessionId: AuthSessionId.make("dispatch-test"),
        subject: "test",
        method: "bearer-access-token",
        scopes: new Set(
          request.headers.authorization === "Bearer operate" ? [AuthOrchestrationOperateScope] : [],
        ),
      }),
    );
  }),
);
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.1-sol" };
const adapter = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("HTTP acceptance must not launch an agent"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const database = SqlitePersistence.layerMemory;
const runtime = ProviderReplayHarness.layerWithRegistry(
  { name: "http-dispatch" },
  ProviderAdapterRegistry.layerFromAdapters([adapter]),
  { databaseLayer: database, runEffectWorker: false },
);
const threads = ThreadManagement.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      runtime,
      CommandReceiptStore.layer.pipe(Layer.provide(database)),
      ServerSettings.layerTest(),
    ),
  ),
);
const startup = Layer.effect(
  Startup.ServerRuntimeStartup,
  Effect.gen(function* () {
    const gate = yield* Startup.makeCommandGate;
    yield* gate.signalCommandReady;
    return {
      awaitCommandReady: gate.awaitCommandReady,
      enqueueCommand: gate.enqueueCommand,
      markHttpListening: Effect.void,
    };
  }),
);
const services = Layer.mergeAll(
  DocumentText.layer,
  threads,
  ServerSettings.layerTest(),
  startup,
  Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
  ServerConfig.layerTest(process.cwd(), { prefix: "dispatch-http-" }),
).pipe(Layer.provideMerge(NodeServices.layer));
const routes = DispatchHttp.layer.pipe(Layer.provideMerge(services), Layer.provideMerge(auth));

it.effect(
  "authorizes HTTP dispatch, deduplicates a deferred message, and appends a passive note",
  () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(EnvironmentHttpApi, ["orchestrationDispatch"]).pipe(
        Effect.provideService(EnvironmentVoiceBodyLimit, (effect) => effect),
      );
      const threadId = ThreadId.make("http-dispatch-thread");
      const create = {
        type: "thread.create" as const,
        commandId: CommandId.make("http-create"),
        threadId,
        projectId: ProjectId.make("http-project"),
        title: "HTTP acceptance",
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        createdBy: "user" as const,
        creationSource: "server" as const,
      };
      assert.equal(
        (yield* Effect.result(
          client.orchestrationDispatch.dispatch({ headers: protocolHeaders, payload: create }),
        ))._tag,
        "Failure",
      );
      assert.equal(
        (yield* Effect.result(
          client.orchestrationDispatch.dispatch({
            headers: { ...protocolHeaders, authorization: "Bearer read" },
            payload: create,
          }),
        ))._tag,
        "Failure",
      );
      const headers = { ...protocolHeaders, authorization: "Bearer operate" };
      yield* client.orchestrationDispatch.dispatch({ headers, payload: create });
      const payload = {
        type: "message.dispatch" as const,
        commandId: CommandId.make("http-message"),
        threadId,
        messageId: MessageId.make("http-message"),
        text: "Queue this disposable test only",
        attachments: [],
        dispatchMode: { type: "defer_start" as const },
        createdBy: "user" as const,
        creationSource: "server" as const,
      };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped();
          const { db } = yield* ReleaseAdmission.install(dir + "/server-runtime.json", "fixture");
          db.exec("UPDATE admission SET phase='checking',operation='release'");
          assert.isTrue(
            yield* Effect.isFailure(client.orchestrationDispatch.dispatch({ headers, payload })),
          );
          assert.equal(db.prepare("SELECT veto FROM admission").get()?.veto, 1);
          const service = yield* ThreadManagement.ThreadManagementService;
          assert.lengthOf((yield* service.getThreadProjection(threadId)).messages, 0);
          db.exec("UPDATE admission SET phase='open',operation=NULL");
        }),
      ).pipe(Effect.provide(NodeServices.layer));
      const first = yield* client.orchestrationDispatch.dispatch({ headers, payload });
      const replay = yield* client.orchestrationDispatch.dispatch({ headers, payload });
      assert.equal(replay.sequence, first.sequence);
      const management = yield* ThreadManagement.ThreadManagementService;
      const projection = yield* management.getThreadProjection(threadId);
      assert.lengthOf(projection.messages, 1);
      assert.lengthOf(projection.runs, 1);
      assert.equal(projection.runs[0]?.status, "preparing");

      const note = {
        type: "thread.note.append",
        commandId: CommandId.make("http-note"),
        threadId,
        messageId: MessageId.make("http-dispatch-thread:brief-v2"),
        text: "Revised brief.",
      } as const;
      const missing = yield* client.orchestrationDispatch
        .dispatch({
          headers,
          payload: { ...note, threadId: ThreadId.make("missing-thread") },
        })
        .pipe(Effect.flip);
      assert.include(missing, {
        _tag: "EnvironmentResourceNotFoundError",
        reason: "thread_not_found",
      });

      const timelineOptions = {
        view: "messages",
        limit: 20,
        beforePosition: Number.POSITIVE_INFINITY,
      } as const;
      const before = yield* management.getTimelinePage(threadId, timelineOptions);
      assert.isTrue(projection.visibleTurnItems.some(({ item }) => item.runId !== null));
      assert.isTrue(before.items.some(({ item }) => item.runId !== null));

      const appended = yield* client.orchestrationDispatch.dispatch({ headers, payload: note });
      const appendedProjection = yield* management.getThreadProjection(threadId);
      const appendedTimeline = yield* management.getTimelinePage(threadId, timelineOptions);
      for (const [previous, current] of [
        [projection.visibleTurnItems, appendedProjection.visibleTurnItems],
        [before.items, appendedTimeline.items],
      ] as const) {
        const last = current.at(-1);
        assert.equal(last?.item.id, `thread-note:${note.messageId}`);
        assert.deepEqual(current.slice(0, -1), previous);
        for (const row of previous) {
          assert.isAbove(last!.item.ordinal, row.item.ordinal);
          assert.isAbove(last!.position, row.position);
        }
      }
      const retried = yield* client.orchestrationDispatch.dispatch({
        headers,
        payload: { ...note, commandId: CommandId.make("http-note:retry") },
      });
      assert.equal(retried.sequence, appended.sequence);

      const otherThreadId = ThreadId.make("another-dispatch-thread");
      yield* client.orchestrationDispatch.dispatch({
        headers,
        payload: {
          ...create,
          threadId: otherThreadId,
          commandId: CommandId.make("create:another"),
        },
      });
      yield* client.orchestrationDispatch
        .dispatch({
          headers,
          payload: {
            ...note,
            threadId: otherThreadId,
            commandId: CommandId.make("append:another"),
          },
        })
        .pipe(Effect.flip);
      const after = yield* management.getThreadProjection(threadId);
      assert.deepEqual(after.runs, projection.runs);
      assert.deepEqual(after.visibleTurnItems, appendedProjection.visibleTurnItems);
      assert.deepEqual(
        yield* management.getTimelinePage(threadId, timelineOptions),
        appendedTimeline,
      );
      assert.deepEqual(
        after.messages
          .filter((message) => message.runId === null)
          .map(({ id, text }) => ({ id, text })),
        [{ id: note.messageId, text: note.text }],
      );
      assert.deepEqual(
        after.visibleTurnItems.flatMap(({ item }) =>
          item.type === "assistant_message"
            ? [{ messageId: item.messageId, runId: item.runId }]
            : [],
        ),
        [{ messageId: note.messageId, runId: null }],
      );
    }).pipe(Effect.provide(Layer.mergeAll(routes, HttpServer.layerServices))),
);
