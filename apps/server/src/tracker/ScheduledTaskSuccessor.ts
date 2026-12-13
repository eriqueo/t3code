import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { ScheduledTaskThreadSuccessor } from "../scheduledTasks/ScheduledTaskService.ts";
import * as TrackerHub from "./TrackerHub.ts";

export const layer = Layer.effect(
  ScheduledTaskThreadSuccessor,
  Effect.gen(function* () {
    const hub = yield* TrackerHub.TrackerHub;
    // Foregrounds use ordinary thread IDs, and Tracker can replace one before T3 archives it.
    return (threadId) =>
      hub.backgroundSuccessor({ threadId }).pipe(
        Effect.map((successor) => (successor === null ? null : ThreadId.make(successor))),
        Effect.catch((error) =>
          Effect.logWarning("Could not ask the tracker hub for a replaced thread.", {
            threadId,
            error,
          }).pipe(Effect.as(null)),
        ),
      );
  }),
).pipe(Layer.provide(TrackerHub.layer.pipe(Layer.provide(FetchHttpClient.layer))));
