import { type EnvironmentId, type OrchestrationV2TurnItem } from "@t3tools/contracts";

import { PermissionGrantCard } from "../tracker-v2/PermissionGrantCard";

export type PermissionRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "permission_request" }
>;

/** Inline chat card for an agent's scoped permission grant request. */
export function PermissionRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: PermissionRequestItem;
}) {
  const { environmentId, item } = props;
  return (
    <PermissionGrantCard
      environmentId={environmentId}
      itemTypeAttr={item.type}
      grant={{
        id: item.grantId,
        enforcer: item.enforcer,
        action: item.action,
        resource: item.resource,
        scopeHash: item.scopeHash,
        reason: item.reason,
        status: item.permissionStatus,
        ttlSeconds: item.ttlSeconds,
        maxUses: item.maxUses ?? null,
        expiresAt: item.expiresAt ?? null,
        decidedAt: item.decidedAt ?? null,
        revokedAt: item.revokedAt ?? null,
      }}
    />
  );
}
