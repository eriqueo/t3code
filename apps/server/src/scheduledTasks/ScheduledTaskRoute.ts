import type { ScheduledTask, ScheduledTaskError, ProviderInstanceId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export type RouteRequest = Pick<ScheduledTask, "projectId" | "runtimeMode"> & {
  readonly limited?: (instance: ProviderInstanceId) => boolean;
};

export class ScheduledTaskRoute extends Context.Reference<
  (
    task: RouteRequest,
  ) => Effect.Effect<ScheduledTask["modelSelection"] | undefined, ScheduledTaskError>
>("t3/scheduledTasks/ScheduledTaskRoute", {
  defaultValue: () => () => Effect.undefined,
}) {}
