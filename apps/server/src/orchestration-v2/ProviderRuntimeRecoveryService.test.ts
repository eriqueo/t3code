import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as EffectWorker from "./EffectWorker.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import * as ServerSettings from "../serverSettings.ts";

it.layer(NodeCrypto.layer)("Startup recovery", (it) => {
  it.effect(
    "leaves a finished shell still owed its wake out of the restart note, but reports unfinished work",
    () => {
      const threadId = ThreadId.make("thread_owed_wake_note");
      const runId = RunId.make("run_owed_wake_note");
      const providerThreadId = ProviderThreadId.make("provider_thread_owed_wake_note");
      const claude = ProviderInstanceId.make("claude");
      let committedInput: Parameters<EventSink.EventSinkV2["Service"]["commitCommand"]>[0] | null =
        null;
      const projection = {
        thread: { id: threadId },
        runtimeRequests: [],
        providerSessions: [],
        providerThreads: [
          {
            id: providerThreadId,
            ownerNodeId: null,
            driver: ProviderDriverKind.make("claudeAgent"),
            providerInstanceId: claude,
            status: "idle",
            pendingBackgroundTasks: [
              // Claude reported this shell done (exit 0); the restart came before its wake.
              { taskId: "bh4peix1n", kind: "command", description: "Run checks", ended: true },
              { taskId: "bwatch01", kind: "monitor", description: "Watch the deploy" },
            ],
          },
        ],
        providerTurns: [],
        runs: [
          {
            id: runId,
            ordinal: 1,
            status: "completed",
            providerInstanceId: claude,
            providerThreadId,
          },
        ],
        attempts: [],
        nodes: [],
        subagents: [],
        messages: [],
        turnItems: [],
      } as unknown as OrchestrationV2ThreadProjection;
      const layer = ProviderRuntimeRecovery.layer.pipe(
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getRecoveryThreadIds: () => Effect.succeed([threadId]),
              getRuntimeRecoveryProjection: () => Effect.succeed(projection),
            }),
            Layer.mock(EventSink.EventSinkV2)({
              commitCommand: (input) => {
                committedInput = input;
                return Effect.succeed({ committed: true, cancelledEffectCount: 0 } as never);
              },
            }),
            IdAllocator.layer,
            Layer.mock(EffectWorker.OrchestrationEffectWorkerV2)({
              runRecoveryOnce: Effect.succeed(false),
            }),
            Layer.mock(EffectOutbox.EffectOutboxV2)({
              reconcileAfterProcessLoss: Effect.succeed({ requeued: 0, cancelled: 0 }),
            }),
          ),
        ),
      );

      return Effect.gen(function* () {
        yield* (yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService).reconcile("startup");
        const events = committedInput?.events ?? [];
        const recorded = events.flatMap((event) =>
          event.type === "run.background-work-cancelled"
            ? event.payload.restartCancelledBackgroundWork
            : [],
        );
        assert.deepEqual(
          recorded.map((work) => ({ kind: work.kind, id: work.id })),
          [{ kind: "monitor", id: "bwatch01" }],
        );
        // The stale roster still clears, so nothing holds the thread open afterwards.
        assert.isTrue(
          events.some(
            (event) =>
              event.type === "provider-thread.updated" &&
              event.payload.id === providerThreadId &&
              (event.payload.pendingBackgroundTasks ?? []).length === 0,
          ),
        );
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect.each([
    "queued",
    "preparing",
    "starting",
    "starting-web",
    "starting-other-request",
    "starting-own-request",
    "starting-scheduled",
    "starting-server",
    "starting-strict-wake",
    "starting-server-wake",
    "starting-system-wake",
    "starting-steered",
    "running",
    "running-delegated",
    "running-delegated-capped",
    "running-delegated-snoozed",
    "running-delegated-stopped",
    "running-resume",
  ] as const)("recovers $0 work after restart", (scenario) => {
    const status = scenario.startsWith("starting")
      ? "starting"
      : scenario.startsWith("running")
        ? "running"
        : scenario;
    const resent =
      scenario === "starting-scheduled" ||
      scenario === "starting-server" ||
      scenario === "starting-server-wake" ||
      scenario === "starting-system-wake" ||
      scenario === "running-delegated";
    const terminalized =
      scenario === "starting-strict-wake" ||
      status === "preparing" ||
      scenario === "starting-own-request" ||
      scenario === "starting-steered" ||
      scenario === "running-delegated-capped" ||
      scenario === "running-delegated-snoozed" ||
      scenario === "running-delegated-stopped" ||
      scenario === "running-resume";
    const startedAt =
      status === "running" || scenario === "starting-steered"
        ? DateTime.makeUnsafe("2026-11-01T19:34:40.403Z")
        : null;
    const threadId = ThreadId.make("thread_queued_restart");
    const runId = RunId.make("run_queued_restart");
    const attemptId = RunAttemptId.make("attempt_queued_restart");
    const steeredAttemptId = RunAttemptId.make("attempt_queued_restart_steered");
    const rootNodeId = NodeId.make("node_queued_restart");
    let committedInput: Parameters<EventSink.EventSinkV2["Service"]["commitCommand"]>[0] | null =
      null;
    const written: Array<EffectOutbox.PendingOrchestrationEffectV2> = [];
    const projection = {
      thread: {
        id: threadId,
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        snoozedUntil:
          scenario === "running-delegated-snoozed"
            ? DateTime.makeUnsafe("2099-07-25T09:00:00.000Z")
            : null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        ...(scenario === "running-resume"
          ? {
              limitRecovery: {
                runId: RunId.make("run_queued_restart_limited"),
                resetAt: "2026-11-01T19:34:00.000Z",
                autoResume: true,
              },
            }
          : {}),
      },
      runtimeRequests: scenario.endsWith("request")
        ? [
            {
              id: RuntimeRequestId.make("pending-recovery-request"),
              nodeId:
                scenario === "starting-own-request" ? rootNodeId : NodeId.make("other-run-request"),
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "message" },
            },
          ]
        : [],
      providerSessions: [],
      providerThreads: [],
      providerTurns:
        scenario === "starting-steered"
          ? [
              {
                id: ProviderTurnId.make("provider_turn_queued_restart_steered"),
                runAttemptId: steeredAttemptId,
                status: "interrupted",
              },
            ]
          : [],
      runs: [
        {
          id: runId,
          status,
          startedAt,
          rootNodeId,
          activeAttemptId: attemptId,
          userMessageId: MessageId.make("message_queued_restart"),
          queuePosition: 1,
          providerInstanceId: ProviderInstanceId.make("codex"),
          ...(scenario === "running-resume"
            ? { usageLimitContinuationOfRunId: RunId.make("run_queued_restart_limited") }
            : {}),
          ...(status === "preparing"
            ? {
                workspacePreparation: {
                  type: "worktree",
                  baseRef: "parent-local-commit",
                  startFromOrigin: false,
                },
              }
            : {}),
        },
      ],
      attempts: [
        ...(scenario === "starting-steered"
          ? [{ id: steeredAttemptId, runId, rootNodeId, status: "interrupted" }]
          : []),
        {
          id: attemptId,
          runId,
          rootNodeId,
          status: status === "running" ? "running" : "pending",
          startedAt: status === "running" ? startedAt : null,
        },
      ],
      nodes: [
        ...(scenario === "starting-other-request"
          ? [
              {
                id: NodeId.make("other-run-request"),
                runId: RunId.make("earlier-run"),
                status: "waiting",
              },
            ]
          : []),
        {
          id: rootNodeId,
          runId,
          status: status === "running" ? "running" : "pending",
          startedAt: status === "running" ? startedAt : null,
        },
      ],
      subagents: [],
      messages:
        status === "starting" || status === "running"
          ? [
              {
                id: MessageId.make("message_queued_restart"),
                ...(scenario.startsWith("running-delegated")
                  ? { createdBy: "agent", creationSource: "mcp" }
                  : scenario === "running-resume"
                    ? { createdBy: "agent", creationSource: "server" }
                    : { createdBy: "user" }),
                ...(scenario === "starting-strict-wake"
                  ? { creationSource: "server", systemWake: true, strictSystemWake: true }
                  : {}),
                ...(scenario === "starting-scheduled" ? { scheduledTaskId: "scheduled-task" } : {}),
                ...(scenario === "starting-server" || scenario === "starting-server-wake"
                  ? { creationSource: "server" }
                  : scenario === "starting-web"
                    ? { creationSource: "web" }
                    : {}),
                ...(scenario === "starting-server-wake" || scenario === "starting-system-wake"
                  ? { systemWake: true }
                  : {}),
              },
            ]
          : [],
      turnItems:
        scenario === "starting-own-request"
          ? [
              {
                id: TurnItemId.make("pending-recovery-request-card"),
                type: "user_input_request",
                requestId: RuntimeRequestId.make("pending-recovery-request"),
                nodeId: rootNodeId,
                status: "pending",
                questions: [{ question: "Resume the pending work?" }],
              },
            ]
          : scenario === "running-delegated-stopped"
            ? [
                {
                  id: TurnItemId.make("turn_item_queued_restart_stop"),
                  type: "run_interrupt_request",
                  runId,
                  nodeId: rootNodeId,
                  status: "completed",
                },
              ]
            : [],
    } as unknown as OrchestrationV2ThreadProjection;
    const layer = ProviderRuntimeRecovery.layer.pipe(
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getRecoveryThreadIds: () => Effect.succeed([threadId]),
            // Like the store, recovery state carries only provider turns that have not ended.
            getRuntimeRecoveryProjection: () =>
              Effect.succeed({
                ...projection,
                providerTurns: projection.providerTurns.filter((turn) => turn.status === "running"),
              }),
            getMessagesById: (requestedThreadId, messageIds) =>
              Effect.succeed(
                new Map(
                  projection.messages
                    .filter(
                      (message) =>
                        requestedThreadId === threadId && messageIds.includes(message.id),
                    )
                    .map((message) => [message.id, message]),
                ),
              ),
            getThreadRecords: () => Effect.succeed(projection),
          }),
          Layer.mock(EventSink.EventSinkV2)({
            commitCommand: (input) => {
              committedInput = input;
              return Effect.succeed({ committed: true, cancelledEffectCount: 0 } as never);
            },
            writeWithEffects: (input) => {
              written.push(...input.effects);
              return Effect.succeed([]);
            },
          }),
          IdAllocator.layer,
          Layer.mock(EffectWorker.OrchestrationEffectWorkerV2)({
            runRecoveryOnce: Effect.succeed(false),
          }),
          Layer.mock(EffectOutbox.EffectOutboxV2)({
            // Three earlier restarts each cut a resend the worker had claimed.
            listByCommandId: () =>
              Effect.succeed(
                scenario === "running-delegated-capped"
                  ? ([1, 1, 1].map((attemptCount) => ({ attemptCount })) as never)
                  : [],
              ),
            reconcileAfterProcessLoss: Effect.succeed({ requeued: 0, cancelled: 0 }),
          }),
        ),
      ),
    );

    return Effect.gen(function* () {
      const summary =
        yield* (yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService).reconcile("startup");
      assert.equal(summary.terminalizedRuns, terminalized ? 1 : 0);
      const command = committedInput;
      assert.isNotNull(command);
      if (command === null) return;
      const runEvent = command.events.find((event) => event.type === "run.updated");
      const attemptEvent = command.events.find((event) => event.type === "run-attempt.updated");
      const nodeEvent = command.events.find((event) => event.type === "node.updated");
      assert.deepInclude(runEvent?.type === "run.updated" ? runEvent.payload : null, {
        status: terminalized ? "cancelled" : resent ? "starting" : "queued",
        startedAt: scenario === "starting-steered" ? startedAt : null,
      });
      assert.isEmpty(command.effects);
      assert.deepEqual(
        written.map((effect) => effect.request),
        resent ? [{ type: "provider-turn.start", runId }] : [],
      );
      if (terminalized) {
        assert.equal(
          attemptEvent?.type === "run-attempt.updated" ? attemptEvent.payload.status : null,
          "cancelled",
        );
        assert.equal(
          nodeEvent?.type === "node.updated" ? nodeEvent.payload.status : null,
          scenario === "starting-own-request" ? null : "cancelled",
        );
      } else {
        if (!resent) {
          assert.equal(runEvent?.type === "run.updated" ? runEvent.payload.queuePosition : null, 1);
          assert.equal(runEvent?.type === "run.updated" ? runEvent.payload.queueHeld : false, true);
        }
        if (status === "running") {
          assert.deepInclude(
            attemptEvent?.type === "run-attempt.updated" ? attemptEvent.payload : null,
            { status: "pending", startedAt: null },
          );
          assert.deepInclude(nodeEvent?.type === "node.updated" ? nodeEvent.payload : null, {
            status: "pending",
            startedAt: null,
          });
        } else {
          assert.isUndefined(attemptEvent);
          assert.isUndefined(nodeEvent);
        }
      }
      // The unsent auto-resume gets a fresh request id so the limit worker sends it again.
      if (scenario === "running-resume") {
        const rearmed = command.events.find((event) => event.type === "thread.metadata-updated");
        assert.equal(
          rearmed?.type === "thread.metadata-updated"
            ? rearmed.payload.limitRecovery?.requestId
            : null,
          command.commandId,
        );
      }
    }).pipe(Effect.provide(layer));
  });
});
