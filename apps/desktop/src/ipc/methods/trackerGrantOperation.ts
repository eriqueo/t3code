import { TrackerV2GrantOperation, TrackerV2GrantsResult } from "@t3tools/contracts";
import { grantOperationError, requestPermissionGrants } from "@t3tools/shared/permissionGrants";
import * as Effect from "effect/Effect";

import { TRACKER_GRANT_OPERATION_CHANNEL } from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const trackerGrantOperation = DesktopIpc.makeIpcMethod({
  channel: TRACKER_GRANT_OPERATION_CHANNEL,
  payload: TrackerV2GrantOperation,
  result: TrackerV2GrantsResult,
  handler: Effect.fn("desktop.ipc.trackerGrantOperation")((input) =>
    Effect.tryPromise({
      try: () => requestPermissionGrants(input, true),
      catch: grantOperationError,
    }),
  ),
});
