import {
  AuthAccessWriteScope,
  type EnvironmentId,
  type OrchestrationV2PermissionRequestStatus,
  type TrackerPermissionGrantSummary,
  type TrackerV2GrantDecisionInput,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  XIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../ui/button";
import { GRANT_REFUSED } from "@t3tools/shared/permissionGrants";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { trackerV2Environment, runGrantOperation } from "~/state/trackerV2";

type Gt = ReturnType<typeof useGT>;

export interface PermissionGrantCardSubject {
  readonly id: string;
  readonly enforcer: string;
  readonly action: string;
  readonly resource: string;
  readonly scopeHash: string;
  readonly reason: string;
  readonly status: OrchestrationV2PermissionRequestStatus;
  readonly ttlSeconds: number;
  readonly maxUses: number | null;
  readonly uses?: number;
  readonly expiresAt?: string | null;
  readonly decidedAt?: string | null;
  readonly revokedAt?: string | null;
  readonly project?: string | null;
}

export function grantCardSubject(grant: TrackerPermissionGrantSummary): PermissionGrantCardSubject {
  const iso = (value: string | number | null | undefined) =>
    typeof value === "number" ? new Date(value * 1000).toISOString() : (value ?? null);
  return {
    ...grant,
    id: grant.grantId,
    expiresAt: iso(grant.expiresAt),
    decidedAt: iso(grant.approvedAt ?? grant.deniedAt),
    revokedAt: iso(grant.revokedAt),
  };
}

function formatDuration(seconds: number, gt: Gt): string {
  if (seconds < 60) return gt`${{ seconds }}s`;
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return hours === 1 ? gt`1 hour` : gt`${{ hours }} hours`;
  }
  const mins = Math.round(seconds / 60);
  return gt`${{ mins }} min`;
}

function formatTimestamp(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function statusMeta(
  status: OrchestrationV2PermissionRequestStatus,
  gt: Gt,
): {
  readonly label: string;
  readonly toneClass: string;
  readonly Icon: typeof ShieldAlertIcon;
} {
  switch (status) {
    case "pending":
      return {
        label: gt`Pending approval`,
        toneClass: "border-border bg-muted text-foreground",
        Icon: ShieldAlertIcon,
      };
    case "approved":
      return {
        label: gt`Approved`,
        toneClass: "border-emerald-600/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
        Icon: ShieldCheckIcon,
      };
    case "denied":
      return {
        label: gt`Denied`,
        toneClass: "border-destructive/40 bg-destructive/10 text-destructive",
        Icon: XIcon,
      };
    case "revoked":
      return {
        label: gt`Revoked`,
        toneClass: "border-destructive/40 bg-destructive/10 text-destructive",
        Icon: ShieldOffIcon,
      };
    case "expired":
      return {
        label: gt`Expired`,
        toneClass: "border-border bg-muted text-muted-foreground",
        Icon: ShieldOffIcon,
      };
    case "exhausted":
      return {
        label: gt`Uses exhausted`,
        toneClass: "border-border bg-muted text-muted-foreground",
        Icon: ShieldOffIcon,
      };
  }
}

const PLAN_VERIFYING_ENFORCERS = new Set(["operator-exec", "firestore-broker"]);

/** These enforcers refuse a plan/ grant unless its reason matches the registered steps verbatim. */
function isEnforcerVerifiedPlan(enforcer: string, resource: string): boolean {
  return (
    PLAN_VERIFYING_ENFORCERS.has(enforcer) &&
    resource.startsWith("plan/") &&
    resource.length > "plan/".length
  );
}

/** Shared card for a scoped permission grant in chat and the Tracker inbox. */
export function PermissionGrantCard(props: {
  readonly environmentId: EnvironmentId;
  readonly grant: PermissionGrantCardSubject;
  readonly itemTypeAttr?: string;
  readonly pollOnMount?: boolean;
  readonly onSettled?: () => void;
}) {
  const { environmentId, grant, itemTypeAttr, pollOnMount = true } = props;
  const gt = useGT();
  const ttlSelectId = useId();
  const grantVersionKey = `${grant.id}:${grant.status}:${grant.uses ?? 0}:${grant.expiresAt ?? ""}:${grant.ttlSeconds}`;
  const [refreshRequested, setRefreshRequested] = useState(false);
  const query = useEnvironmentQuery(
    pollOnMount || refreshRequested
      ? trackerV2Environment.grant({ environmentId, input: { grantId: grant.id } })
      : null,
    useMessages(),
  );
  const liveGrant = query.data ? grantCardSubject(query.data) : null;
  type Decision = (typeof TrackerV2GrantDecisionInput.Type)["decision"];
  const [busyAction, setBusyAction] = useState<Decision | null>(null);
  const allowed = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [ttlOverride, setTtlOverride] = useState<{
    readonly key: string;
    readonly seconds: number;
  } | null>(null);
  const selectedTtl = ttlOverride?.key === grantVersionKey ? ttlOverride.seconds : grant.ttlSeconds;
  const error = decisionError ?? query.error;
  const refreshGrant = () => {
    if (pollOnMount || refreshRequested) query.refresh();
    else setRefreshRequested(true);
  };

  const status: OrchestrationV2PermissionRequestStatus = liveGrant?.status ?? grant.status;
  const enforcer = liveGrant?.enforcer ?? grant.enforcer;
  const action = liveGrant?.action ?? grant.action;
  const resource = liveGrant?.resource ?? grant.resource;
  const ttlSeconds = liveGrant?.ttlSeconds ?? grant.ttlSeconds;
  const maxUses = liveGrant !== null ? liveGrant.maxUses : grant.maxUses;
  // A stored chat card has no use count; an exhausted one has used them all.
  const uses = liveGrant?.uses ?? grant.uses ?? (status === "exhausted" ? (maxUses ?? 0) : 0);
  const expiresAt = liveGrant !== null ? liveGrant.expiresAt : (grant.expiresAt ?? null);
  const revokedAt = liveGrant !== null ? liveGrant.revokedAt : (grant.revokedAt ?? null);
  const decidedAt = liveGrant !== null ? liveGrant.decidedAt : (grant.decidedAt ?? null);

  const reason = liveGrant?.reason ?? grant.reason;
  const meta = statusMeta(status, gt);
  const StatusIcon = meta.Icon;

  const submitDecision = async (decision: Decision) => {
    if (!allowed || busyAction !== null) return;
    setBusyAction(decision);
    const grantId = grant.id;
    setDecisionError(null);
    try {
      await runGrantOperation(
        decision === "approve"
          ? {
              grantId,
              decision,
              expectedScopeHash: liveGrant?.scopeHash ?? grant.scopeHash,
              ttlSeconds: selectedTtl,
            }
          : { grantId, decision },
      );
    } catch (cause) {
      // The desktop bridge keeps only an error's text, so both paths are told apart by it.
      setDecisionError(
        String(cause).includes(GRANT_REFUSED)
          ? gt`Tracker refused this. The request may no longer be open.`
          : gt`The tracker hub did not answer.`,
      );
    }
    // Even a lost response may have committed. Re-read, never repeat the decision.
    refreshGrant();
    props.onSettled?.();
    setBusyAction(null);
  };

  const ttlPresets = [
    { label: gt`15 min`, seconds: 900 },
    { label: gt`1 hour`, seconds: 3600 },
    { label: gt`4 hours`, seconds: 14400 },
  ];
  const ttlChoices = ttlPresets.some((preset) => preset.seconds === grant.ttlSeconds)
    ? ttlPresets
    : [{ label: formatDuration(grant.ttlSeconds, gt), seconds: grant.ttlSeconds }, ...ttlPresets];

  const expiryText = formatTimestamp(expiresAt);
  const revokedText = formatTimestamp(revokedAt);
  const decidedText = formatTimestamp(decidedAt);
  const contextLabel = grant.project ?? null;

  if (status === "denied" || status === "revoked" || status === "expired") {
    const at = status === "denied" ? decidedText : status === "revoked" ? revokedText : expiryText;
    return (
      <p
        data-v2-item-type={itemTypeAttr}
        data-grant-id={grant.id}
        data-grant-status={status}
        className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
      >
        <StatusIcon className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0 font-medium">{meta.label}</span>
        <span className="min-w-0 truncate">
          {enforcer} · {action}
        </span>
        {at ? <span className="shrink-0">{at}</span> : null}
      </p>
    );
  }

  return (
    <section
      data-v2-item-type={itemTypeAttr}
      data-grant-id={grant.id}
      data-grant-status={status}
      aria-label={gt`Permission request: ${{ enforcer }} ${{ action }}`}
      className="flex min-w-0 flex-col gap-3 border border-border bg-card p-3.5 sm:p-4"
    >
      {contextLabel !== null ? (
        <span className="min-w-0 text-xs font-medium wrap-anywhere text-foreground">
          {contextLabel}
        </span>
      ) : null}

      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm font-semibold wrap-anywhere text-foreground">
            {enforcer} · {action}
          </p>
          <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{resource}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1.5 border px-2 py-0.5 text-xs font-medium ${meta.toneClass}`}
          >
            <StatusIcon className="size-3.5 shrink-0" aria-hidden />
            {meta.label}
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Refresh permission grant status`}
            disabled={busyAction !== null || query.isPending}
            onClick={() => {
              setDecisionError(null);
              refreshGrant();
            }}
          >
            <RefreshCwIcon
              className={`size-3.5 ${query.isPending ? "animate-spin" : ""}`}
              aria-hidden
            />
          </Button>
        </div>
      </div>

      <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1.5 border-t border-border/60 pt-2 text-xs sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="text-muted-foreground">
            <T>Duration</T>
          </dt>
          <dd className="font-medium wrap-anywhere text-foreground">
            {expiryText
              ? gt`${{ duration: formatDuration(ttlSeconds, gt) }} (until ${{ time: expiryText }})`
              : formatDuration(ttlSeconds, gt)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground">
            <T>Uses</T>
          </dt>
          <dd className="font-medium wrap-anywhere text-foreground">
            {maxUses !== null ? `${uses} / ${maxUses}` : gt`${{ uses }} (unlimited)`}
          </dd>
        </div>
        <div className="col-span-2 min-w-0 sm:col-span-1">
          <dt className="text-muted-foreground">
            <T>Grant ID</T>
          </dt>
          <dd className="truncate font-mono text-foreground">{grant.id}</dd>
        </div>
      </dl>

      {reason.trim().length > 0 && isEnforcerVerifiedPlan(enforcer, resource) ? (
        <div data-grant-verified-plan className="min-w-0 border-t border-border/60 pt-2 text-xs">
          <p className="flex items-center gap-1.5 font-medium text-muted-foreground">
            <ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden />
            <T>
              Plan steps (verified by <Var>{enforcer}</Var>)
            </T>
          </p>
          <p className="mt-1.5 whitespace-pre-wrap wrap-anywhere text-foreground">{reason}</p>
        </div>
      ) : reason.trim().length > 0 ? (
        <details className="min-w-0 border-t border-border/60 pt-2 text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
            <T>Agent reason (untrusted)</T>
          </summary>
          <p className="mt-1.5 whitespace-pre-wrap wrap-anywhere text-foreground">{reason}</p>
        </details>
      ) : null}

      {error !== null ? (
        <p
          role="alert"
          className="border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs wrap-anywhere text-destructive"
        >
          {error}
        </p>
      ) : null}

      {status === "pending" ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <label
            htmlFor={ttlSelectId}
            className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
          >
            <T>Grant for</T>
            <select
              id={ttlSelectId}
              value={selectedTtl}
              disabled={!allowed || busyAction !== null || query.isPending}
              onChange={(event) =>
                setTtlOverride({ key: grantVersionKey, seconds: Number(event.target.value) })
              }
              className="min-h-9 max-w-full border border-border bg-background px-2 py-1 text-sm text-foreground sm:text-xs"
            >
              {ttlChoices.map((choice) => (
                <option key={choice.seconds} value={choice.seconds}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost-muted"
              disabled={!allowed || busyAction !== null || query.isPending}
              onClick={() => void submitDecision("deny")}
            >
              {busyAction === "deny" ? gt`Denying…` : gt`Deny`}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!allowed || busyAction !== null || query.isPending}
              onClick={() => void submitDecision("approve")}
            >
              <CheckIcon className="mr-1 size-3.5" aria-hidden />
              {busyAction === "approve" ? gt`Approving…` : gt`Approve`}
            </Button>
          </div>
        </div>
      ) : status === "approved" || status === "exhausted" ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <p className="min-w-0 text-xs wrap-anywhere text-muted-foreground">
            {status === "exhausted" ? (
              expiryText ? (
                <T>
                  Use cap reached (<Var>{uses}</Var>/<Var>{maxUses ?? uses}</Var>) · expires at{" "}
                  <Var>{expiryText}</Var>.
                </T>
              ) : (
                <T>
                  Use cap reached (<Var>{uses}</Var>/<Var>{maxUses ?? uses}</Var>).
                </T>
              )
            ) : expiryText ? (
              <T>
                Active grant · expires at <Var>{expiryText}</Var>.
              </T>
            ) : (
              <T>Active grant.</T>
            )}
          </p>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={!allowed || busyAction !== null || query.isPending}
            onClick={() => void submitDecision("revoke")}
          >
            <ShieldOffIcon className="mr-1 size-3.5" aria-hidden />
            {busyAction === "revoke" ? gt`Revoking…` : gt`Revoke`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
