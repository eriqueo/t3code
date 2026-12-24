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

import { isActiveRun } from "../orchestration-v2/CommandPolicy.ts";
import type {
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  OrchestratorThreadNotFoundError,
} from "../orchestration-v2/Orchestrator.ts";
import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type * as ProjectStore from "../orchestration-v2/ProjectStore.ts";

type Command<Type extends OrchestrationV2ServerCommand["type"]> = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: Type }
>;
type MessageCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
type TrackerCommand = Command<
  "thread.note.append" | "thread.project.reassign" | "permission_request.record"
>;
type Events = Ref.Ref<Array<OrchestrationV2DomainEvent>>;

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
export function makeTrackerCommands(deps: {
  readonly projectionStore: ProjectionStore.ProjectionStoreV2["Service"];
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly emit: (
    events: Events,
    command: OrchestrationV2ServerCommand,
  ) => <Event extends OrchestrationV2DomainEvent>(
    event: Omit<Event, "id">,
  ) => Effect.Effect<Event, OrchestratorDispatchError>;
  readonly nextTurnItemOrdinal: (
    projection: Pick<OrchestrationV2ThreadProjection, "thread">,
  ) => Effect.Effect<number, OrchestratorProjectionError>;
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
  const { projectionStore, projects, emit, dispatchError, projectionError } = deps;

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

  return Effect.fn("trackerCommands.dispatch")(function* (command: TrackerCommand, events: Events) {
    switch (command.type) {
      case "thread.note.append":
        return yield* appendNote(command, events);
      case "thread.project.reassign":
        return yield* reassignProject(command, events);
      case "permission_request.record":
        return yield* recordPermissionRequest(command, events);
    }
  });
}
