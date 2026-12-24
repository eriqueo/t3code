import {
  CommandId,
  MessageId,
  ThreadId,
  type TrackerV2Wake,
  type TrackerV2AskAnswerInput,
  type TrackerV2AskResult,
  type TrackerV2Error,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { ASK_ANSWER_WAKE_PREFIX, WORK_INBOX_WAKE_PREFIX } from "./AutomaticStartAdmission.ts";
import * as TrackerV2Hub from "./TrackerV2Hub.ts";

type WakeResult =
  | { readonly dispatched: true }
  | {
      readonly dispatched: false;
      readonly reason: "not_a_t3_session" | "thread_not_found" | "thread_archived";
    };

export class TrackerAskWakeError extends Schema.TaggedError<TrackerAskWakeError>()(
  "TrackerAskWakeError",
  { threadId: ThreadId, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not wake thread ${this.threadId} from Tracker.`;
  }
}

/** Delivers answers and new work to linked conversations. */
export class TrackerAskWakes extends Context.Service<
  TrackerAskWakes,
  {
    /** Safe to repeat: each delivery of an event shares a command id, so its thread hears it once. */
    readonly deliver: (wake: TrackerV2Wake) => Effect.Effect<WakeResult, TrackerAskWakeError>;
    /**
     * Answers an ask and wakes its thread, since the hub may not be set up to call back. Fails
     * only when the answer was not saved.
     */
    readonly answerAsk: (
      input: TrackerV2AskAnswerInput,
    ) => Effect.Effect<typeof TrackerV2AskResult.Type, TrackerV2Error>;
  }
>()("t3/tracker/TrackerAskWakes") {}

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
  const scope = yield* Effect.scope;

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

  const wakeForAnswer = Effect.fn("TrackerAskWakes.wakeForAnswer")(function* ({
    ask,
  }: typeof TrackerV2AskResult.Type) {
    const { work } = yield* hub.workDetail({ id: ask.workId });
    yield* deliver({
      schemaVersion: 2,
      event: "ask_answered",
      wakeId: `ask:${ask.id}`,
      workId: work.id,
      domainId: work.domainId,
      workTitle: work.title,
      askId: ask.id,
      askTitle: ask.title,
      answerOptionId: ask.answerOptionId,
      answerLabel: ask.options.find((option) => option.id === ask.answerOptionId)?.label ?? null,
      answerNote: ask.answerNote,
      answeredBy: ask.answeredBy,
      session: work.session,
    });
  });

  const answerAsk: TrackerAskWakes["Service"]["answerAsk"] = Effect.fn("TrackerAskWakes.answerAsk")(
    function* (input) {
      // A client that disconnects after answering must not cancel the wake.
      const answering = yield* hub.askAnswer(input).pipe(
        Effect.tap((result) =>
          wakeForAnswer(result).pipe(
            Effect.catch((error) =>
              Effect.logWarning("Saved an answer but could not wake its thread", {
                askId: result.ask.id,
                error: error._tag,
              }),
            ),
          ),
        ),
        Effect.forkIn(scope),
      );
      return yield* Fiber.join(answering);
    },
  );

  return TrackerAskWakes.of({ deliver, answerAsk });
});

export const layer = Layer.effect(TrackerAskWakes, make);
