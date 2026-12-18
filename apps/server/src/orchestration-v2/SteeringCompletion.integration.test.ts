import * as ReleaseAdmission from "../releaseAdmission.ts";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");

const runSelection = {
  instanceId,
  model: "test-model",
  options: [{ id: "effort", value: "xhigh" }],
};

const nextTurnSelectionHarness = Effect.fn("nextTurnSelectionHarness")(function* (
  name: string,
  canRestart = false,
  canSteer = true,
  interruptTurn: Effect.Effect<void> = Effect.void,
  steeringAcceptsAttachments = true,
  nativeGoals?: boolean,
  onSteer: (
    turn: ProviderAdapter.ProviderAdapterV2SteerInput,
  ) => Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error> = () => Effect.void,
  extraAdapters: ReadonlyArray<ProviderAdapter.ProviderAdapterV2["Service"]> = [],
) {
  const driver = ProviderDriverKind.make(nativeGoals === undefined ? "codex" : "opencode");
  const cwd = yield* checkpointWorkspace(name);
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
  const steered: string[] = [];
  const steeredSelections: Array<ModelSelection | undefined> = [];
  const interrupted: ProviderTurnId[] = [];
  const capabilities = {
    ...CodexProviderCapabilitiesV2,
    turns: {
      ...CodexProviderCapabilitiesV2.turns,
      supportsActiveSteering: canSteer,
      supportsSteeringByInterruptRestart: canRestart,
      activeSteeringAcceptsAttachments: steeringAcceptsAttachments,
      ...(nativeGoals === undefined ? {} : { supportsNativeGoals: nativeGoals }),
    },
  };
  const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const turnUpdated = (
          turn: ProviderAdapter.ProviderAdapterV2TurnInput,
          status: "running" | "interrupted",
        ) =>
          Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: {
              id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
              providerThreadId: turn.providerThread.id,
              nodeId: turn.rootNodeId,
              runAttemptId: turn.attemptId,
              nativeTurnRef: {
                driver,
                nativeId: `native:${turn.attemptId}`,
                strength: "strong",
              },
              ordinal: turn.providerTurnOrdinal,
              status,
              startedAt: now,
              completedAt: status === "running" ? null : now,
            },
          });
        const startTurn = (turn: ProviderAdapter.ProviderAdapterV2TurnInput) =>
          Effect.gen(function* () {
            started.push(turn);
            yield* turnUpdated(turn, "running");
          });
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: runSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn,
          compactThread: startTurn,
          steerTurn: (turn) =>
            Effect.sync(() => {
              steered.push(turn.message.text);
              steeredSelections.push(turn.modelSelection);
            }).pipe(Effect.andThen(onSteer(turn))),
          interruptTurn: ({ providerTurnId }) =>
            Effect.sync(() => {
              interrupted.push(providerTurnId);
            }).pipe(
              Effect.andThen(interruptTurn),
              Effect.andThen(
                Effect.forEach(
                  started.filter(
                    (turn) =>
                      ProviderTurnId.make(`provider-turn:${turn.attemptId}`) === providerTurnId,
                  ),
                  (turn) =>
                    turnUpdated(turn, "interrupted").pipe(
                      Effect.andThen(
                        Queue.offer(events, {
                          type: "turn.terminal",
                          driver,
                          providerThreadId: turn.providerThread.id,
                          providerTurnId,
                          runOrdinal: turn.runOrdinal,
                          status: "interrupted",
                          failure: null,
                          threadDisposition: "reusable",
                        }),
                      ),
                    ),
                  { discard: true },
                ),
              ),
            ),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerFromAdapters([adapter, ...extraAdapters]),
    { runEffectWorker: false },
  );
  const firstTurn = (strict = false) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make(`thread:${name}`);
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make(`project:${name}`),
        title: "Steer with changed options",
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        createdBy: "user",
        creationSource: "web",
      });
      const running = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      const first = {
        type: "message.dispatch",
        commandId: CommandId.make("first"),
        threadId,
        messageId: MessageId.make("message:first"),
        text: "first",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        ...(strict
          ? ({ creationSource: "server", systemWake: true, strictSystemWake: true } as const)
          : ({ creationSource: "web", modelSelection: runSelection } as const)),
      } as const;
      yield* orchestrator.dispatch(first);
      if (strict) yield* orchestrator.dispatch(first);
      yield* worker.drain();
      yield* Fiber.join(running);
      // Ingestion checks turn ownership under this lock after committing the running turn.
      yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(threadId, Effect.void);
      return threadId;
    });
  return {
    cwd,
    events,
    started,
    steered,
    steeredSelections,
    interrupted,
    layer,
    startFirstTurn: firstTurn(),
    firstTurn,
  };
});

it.effect("a strict wake starts once on an idle thread", () =>
  Effect.gen(function* () {
    const h = yield* nextTurnSelectionHarness("strict-idle");
    yield* Effect.gen(function* () {
      const engine = yield* Orchestrator.OrchestratorV2;
      const threadId = yield* h.firstTurn(true);
      const after = yield* engine.getThreadProjection(threadId);
      assert.lengthOf(h.started, 1);
      assert.lengthOf(after.runs, 1);
      assert.equal(after.messages[0]?.systemWake, true);
      assert.equal(after.messages[0]?.strictSystemWake, true);
      assert.equal(after.runs[0]?.status, "running");
      assert.deepEqual(h.interrupted, []);
    }).pipe(Effect.provide(h.layer));
  }),
);

it.effect(
  "a strict idle wake pins an explicit model override from Claude while active steers still reject modelSelection",
  () =>
    Effect.gen(function* () {
      const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
      const claudeDriver = ProviderDriverKind.make("claudeAgent");
      const claudeAdapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
        instanceId: claudeInstanceId,
        driver: claudeDriver,
        getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: () => Effect.die("claude must not launch"),
      };
      const pinnedSelection: ModelSelection = {
        instanceId,
        model: "gpt-6.2-sol",
        options: [{ id: "reasoningEffort", value: "high" }],
      };
      const h = yield* nextTurnSelectionHarness(
        "strict-idle-pinned",
        false,
        true,
        Effect.void,
        true,
        undefined,
        () => Effect.void,
        [claudeAdapter],
      );
      yield* Effect.gen(function* () {
        const engine = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make("thread:strict-idle-pinned");
        yield* engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-claude-thread"),
          threadId,
          projectId: ProjectId.make("project:strict-idle-pinned"),
          title: "Configured Claude",
          modelSelection: { instanceId: claudeInstanceId, model: "claude-opus-5-5" },
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: h.cwd,
          createdBy: "user",
          creationSource: "web",
        });
        const running = yield* engine.streamDomainEvents.pipe(
          Stream.filter(
            (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        const idleWake = {
          type: "message.dispatch",
          commandId: CommandId.make("strict-pinned-start"),
          threadId,
          messageId: MessageId.make("message:strict-pinned-start"),
          text: "Idle strict wake routed off Claude",
          attachments: [],
          modelSelection: pinnedSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "server",
          systemWake: true,
          strictSystemWake: true,
        } as const;
        yield* engine.dispatch(idleWake);
        yield* engine.dispatch(idleWake);
        yield* worker.drain();
        yield* Fiber.join(running);
        yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(threadId, Effect.void);

        const startedProjection = yield* engine.getThreadProjection(threadId);
        assert.lengthOf(h.started, 1);
        assert.deepEqual(h.started[0]?.modelSelection, pinnedSelection);
        assert.deepEqual(startedProjection.thread.modelSelection, pinnedSelection);
        assert.equal(startedProjection.thread.providerInstanceId, instanceId);
        assert.equal(startedProjection.thread.runtimeMode, "approval-required");
        assert.lengthOf(startedProjection.runs, 1);
        assert.deepEqual(startedProjection.runs[0]?.modelSelection, pinnedSelection);
        assert.equal(startedProjection.messages[0]?.strictSystemWake, true);

        const activeRun = startedProjection.runs[0];
        assert.isDefined(activeRun);
        const steerCommand = {
          type: "message.dispatch",
          commandId: CommandId.make("strict-active-steer"),
          threadId,
          messageId: MessageId.make("message:strict-active-steer"),
          text: "Active guidance",
          attachments: [],
          dispatchMode: { type: "steer_active", targetRunId: activeRun.id },
          createdBy: "user",
          creationSource: "server",
          systemWake: true,
          strictSystemWake: true,
        } as const;
        yield* engine
          .dispatch({ ...steerCommand, modelSelection: pinnedSelection })
          .pipe(Effect.flip);
        assert.deepEqual(h.steered, []);
        assert.deepEqual(h.interrupted, []);
        // Refusal did not burn the commandId receipt: exact active steer without modelSelection succeeds.
        yield* engine.dispatch(steerCommand);
        yield* worker.drain();
        assert.deepEqual(h.steered, ["Active guidance"]);
        assert.deepEqual(h.interrupted, []);
        assert.lengthOf((yield* engine.getThreadProjection(threadId)).runs, 1);
      }).pipe(Effect.provide(h.layer));
    }),
);

it.effect.each(["supported", "unsupported", "declined", "resultEcho"] as const)(
  "strict system wakes never queue or restart (%s)",
  (scenario) =>
    Effect.gen(function* () {
      const canSteer = scenario !== "unsupported";
      const h = yield* nextTurnSelectionHarness(
        "strict-wake",
        true,
        canSteer,
        Effect.void,
        true,
        undefined,
        (turn) =>
          scenario === "declined"
            ? Effect.fail(
                new ProviderAdapter.ProviderAdapterSteerDeclinedError({
                  driver,
                  providerThreadId: turn.providerThread.id,
                  providerTurnId: turn.providerTurnId,
                }),
              )
            : Effect.void,
      );
      yield* Effect.gen(function* () {
        const engine = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* h.startFirstTurn;
        const run = h.started[0]!;
        const wake = {
          type: "message.dispatch",
          commandId: CommandId.make("guidance"),
          messageId: MessageId.make("message:guidance"),
          threadId,
          text: "Check pending intake",
          createdBy: "user",
          creationSource: "server",
          attachments: [],
          strictSystemWake: true,
          systemWake: true,
          dispatchMode: { type: "steer_active", targetRunId: run.runId },
        } as const;
        for (const mode of [
          { type: "start_immediately" },
          { type: "steer_active", targetRunId: RunId.make("stale") },
        ] as const) {
          yield* engine.dispatch({ ...wake, dispatchMode: mode }).pipe(Effect.flip);
        }
        if (canSteer) {
          yield* engine.dispatch(wake);
          yield* engine.dispatch(wake);
        } else {
          yield* engine.dispatch(wake).pipe(Effect.flip);
        }
        yield* worker.drain();
        const after = yield* engine.getThreadProjection(threadId);
        assert.deepEqual(
          after.runs.map((r) => r.id),
          [run.runId],
        );
        assert.deepEqual(h.interrupted, []);
        assert.deepEqual(h.steered, canSteer ? [wake.text] : []);
        if (scenario === "supported" || scenario === "resultEcho") {
          const receipt = Effect.fnUntraced(function* () {
            const projection = yield* engine.getThreadProjection(threadId);
            const item = projection.turnItems.find(
              (i) => i.type === "user_message" && i.messageId === wake.messageId,
            );
            return item?.type === "user_message" ? item.strictWakeReceipt : undefined;
          });
          assert.equal(yield* receipt(), "pending");
          for (const expected of ["unconfirmed", "accepted"] as const) {
            const seen = yield* engine.streamDomainEvents.pipe(
              Stream.filter(
                (e) =>
                  e.type === "turn-item.updated" &&
                  e.payload.type === "user_message" &&
                  e.payload.messageId === wake.messageId &&
                  e.payload.strictWakeReceipt === expected,
              ),
              Stream.take(1),
              Stream.runDrain,
              Effect.forkScoped,
            );
            yield* Queue.offer(h.events, {
              type: "steer.updated",
              driver: scenario === "resultEcho" ? ProviderDriverKind.make("claudeAgent") : driver,
              threadId,
              runId: run.runId,
              messageId: wake.messageId,
              status: "completed",
              ...(expected !== "accepted"
                ? {}
                : scenario === "resultEcho"
                  ? { resultEcho: true as const }
                  : { atPromptStart: true as const }),
            });
            yield* Fiber.join(seen);
            assert.equal(yield* receipt(), expected);
          }
        }
        assert.equal(
          after.messages.filter(
            (m) => m.id === wake.messageId && m.systemWake && m.runId === run.runId,
          ).length,
          canSteer ? 1 : 0,
        );
      }).pipe(Effect.provide(h.layer));
    }),
);

it.effect.each([
  { creationSource: "server" },
  { creationSource: "server", systemWake: true },
  { creationSource: "web", systemWake: true },
] as const)("releases a held wake after a restart continuation: %j", (wake) =>
  Effect.gen(function* () {
    const { events, started, layer, startFirstTurn } =
      yield* nextTurnSelectionHarness("restart-held-wake");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const source = started[0]!;
      for (const [text, provenance] of [
        ["human", { creationSource: "web" }],
        ["wake", wake],
      ] as const) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(text),
          threadId,
          messageId: MessageId.make(`message:${text}`),
          text,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          ...provenance,
        });
      }
      const before = yield* orchestrator.getThreadProjection(threadId);
      const now = yield* DateTime.now;
      // Seed the rows restart recovery leaves behind before it dispatches the continuation.
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          ...before.runs.map((run) => ({
            id: EventId.make(`restart:${run.id}`),
            type: "run.updated" as const,
            threadId,
            runId: run.id,
            occurredAt: now,
            payload:
              run.status === "queued"
                ? { ...run, queueHeld: true }
                : { ...run, status: "cancelled" as const, completedAt: now },
          })),
          ...before.providerTurns.map((turn) => ({
            id: EventId.make(`restart:${turn.id}`),
            type: "provider-turn.updated" as const,
            threadId,
            occurredAt: now,
            payload: { ...turn, status: "cancelled" as const, completedAt: now },
          })),
        ],
      });
      const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
        orchestrator.streamDomainEvents.pipe(
          Stream.filter(predicate),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
      const continuationRunning = yield* watch(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
      );
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("continue"),
        threadId,
        messageId: MessageId.make("message:continue"),
        text: "Continue where you left off.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        restartContinuationOfRunId: source.runId,
      });
      yield* worker.drain();
      yield* Fiber.join(continuationRunning);
      assert.lengthOf(started, 2);
      const continuation = started[1]!;
      const running = yield* orchestrator.getThreadProjection(threadId);
      const turn = running.providerTurns.find(
        (row) => row.runAttemptId === continuation.attemptId,
      )!;
      assert.deepEqual(
        running.runs.filter((run) => run.queueHeld).map((run) => run.userMessageId),
        [MessageId.make("message:human"), MessageId.make("message:wake")],
      );
      // Completion is projected before the post-checkpoint reaction releases the wake.
      const released = yield* watch(
        (event) =>
          event.type === "run.updated" &&
          event.payload.userMessageId === "message:wake" &&
          event.payload.queueHeld === false,
      );
      const completed = yield* watch(
        (event) =>
          event.type === "run.updated" &&
          event.runId === continuation.runId &&
          event.payload.status === "completed",
      );
      yield* Queue.offer(events, {
        type: "provider_turn.updated",
        driver,
        providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
      });
      yield* Queue.offer(events, {
        type: "turn.terminal",
        driver,
        providerThreadId: turn.providerThreadId,
        providerTurnId: turn.id,
        runOrdinal: continuation.runOrdinal,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Fiber.join(completed);
      yield* worker.drain();
      yield* Fiber.join(released);
      yield* orchestrator.resumeQueuedRuns;
      yield* worker.drain();
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.deepInclude(
        after.runs.find((run) => run.userMessageId === "message:human"),
        {
          status: "queued",
          queueHeld: true,
        },
      );
      assert.equal(
        after.runs.find((run) => run.userMessageId === "message:wake")?.queueHeld,
        false,
      );
      assert.deepEqual(
        started.slice(2).map((input) => input.message.text),
        ["wake"],
      );
    }).pipe(Effect.provide(layer));
  }),
);

const goalHarness = Effect.fn("goalHarness")(function* (name: string, nativeGoals?: boolean) {
  const harness = yield* nextTurnSelectionHarness(
    name,
    false,
    true,
    Effect.void,
    true,
    nativeGoals,
  );
  const send = (id: string, text: string, delivery: "queue" | "auto", freshContext = false) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(id),
        threadId: ThreadId.make(`thread:${name}`),
        messageId: MessageId.make(`message:${id}`),
        text,
        attachments: [],
        modelSelection: runSelection,
        ...(freshContext ? { freshContext } : {}),
        ...(delivery === "queue"
          ? { dispatchMode: { type: "queue_after_active" } }
          : { dispatchMode: { type: "start_immediately" }, deliveryIntent: "auto" }),
        createdBy: "user",
        creationSource: "web",
      });
    });
  const read = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const projection = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(threadId);
      const textOf = (run: (typeof projection.runs)[number]) =>
        projection.messages.find((message) => message.id === run.userMessageId)?.text;
      return {
        queue: projection.runs
          .filter((run) => run.status === "queued")
          .toSorted((left, right) => (left.queuePosition ?? 0) - (right.queuePosition ?? 0))
          .map(textOf),
        started: harness.started.map((turn) => turn.message.text),
        stopRequested: projection.turnItems.some(
          (item) =>
            item.type === "run_interrupt_request" && item.runId === harness.started[0]?.runId,
        ),
      };
    });
  return { ...harness, send, read };
});

it.effect("keeps a quiet dispatch's flag on the run it queues", () =>
  Effect.gen(function* () {
    const { layer, startFirstTurn } = yield* goalHarness("quiet-dispatch");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = yield* startFirstTurn;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("quiet"),
        threadId,
        messageId: MessageId.make("message:quiet"),
        text: "Routine sweep",
        attachments: [],
        modelSelection: runSelection,
        quiet: true,
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "mcp",
      });
      const { runs } = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        runs.map((run) => [run.status, run.quiet === true]),
        [
          ["running", false],
          ["queued", true],
        ],
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("release checks refuse arrivals before receipt creation and preserve retry IDs", () =>
  Effect.gen(function* () {
    const h = yield* nextTurnSelectionHarness("release-admission");
    const state = h.cwd + "/server-runtime.json";
    yield* Effect.gen(function* () {
      const engine = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("thread:release-admission");
      yield* engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("project:release-admission"),
        title: "Admission",
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: h.cwd,
        createdBy: "user",
        creationSource: "web",
      });
      const first = {
        type: "message.dispatch",
        commandId: CommandId.make("first"),
        threadId,
        messageId: MessageId.make("first"),
        text: "one",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      } as const;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { db } = yield* ReleaseAdmission.install(state, "earlier");
          db.exec("UPDATE admission SET phase='checking', operation='release'");
          for (const kind of ["web", "server"] as const) {
            for (const systemWake of [false, true]) {
              const attempt = yield* Effect.result(
                engine.dispatch({ ...first, creationSource: kind, systemWake }),
              );
              assert.equal(attempt._tag, "Failure");
            }
          }
          assert.equal(db.prepare("SELECT veto FROM admission").get()?.veto, 4);
          assert.lengthOf((yield* engine.getThreadProjection(threadId)).messages, 0);
          db.exec("UPDATE admission SET phase='sealed'");
        }),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { db } = yield* ReleaseAdmission.install(state, "replacement");
          assert.isTrue(ReleaseAdmission.paused());
          assert.equal((yield* Effect.result(engine.dispatch(first)))._tag, "Failure");
          assert.isFalse(yield* worker.runOnce());
          db.exec("UPDATE admission SET phase='open',operation=NULL");
          yield* engine.dispatch(first);
          yield* engine.dispatch(first);
          // Force the seal with real outstanding work. The controller would
          // refuse this state, but even then no provider effect may be claimed.
          db.exec("UPDATE admission SET phase='sealed',operation='forced-test'");
          assert.isFalse(yield* worker.runOnce());
          assert.lengthOf(h.started, 0);
          db.exec("UPDATE admission SET phase='open',operation=NULL");
          yield* worker.drain();
          const after = yield* engine.getThreadProjection(threadId);
          assert.lengthOf(after.runs, 1);
          assert.lengthOf(after.messages, 1);
          assert.lengthOf(h.started, 1);
          assert.equal(db.prepare("SELECT active FROM admission").get()?.active, 0);
        }),
      );
    }).pipe(Effect.provide(h.layer));
  }),
);
