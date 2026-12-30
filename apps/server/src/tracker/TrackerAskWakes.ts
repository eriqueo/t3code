import {
  CommandId,
  MessageId,
  ThreadId,
  type TrackerThreadLifecycle,
  type TrackerV2Wake,
  type TrackerV2AskAnswerInput,
  type TrackerV2AskResult,
  type TrackerV2Error,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { ASK_ANSWER_WAKE_PREFIX, WORK_INBOX_WAKE_PREFIX } from "./AutomaticStartAdmission.ts";
import { settlePermissionCard } from "./permissionCards.ts";
import { applyThreadLifecycle, type LifecycleResult } from "./trackerThreadLifecycle.ts";
import * as TrackerV2Hub from "./TrackerV2Hub.ts";

type WakeResult =
  | { readonly dispatched: true }
  | {
      readonly dispatched: false;
      readonly reason: "not_a_t3_session" | "thread_not_found" | "thread_archived";
    };

export class TrackerAskWakeError extends Schema.TaggedError<TrackerAskWakeError>()(
  "TrackerAskWakeError",
  { threadId: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not update thread ${this.threadId} from Tracker.`;
  }
}

/** Delivers answers and new work to linked conversations. */
export class TrackerAskWakes extends Context.Service<
  TrackerAskWakes,
  {
    /** Safe to repeat: each delivery of an event shares a command id, so its thread hears it once. */
    readonly deliver: (wake: TrackerV2Wake) => Effect.Effect<WakeResult, TrackerAskWakeError>;
    /** Settles, snoozes or reopens a thread as its work changes status. Safe to repeat. */
    readonly applyLifecycle: (
      change: TrackerThreadLifecycle,
    ) => Effect.Effect<LifecycleResult, TrackerAskWakeError>;
    /** The hub queues the wake atomically with the answer, including while paused. */
    readonly answerAsk: (
      input: TrackerV2AskAnswerInput,
    ) => Effect.Effect<typeof TrackerV2AskResult.Type, TrackerV2Error>;
  }
>()("t3/tracker/TrackerAskWakes") {}

/** Tracker mints grant ids as `pg_<hex>`; an Ask id never starts so. */
const GRANT_ID_PREFIX = "pg_";
const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const wakeText = (wake: TrackerV2Wake): string => {
  if (wake.event === "work_inbox") {
    return `New Tracker work in ${wake.domainId} (${wake.workTag}): ${wake.workTitle} [${wake.workId}]\n${wake.summary}`.trim();
  }
  const by = wake.answeredBy?.trim() || "eric";
  const note = wake.answerNote?.trim();
  const answer = [wake.answerLabel?.trim(), note ? `[${note}]` : undefined].filter(Boolean);
  return `${by === "eric" ? "Eric" : by} answered your Ask on ${wake.workTitle}: ${wake.askTitle} -> ${answer.join(" ") || "(no choice or note)"}`;
};

const make = Effect.gen(function* () {
  const hub = yield* TrackerV2Hub.TrackerV2Hub;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;

  const deliver = Effect.fn("TrackerAskWakes.deliver")(function* (
    wake: TrackerV2Wake,
  ): Effect.fn.Return<WakeResult, TrackerAskWakeError> {
    if (wake.session?.surface !== "t3") return { dispatched: false, reason: "not_a_t3_session" };
    const decoded = decodeThreadId(wake.session.id);
    if (Option.isNone(decoded)) return { dispatched: false, reason: "thread_not_found" };
    const threadId = decoded.value;
    const failed = (cause: unknown) => new TrackerAskWakeError({ threadId, cause });

    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(failed));
    if (shell === null) return { dispatched: false, reason: "thread_not_found" };
    if (shell.archivedAt !== null) return { dispatched: false, reason: "thread_archived" };

    // Tracker sends a permission decision as an answer whose Ask is the grant itself. Settle
    // the card first, so the thread no longer waits on Eric once it hears.
    if (wake.event === "ask_answered" && wake.askId.startsWith(GRANT_ID_PREFIX)) {
      yield* hub.grant({ grantId: wake.askId }).pipe(
        Effect.flatMap((grant) => settlePermissionCard(threads, grant)),
        Effect.catch((error) =>
          Effect.logWarning(`Could not read grant ${wake.askId} for its chat card.`, error),
        ),
      );
    }

    const prefix = wake.event === "ask_answered" ? ASK_ANSWER_WAKE_PREFIX : WORK_INBOX_WAKE_PREFIX;
    const id = `${prefix}${wake.wakeId}`;
    return yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(id),
        threadId,
        messageId: MessageId.make(id),
        text: wakeText(wake),
        attachments: [],
        // Starts an idle thread; steers or queues behind a running turn.
        dispatchMode: { type: "start_immediately" },
        deliveryIntent: "auto",
        systemWake: true,
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.as<WakeResult>({ dispatched: true }),
        Effect.catchTags({
          OrchestratorThreadNotFoundError: () =>
            Effect.succeed<WakeResult>({ dispatched: false, reason: "thread_not_found" }),
        }),
        Effect.mapError(failed),
      );
  });

  const applyLifecycle = (change: TrackerThreadLifecycle) =>
    applyThreadLifecycle(threads, random, change).pipe(
      Effect.catchTags({
        // The thread works, or moved since it was read. The hub asks again.
        OrchestratorDispatchError: (error) =>
          Effect.logDebug("tracker.thread-lifecycle.refused", { cause: error.cause }).pipe(
            Effect.as<LifecycleResult>({ applied: false, reason: "busy" }),
          ),
        OrchestratorThreadNotFoundError: () =>
          Effect.succeed<LifecycleResult>({ applied: false, reason: "thread_not_found" }),
      }),
      Effect.mapError((cause) => new TrackerAskWakeError({ threadId: change.session.id, cause })),
    );

  return TrackerAskWakes.of({ deliver, applyLifecycle, answerAsk: hub.askAnswer });
});

export const layer = Layer.effect(TrackerAskWakes, make);
