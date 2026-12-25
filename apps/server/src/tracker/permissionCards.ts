import {
  CommandId,
  ThreadId,
  type OrchestrationV2TurnItem,
  type TrackerPermissionGrantSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

type Card = Extract<OrchestrationV2TurnItem, { readonly type: "permission_request" }>;

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

export function toIsoTimestamp(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return DateTime.formatIso(DateTime.makeUnsafe(value * 1000));
  }
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

/** A grant only moves forward, so a slow read that lost the race cannot take its card back. */
const ORDER = ["pending", "approved", "exhausted", "expired", "denied", "revoked"] as const;

/**
 * Copy a grant's status from Tracker onto its chat card. A card is recorded as pending and
 * marks its thread as waiting on the user, so it must stop once the grant is decided,
 * withdrawn or expired. Tracker stays the authority: a failure here is logged, not raised.
 */
export const settlePermissionCard = Effect.fn("settlePermissionCard")(
  function* (
    threads: Pick<
      ThreadManagementService.ThreadManagementService["Service"],
      "getThreadRecords" | "dispatch"
    >,
    grant: TrackerPermissionGrantSummary,
  ) {
    const threadId = decodeThreadId(grant.threadId);
    if (grant.status === "pending" || Option.isNone(threadId)) return;
    const { turnItems } = yield* threads.getThreadRecords(threadId.value, ["turnItems"], {
      turnItemTypes: ["permission_request"],
      messageRoles: [],
    });
    const card = turnItems.find(
      (item): item is Card => item.type === "permission_request" && item.grantId === grant.grantId,
    );
    if (
      card === undefined ||
      card.runId === null ||
      card.nodeId === null ||
      ORDER.indexOf(card.permissionStatus) >= ORDER.indexOf(grant.status)
    ) {
      return;
    }
    yield* threads.dispatch({
      type: "permission_request.record",
      commandId: CommandId.make(`permission-request:${card.id}:${grant.status}`),
      threadId: threadId.value,
      runId: card.runId,
      nodeId: card.nodeId,
      turnItemId: card.id,
      grantId: grant.grantId,
      enforcer: grant.enforcer,
      action: grant.action,
      resource: grant.resource,
      scopeHash: grant.scopeHash,
      ttlSeconds: grant.ttlSeconds,
      maxUses: grant.maxUses,
      reason: grant.reason,
      permissionStatus: grant.status,
      expiresAt: toIsoTimestamp(grant.expiresAt),
      decidedAt: toIsoTimestamp(grant.approvedAt ?? grant.deniedAt),
      revokedAt: toIsoTimestamp(grant.revokedAt),
    });
  },
  (effect, _threads, grant) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning(`Could not settle the chat card of grant ${grant.grantId}.`, error),
      ),
    ),
);
