import type { ScheduledTask, ScheduledTaskError, ProviderInstanceId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class ScheduledTaskDeferredError extends Schema.TaggedError<ScheduledTaskDeferredError>()(
  "ScheduledTaskDeferredError",
  {
    message: Schema.String,
    reason: Schema.String,
  },
) {}

export const isScheduledTaskDeferredError = Schema.is(ScheduledTaskDeferredError);

export type RouteRequest = Pick<ScheduledTask, "projectId" | "runtimeMode"> & {
  readonly limited?: (instance: ProviderInstanceId) => boolean;
  readonly preferred?: ScheduledTask["modelSelection"];
};

export class ScheduledTaskRoute extends Context.Reference<
  (
    task: RouteRequest,
  ) => Effect.Effect<
    ScheduledTask["modelSelection"] | undefined,
    ScheduledTaskError | ScheduledTaskDeferredError
  >
>("t3/scheduledTasks/ScheduledTaskRoute", {
  defaultValue: () => () => Effect.undefined,
}) {}
