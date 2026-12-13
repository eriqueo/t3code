import { ScheduledTaskError, ThreadId } from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { ScheduledTaskThreadSuccessor } from "../scheduledTasks/ScheduledTaskService.ts";
import * as TrackerHub from "./TrackerHub.ts";

export const layer = Layer.effect(
  ScheduledTaskThreadSuccessor,
  Effect.gen(function* () {
    const hub = yield* TrackerHub.TrackerHub;
    const explicitHub = yield* Config.option(TrackerHub.explicitHubUrlConfig);
    const releaseDriver = yield* Config.option(Config.String("T3CODE_RELEASE_DRIVER"));
    // The HWC bundle launcher supplies the Tracker-aware release driver on managed hosts.
    if (Option.isNone(explicitHub) && Option.isNone(releaseDriver)) {
      return () => Effect.succeed(null);
    }
    // Foregrounds use ordinary thread IDs, and Tracker can replace one before T3 archives it.
    return (threadId: ThreadId) =>
      hub.scheduledTaskSuccessor({ threadId }).pipe(
        Effect.map((successor) => (successor === null ? null : ThreadId.make(successor))),
        Effect.tapError((error) =>
          Effect.logWarning("Could not ask the tracker hub for a replaced thread.", {
            threadId,
            error,
          }),
        ),
        Effect.mapError(
          () =>
            new ScheduledTaskError({
              message: "Tracker could not verify the thread's destination.",
            }),
        ),
      );
  }),
).pipe(Layer.provide(TrackerHub.layer.pipe(Layer.provide(FetchHttpClient.layer))));
