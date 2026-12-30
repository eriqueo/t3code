import {
  CommandId,
  ThreadId,
  trackerWorkByThread,
  type TrackerV2WorkSummary,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import { TrackerV2Hub } from "./TrackerV2Hub.ts";

/**
 * What the hub last said about the threads linked to work. Title generation reads it so a linked
 * thread keeps its work's title, and automatic settlement so it leaves open work to Tracker. The
 * default knows no links.
 */
export class LinkedWorkTitles extends Context.Reference<{
  readonly titleFor: (threadId: string) => string | undefined;
  /** The thread has open work or is a standing orchestrator. Every thread, until the hub answers. */
  readonly isHeld: (threadId: string) => boolean;
  readonly replace: (titles: ReadonlyMap<string, string>, held: ReadonlySet<string>) => void;
}>("t3/tracker/LinkedWorkTitles", {
  defaultValue: () => ({
    titleFor: () => undefined,
    isHeld: () => false,
    replace: () => undefined,
  }),
}) {}

/** The threads Tracker settles or snoozes itself. A session may have several links; any one holds it. */
export function threadsHeldByTracker(items: readonly TrackerV2WorkSummary[]): ReadonlySet<string> {
  return new Set(
    items.flatMap((work) =>
      work.session?.surface === "t3" &&
      (work.id.endsWith("-orchestrator") || (work.status !== "done" && work.status !== "parked"))
        ? [work.session.id]
        : [],
    ),
  );
}

export const layerLinkedWorkTitles = Layer.sync(LinkedWorkTitles, () => {
  let current: ReadonlyMap<string, string> = new Map();
  let currentHeld: ReadonlySet<string> | undefined;
  return {
    titleFor: (threadId) => current.get(threadId),
    isHeld: (threadId) => currentHeld?.has(threadId) ?? true,
    replace: (titles, held) => {
      current = titles;
      currentHeld = held;
    },
  };
});

/**
 * Keeps each thread linked to tracked work named after that work. Links and work titles
 * change outside T3 (the Tracker CLI, agents renaming records), so this reads the
 * hub on a timer and after a link made here, not only when T3 makes the link.
 */
export class TrackerThreadTitles extends Context.Service<
  TrackerThreadTitles,
  {
    /** Renames each linked thread whose title differs from its work's. Never fails. */
    readonly sync: Effect.Effect<void>;
  }
>()("t3/tracker/TrackerThreadTitles") {}

const SYNC_INTERVAL = "1 minute";

const make = Effect.gen(function* () {
  const hub = yield* TrackerV2Hub;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const linked = yield* LinkedWorkTitles;
  const random = yield* SecureRandom.SecureRandom;
  const permit = yield* Semaphore.make(1);

  const sync = Effect.gen(function* () {
    // An unreachable hub fails here, so titles and the last known links stay as they are.
    const { items } = yield* hub.workList({ status: "all" });
    const titles = new Map<string, string>();
    for (const [id, work] of trackerWorkByThread(items)) {
      if (work.title.trim()) titles.set(id, work.title.trim());
    }
    linked.replace(titles, threadsHeldByTracker(items));
    if (titles.size === 0) return;
    const current = yield* threads.getThreadTitles(
      [...titles.keys()].map((id) => ThreadId.make(id)),
    );
    for (const [id, title] of titles) {
      const threadId = ThreadId.make(id);
      const now = current[threadId];
      if (now === undefined || now === title) continue;
      // The same command a rename from the thread header sends.
      yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`server:tracker-title:${yield* random.uuidV4()}`),
          threadId,
          title,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("tracker.thread-title.rename-failed", { threadId, cause }),
          ),
        );
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logDebug("tracker.thread-title.sync-skipped", { cause }),
    ),
    permit.withPermits(1),
    Effect.withSpan("TrackerThreadTitles.sync"),
  );

  yield* forkParked(sync.pipe(Effect.repeat(Schedule.spaced(SYNC_INTERVAL))));
  return TrackerThreadTitles.of({ sync });
});

export const layer = Layer.effect(TrackerThreadTitles, make);
