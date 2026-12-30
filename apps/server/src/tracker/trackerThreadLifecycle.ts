import { CommandId, ThreadId, type TrackerThreadLifecycle } from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

/** Waiting work has no wake time of its own: an answer, a question or a failure ends the snooze. */
export const TRACKER_SNOOZED_UNTIL = "9999-12-31T23:59:59.000Z";

export type LifecycleResult =
  | { readonly applied: true }
  | {
      readonly applied: false;
      /** Only `busy` is worth another try; the rest are final. */
      readonly reason:
        | "not_a_t3_session"
        | "thread_not_found"
        | "thread_archived"
        | "kept_by_user"
        | "superseded"
        | "busy";
    };

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);
const APPLIED: LifecycleResult = { applied: true };
const skipped = (
  reason: Extract<LifecycleResult, { applied: false }>["reason"],
): LifecycleResult => ({ applied: false, reason });

/**
 * Puts a thread away, or brings it back, as its Tracker work changes status. Decides from the
 * thread's own state, so repeating a change is safe and never undoes what the user did since.
 */
export const applyThreadLifecycle = Effect.fn("applyThreadLifecycle")(function* (
  threads: ThreadManagementService.ThreadManagementService["Service"],
  random: SecureRandom.SecureRandom["Service"],
  change: TrackerThreadLifecycle,
) {
  if (change.session.surface !== "t3") return skipped("not_a_t3_session");
  const decoded = decodeThreadId(change.session.id);
  if (Option.isNone(decoded)) return skipped("thread_not_found");
  const threadId = decoded.value;
  const shell = yield* threads.getThreadShell(threadId);
  if (shell === null) return skipped("thread_not_found");
  if (shell.archivedAt !== null) return skipped("thread_archived");
  const settled = shell.settledOverride === "settled";
  const commandId = `tracker-lifecycle:${change.action}:${yield* random.uuidV4()}`;

  const since = DateTime.toEpochMillis(change.since);
  const isLater = (at: DateTime.Utc | null | undefined) =>
    at != null && DateTime.toEpochMillis(at) > since;

  const trackerSnoozed =
    shell.snoozedUntil != null && DateTime.formatIso(shell.snoozedUntil) === TRACKER_SNOOZED_UNTIL;

  if (change.action === "release") {
    if (settled) return APPLIED;
    if (trackerSnoozed) {
      yield* threads.dispatch({
        type: "thread.unsnooze",
        reason: "user",
        commandId: CommandId.make(`${commandId}:wake`),
        threadId,
        snapshotAt: shell.updatedAt,
      });
    }
    // The mark an earlier link left would keep an idle chat in Active for good.
    if (shell.settledOverride === "active" && !isLater(shell.unsettledAt)) {
      yield* threads.dispatch({
        type: "thread.unsettle",
        reason: "user",
        commandId: CommandId.make(`${commandId}:unmark`),
        threadId,
        keepActive: false,
        ...(trackerSnoozed ? {} : { snapshotAt: shell.updatedAt }),
      });
    }
    return APPLIED;
  }

  if (change.action === "reopen" || change.action === "unsettle") {
    // Tracker and automatic settlement date theirs from the work, so a later one is the user's.
    if (settled && isLater(shell.settledAt)) return skipped("superseded");
    const wakes =
      change.action === "reopen" &&
      shell.snoozedUntil != null &&
      (!isLater(shell.snoozedAt) || trackerSnoozed);
    // Marks a thread that is not settled too: a settlement decided before this work was open, by
    // the idle sweep or an agent whose turn is ending, then refuses.
    if (shell.settledOverride !== "active") {
      yield* threads.dispatch({
        type: "thread.unsettle",
        reason: "user",
        commandId: CommandId.make(`${commandId}:unsettle`),
        threadId,
        snapshotAt: shell.updatedAt,
        // Keeps its place in Active.
        ...(settled
          ? {}
          : {
              restoreUnsettledAt:
                shell.unsettledAt == null ? null : DateTime.formatIso(shell.unsettledAt),
            }),
      });
    }
    if (wakes) {
      yield* threads.dispatch({
        type: "thread.unsnooze",
        reason: "user",
        commandId: CommandId.make(`${commandId}:wake`),
        threadId,
        ...(shell.settledOverride === "active" ? { snapshotAt: shell.updatedAt } : {}),
      });
    }
    return APPLIED;
  }

  // Waiting work left in Settled would lose its worktree to cleanup. The user's own stays.
  const endsSettlement =
    settled && change.action === "snooze" && change.unsettle === true && !isLater(shell.settledAt);
  if (settled && !endsSettlement) return APPLIED;
  if (shell.pinnedAt != null || shell.autoSettleDisabledAt != null) return skipped("kept_by_user");
  // The turn that closed the work is often still writing its last message.
  if (shell.activeRunId !== null) return skipped("busy");

  const { thread, messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
    messageRoles: ["user"],
  });
  if (
    // A message, Tracker's own wake included, also sets `unsettledAt` but leaves no override.
    (shell.settledOverride === "active" && isLater(shell.unsettledAt)) ||
    isLater(thread.lastSnoozeWakeAt) ||
    (isLater(shell.snoozedAt) && !trackerSnoozed) ||
    // Tracker's own wakes are stored as the user's messages.
    messages.some(
      (message) =>
        message.createdBy === "user" &&
        message.systemWake !== true &&
        message.scheduledTaskId === undefined &&
        isLater(message.createdAt),
    ) ||
    ((shell.status === "failed" || shell.status === "interrupted") &&
      isLater(shell.latestRunCompletedAt))
  ) {
    return skipped("superseded");
  }
  // Putting it away now would hide what it asks the user.
  if (shell.pendingRuntimeRequest !== null || (shell.pendingGuestMessageCount ?? 0) > 0) {
    return skipped("busy");
  }

  if (change.action === "snooze") {
    const snooze = {
      ...shell,
      snoozedUntil: shell.snoozedUntil ?? null,
      snoozedAt: shell.snoozedAt ?? null,
      latestRunCompletedAt: shell.latestRunCompletedAt ?? null,
    };
    // A snooze the user set keeps its own wake time.
    if (!ProjectionStore.isSnoozed(snooze, DateTime.toEpochMillis(yield* DateTime.now))) {
      yield* threads.dispatch({
        type: "thread.snooze",
        commandId: CommandId.make(commandId),
        threadId,
        snoozedUntil: TRACKER_SNOOZED_UNTIL,
        snapshotAt: shell.updatedAt,
      });
    }
    // Last, so a try that stops halfway leaves the thread settled for the next one.
    if (endsSettlement) {
      yield* threads.dispatch({
        type: "thread.unsettle",
        reason: "user",
        commandId: CommandId.make(`${commandId}:unsettle`),
        threadId,
      });
    }
    return APPLIED;
  }

  if (backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])) return skipped("busy");
  yield* threads.dispatch({
    type: "thread.settle",
    commandId: CommandId.make(commandId),
    threadId,
    // Both refuse if the user pins it, writes in it or changes it after the reads above.
    snapshotAt: shell.updatedAt,
    // Not now: a later settlement would look like the user's when the work reopens.
    settledAt:
      shell.latestRunCompletedAt != null && isLater(shell.latestRunCompletedAt)
        ? shell.latestRunCompletedAt
        : change.since,
    ...(shell.latestRunId === null ? {} : { expectedLatestRunId: shell.latestRunId }),
  });
  return APPLIED;
});
