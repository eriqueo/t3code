import {
  CONTEXT_RENEWAL_PROMPT,
  renewalCapacity,
  type OrchestrationV2Command,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Effect from "effect/Effect";

import { isActiveRun } from "./CommandPolicy.ts";
import { contextBoundaryOrdinal } from "./contextBoundary.ts";
import type * as ProjectionStore from "./ProjectionStore.ts";

type MessageCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

export function renewalDue(
  runs: ReadonlyArray<{ itemCount: number; compactions: number }>,
  usage:
    | Pick<
        OrchestrationV2ProviderTurnTokenUsage,
        "usedTokens" | "maxTokens" | "autoCompactThreshold"
      >
    | null
    | undefined,
) {
  const limit = renewalCapacity(usage) ?? Infinity;
  return (
    (usage != null && usage.usedTokens >= limit * 0.75) ||
    runs.length >= 60 ||
    runs.reduce((sum, r) => sum + r.itemCount, 0) >= 500 ||
    runs.reduce((sum, r) => sum + r.compactions, 0) >= 2
  );
}

/** Only an ordinary user message on a thread with nothing pending may start a fresh session. */
function canRenew(
  command: MessageCommand,
  dispatchMode: MessageCommand["dispatchMode"],
  projection: OrchestrationV2ThreadProjection,
): boolean {
  return (
    command.createdBy === "user" &&
    command.dispatchMode.type === "start_immediately" &&
    dispatchMode.type === "start_immediately" &&
    !command.freshContext &&
    !command.systemWake &&
    !command.quiet &&
    !command.idleCompaction &&
    !command.notification &&
    !command.guestMessageId &&
    !command.scheduledTaskId &&
    !command.linkedSender &&
    !command.senderThreadId &&
    !command.outputSchema &&
    !command.sourcePlanRef &&
    !command.delegatedCompletion &&
    !command.text.trimStart().startsWith("/") &&
    projection.thread.archivedAt === null &&
    projection.thread.deletedAt === null &&
    ["completed", "failed", "interrupted"].includes(
      latestExecutedRun(projection.runs)?.status ?? "",
    ) &&
    !projection.runs.some((run) => isActiveRun(run) || run.status === "queued") &&
    !projection.runtimeRequests.some((r) => r.status === "pending") &&
    !projection.providerThreads.some(
      (p) =>
        (p.pendingBackgroundTasks?.length ?? 0) > 0 ||
        (p.goal != null && p.goal.status !== "complete"),
    ) &&
    !projection.subagents.some((task) => ["pending", "running", "waiting"].includes(task.status)) &&
    !projection.contextTransfers.some((t) => t.status === "pending")
  );
}

/**
 * Plans moving a long conversation to a fresh provider session with its recent messages.
 * Returns undefined when the send continues as it is; a renewal the user asked for fails instead.
 */
export const planContextRenewal = Effect.fn("contextRenewal.plan")(function* (input: {
  readonly projectionStore: ProjectionStore.ProjectionStoreV2["Service"];
  readonly command: MessageCommand;
  readonly dispatchMode: MessageCommand["dispatchMode"];
  readonly projection: OrchestrationV2ThreadProjection;
  readonly prior: OrchestrationV2ProviderThread | undefined;
  /** The send continues an earlier run or controls a goal, so it needs its session. */
  readonly needsSession: boolean;
  readonly hasBackgroundWork: Effect.Effect<boolean>;
}) {
  const { projectionStore, command, projection, prior } = input;
  const manual =
    command.createdBy === "user" &&
    command.text === CONTEXT_RENEWAL_PROMPT &&
    !command.freshContext;
  const refusal = manual
    ? Effect.fail("Renewal needs an idle conversation with no pending work, goals or approvals.")
    : Effect.undefined;
  if (
    prior === undefined ||
    input.needsSession ||
    !canRenew(command, input.dispatchMode, projection)
  ) {
    return yield* refusal;
  }
  const contextRuns = yield* projectionStore.contextRuns(
    command.threadId,
    contextBoundaryOrdinal(projection),
  );
  const usage =
    projection.providerTurns.findLast(
      (turn) => turn.providerThreadId === prior.id && turn.tokenUsage != null,
    )?.tokenUsage ?? prior.contextUsage;
  const recent = contextRuns.slice(0, 8);
  const newest = recent[0];
  const oldest = recent.at(-1);
  if (newest === undefined || oldest === undefined || !(manual || renewalDue(contextRuns, usage))) {
    return yield* refusal;
  }
  const { turnItems } = yield* projectionStore.getThreadRecords(command.threadId, ["turnItems"], {
    turnItemRunIds: recent.map((run) => run.id),
    turnItemTypes: ["user_message", "assistant_message"],
  });
  const items = turnItems.filter(
    (item) =>
      item.parentItemId === null &&
      (item.type === "assistant_message" ||
        (item.type === "user_message" && !item.scheduledTaskId && !item.systemWake)),
  );
  // Probe before committing to a fresh session. A busy or unavailable runtime
  // defers automatic renewal without rejecting the user's ordinary send.
  if (items.length === 0 || (yield* input.hasBackgroundWork)) return yield* refusal;
  return {
    items,
    renewal: {
      from: oldest.ordinal,
      to: newest.ordinal,
      source: prior.id,
      instance: prior.providerInstanceId,
    },
  };
});
