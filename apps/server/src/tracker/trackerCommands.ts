import {
  MessageId,
  TurnItemId,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Ref from "effect/Ref";
import * as Result from "effect/Result";

import { isActiveRun } from "../orchestration-v2/CommandPolicy.ts";
import {
  decideDecisionDigestSubmit,
  decideDecisionDigestUpsert,
  type DecisionDigestItem,
} from "../orchestration-v2/DecisionDigestDecider.ts";
import type { PendingOrchestrationEffectV2 } from "../orchestration-v2/EffectOutbox.ts";
import type {
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  OrchestratorThreadNotFoundError,
} from "../orchestration-v2/Orchestrator.ts";
import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import type * as TrackerHub from "./TrackerHub.ts";

type Command<Type extends OrchestrationV2ServerCommand["type"]> = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: Type }
>;
type MessageCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
type TrackerCommand = Command<
  | "thread.note.append"
  | "thread.project.reassign"
  | "permission_request.record"
  | "thread.decisionDigest.upsert"
  | "thread.decisionDigest.submit"
>;
type Events = Ref.Ref<Array<OrchestrationV2DomainEvent>>;
type Effects = Ref.Ref<Array<PendingOrchestrationEffectV2>>;

/** The two events that add an assistant note no run produced. */
export function passiveNoteEvents(
  prefix: "opening-note" | "thread-note",
  threadId: ThreadId,
  { messageId, text }: { readonly messageId: MessageId; readonly text: string },
  now: DateTime.Utc,
  ordinal: number,
) {
  return [
    {
      type: "message.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: messageId,
        threadId,
        runId: null,
        nodeId: null,
        text,
        role: "assistant",
        createdBy: "agent",
        creationSource: "server",
        attachments: [],
        streaming: false,
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      type: "turn-item.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make(`${prefix}:${messageId}`),
        type: "assistant_message",
        threadId,
        messageId,
        text,
        streaming: false,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
    },
  ] satisfies ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>;
}

/** A strict wake starts an idle thread or steers the exact run it names, and nothing else. */
export function strictWakeIsDeliverable(
  command: MessageCommand,
  dispatchMode: MessageCommand["dispatchMode"],
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "runtimeRequests">,
): boolean {
  const requested = command.dispatchMode;
  const exactSteer =
    requested.type === "steer_active" &&
    dispatchMode.type === "steer_active" &&
    dispatchMode.targetRunId === requested.targetRunId;
  const idle =
    requested.type === "start_immediately" &&
    dispatchMode.type === "start_immediately" &&
    !projection.runs.some((run) => isActiveRun(run) || run.status === "queued");
  return (
    command.systemWake === true &&
    command.creationSource === "server" &&
    command.deliveryIntent === undefined &&
    !command.freshContext &&
    (idle || command.modelSelection === undefined) &&
    command.attachments.length === 0 &&
    (idle || exactSteer) &&
    !projection.runs.some((run) => run.status === "queued" && run.queueHeld) &&
    !projection.runtimeRequests.some((request) => request.status === "pending")
  );
}

/** Handlers for the commands only this fork's Tracker integration sends. */
export function makeTrackerCommands<E, R>(deps: {
  readonly projectionStore: ProjectionStore.ProjectionStoreV2["Service"];
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly trackerHub: TrackerHub.TrackerHub["Service"];
  readonly emit: (
    events: Events,
    command: OrchestrationV2ServerCommand,
  ) => <Event extends OrchestrationV2DomainEvent>(
    event: Omit<Event, "id">,
  ) => Effect.Effect<Event, OrchestratorDispatchError>;
  readonly nextTurnItemOrdinal: (
    projection: Pick<OrchestrationV2ThreadProjection, "thread">,
  ) => Effect.Effect<number, OrchestratorProjectionError>;
  readonly dispatchMessage: (
    command: MessageCommand,
    events: Events,
    effects: Effects,
  ) => Effect.Effect<unknown, E, R>;
  readonly providerTurnForRun: (
    projection: Pick<OrchestrationV2ThreadProjection, "providerTurns" | "attempts">,
    run: OrchestrationV2Run,
  ) => OrchestrationV2ProviderTurn | undefined;
  readonly hasUnfinishedWork: (
    projection: Pick<OrchestrationV2ThreadProjection, "runs" | "runtimeRequests">,
  ) => boolean;
  // Passed in because importing the orchestrator here would be circular.
  readonly dispatchError: (
    command: OrchestrationV2ServerCommand,
    cause: unknown,
  ) => OrchestratorDispatchError;
  readonly projectionError: (threadId: ThreadId, cause: unknown) => OrchestratorProjectionError;
  readonly threadNotFoundError: (threadId: ThreadId) => OrchestratorThreadNotFoundError;
}) {
  const { projectionStore, projects, trackerHub, emit, dispatchError, projectionError } = deps;

  const appendNote = Effect.fn("trackerCommands.appendNote")(function* (
    command: Command<"thread.note.append">,
    events: Events,
  ) {
    const thread = yield* projectionStore
      .findThread(command.threadId)
      .pipe(Effect.mapError((cause) => projectionError(command.threadId, cause)));
    if (thread === null || thread.deletedAt !== null) {
      return yield* deps.threadNotFoundError(command.threadId);
    }
    const ordinal = yield* deps.nextTurnItemOrdinal({ thread });
    const now = yield* DateTime.now;
    for (const event of passiveNoteEvents("thread-note", command.threadId, command, now, ordinal)) {
      yield* emit(events, command)(event);
    }
  });

  const recordPermissionRequest = Effect.fn("trackerCommands.recordPermissionRequest")(function* (
    command: Command<"permission_request.record">,
    events: Events,
  ) {
    const projection = yield* projectionStore
      .getRunCardRecords(command.threadId, command.runId, command.nodeId, "permission_request")
      .pipe(Effect.mapError((cause) => projectionError(command.threadId, cause)));
    const run = projection.runs.find((candidate) => candidate.id === command.runId);
    if (run === undefined) {
      return yield* dispatchError(command, `Run ${command.runId} was not found.`);
    }
    const existing = projection.turnItems.find((item) => item.id === command.turnItemId);
    if (existing !== undefined && existing.type !== "permission_request") {
      return yield* dispatchError(
        command,
        `Turn item ${command.turnItemId} is not a permission request.`,
      );
    }
    if (existing === undefined && run.rootNodeId !== command.nodeId) {
      return yield* dispatchError(
        command,
        `Node ${command.nodeId} is not the root of run ${command.runId}.`,
      );
    }
    const nodeId = existing?.nodeId ?? command.nodeId;
    const now = yield* DateTime.now;
    const pending = command.permissionStatus === "pending";
    const { type: _type, commandId: _commandId, turnItemId: _turnItemId, ...fields } = command;
    const turnItem: OrchestrationV2TurnItem = {
      ...fields,
      id: command.turnItemId,
      ...(existing === undefined
        ? {
            providerThreadId: run.providerThreadId,
            providerTurnId: deps.providerTurnForRun(projection, run)?.id ?? null,
          }
        : {
            nodeId: existing.nodeId,
            providerThreadId: existing.providerThreadId,
            providerTurnId: existing.providerTurnId,
          }),
      nativeItemRef: null,
      parentItemId: null,
      ordinal: existing?.ordinal ?? (yield* deps.nextTurnItemOrdinal(projection)),
      status: pending
        ? "waiting"
        : command.permissionStatus === "approved"
          ? "completed"
          : "cancelled",
      title: `${command.enforcer}: ${command.action}`,
      startedAt: existing?.startedAt ?? now,
      completedAt: pending ? null : now,
      updatedAt: now,
      type: "permission_request",
    };
    yield* emit(
      events,
      command,
    )({
      type: "turn-item.updated",
      threadId: command.threadId,
      runId: command.runId,
      nodeId,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: turnItem,
    });
  });

  const reassignProject = Effect.fn("trackerCommands.reassignProject")(function* (
    command: Command<"thread.project.reassign">,
    events: Events,
  ) {
    const reject = (cause: string) => dispatchError(command, `Thread ${command.threadId} ${cause}`);
    const getProject = (projectId: typeof command.projectId) =>
      projects.get(projectId).pipe(Effect.mapError((cause) => dispatchError(command, cause)));
    const projection = yield* projectionStore
      .getThreadRecords(command.threadId, ["runs", "runtimeRequests"], { turnItemTypes: [] })
      .pipe(Effect.mapError((cause) => projectionError(command.threadId, cause)));
    const thread = projection.thread;
    if (thread.deletedAt !== null) return yield* reject("is deleted.");
    if (deps.hasUnfinishedWork(projection)) {
      return yield* reject("still has work in progress. Finish or stop it first.");
    }
    const current = yield* getProject(thread.projectId);
    const target = yield* getProject(command.projectId);
    if (
      Option.isNone(target) ||
      target.value.deletedAt !== null ||
      target.value.archivedAt != null
    ) {
      return yield* reject(`cannot move to unavailable project ${command.projectId}.`);
    }
    if (thread.projectId === command.projectId) return;
    // A repo-root thread keeps its old workspace root as its worktree path, so provider sessions
    // bound to that directory still resume.
    const nextWorktreePath =
      thread.worktreePath !== null
        ? thread.worktreePath
        : command.preserveCwd !== false &&
            Option.isSome(current) &&
            current.value.workspaceRoot !== target.value.workspaceRoot
          ? current.value.workspaceRoot
          : null;
    const now = yield* DateTime.now;
    yield* emit(
      events,
      command,
    )({
      type: "thread.metadata-updated",
      threadId: command.threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: now,
      payload: {
        ...thread,
        projectId: command.projectId,
        worktreePath: nextWorktreePath,
        updatedAt: now,
      },
    });
  });

  const currentDigests = (
    command: Command<"thread.decisionDigest.upsert" | "thread.decisionDigest.submit">,
  ) =>
    projectionStore
      .getThreadRecords(command.threadId, ["turnItems"], {
        turnItemTypes: ["decision_digest"],
        turnItemStatuses: ["waiting", "completed"],
        messageRoles: [],
      })
      .pipe(
        Effect.mapError((cause) => dispatchError(command, cause)),
        Effect.map(({ thread, turnItems }) => ({
          thread,
          cards: turnItems.filter(
            (item): item is DecisionDigestItem =>
              item.type === "decision_digest" && item.digestStatus === "current",
          ),
        })),
      );

  /** Posts a digest card. It belongs to no run, so it neither starts nor waits for one. */
  const upsertDigest = Effect.fn("trackerCommands.upsertDigest")(function* (
    command: Command<"thread.decisionDigest.upsert">,
    events: Events,
  ) {
    const { thread, cards } = yield* currentDigests(command);
    if (thread.deletedAt !== null) {
      return yield* dispatchError(command, `Thread ${command.threadId} is deleted.`);
    }
    // The live Tracker sidebar reads domain pulses from the hub. Accept relay
    // deliveries so the hub can advance its cursor without rewriting chat history.
    if (command.digest.groupKey.startsWith("domain-pulse:")) return;
    const now = yield* DateTime.now;
    const decided = decideDecisionDigestUpsert({ command, currentCards: cards, now });
    if (decided === null) return;
    for (const item of [...decided.superseded, decided.card]) {
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: item,
      });
    }
  });

  /** A proxy client posts to Tracker first and uses this command to update the timeline. */
  const submitDigest = Effect.fn("trackerCommands.submitDigest")(function* (
    command: Command<"thread.decisionDigest.submit">,
    events: Events,
    effects: Effects,
  ) {
    const { thread, cards } = yield* currentDigests(command);
    const now = yield* DateTime.now;
    const decided =
      thread.deletedAt !== null || thread.archivedAt !== null
        ? Result.fail(`Thread ${command.threadId} is closed.`)
        : decideDecisionDigestSubmit({
            command,
            card: cards.find((card) => card.id === command.itemId) ?? null,
            now,
          });
    if (Result.isFailure(decided)) return yield* dispatchError(command, decided.failure);
    const { batch, card, projectActionMessage } = decided.success;
    if (
      command.trackerWrite !== "client-confirmed" &&
      (batch.answers.length > 0 || batch.waitActions.length > 0)
    ) {
      yield* trackerHub
        .answerBatch(batch)
        .pipe(Effect.mapError((error) => dispatchError(command, error.detail)));
    }
    yield* emit(
      events,
      command,
    )({
      type: "turn-item.updated",
      threadId: command.threadId,
      occurredAt: now,
      payload: card,
    });
    if (projectActionMessage === undefined) return;
    yield* deps.dispatchMessage(
      {
        type: "message.dispatch",
        commandId: command.commandId,
        threadId: command.threadId,
        messageId: MessageId.make(`decision-digest-submit:${command.commandId}`),
        text: projectActionMessage,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      },
      events,
      effects,
    );
  });

  return Effect.fn("trackerCommands.dispatch")(function* (
    command: TrackerCommand,
    events: Events,
    effects: Effects,
  ) {
    switch (command.type) {
      case "thread.note.append":
        return yield* appendNote(command, events);
      case "thread.project.reassign":
        return yield* reassignProject(command, events);
      case "permission_request.record":
        return yield* recordPermissionRequest(command, events);
      case "thread.decisionDigest.upsert":
        return yield* upsertDigest(command, events);
      case "thread.decisionDigest.submit":
        return yield* submitDigest(command, events, effects);
    }
  });
}
