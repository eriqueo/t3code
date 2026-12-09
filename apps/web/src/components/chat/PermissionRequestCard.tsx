import {
  type EnvironmentId,
  type OrchestrationV2PermissionRequestStatus,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { CheckIcon, RefreshCwIcon, ShieldAlertIcon, ShieldCheckIcon, ShieldOffIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import {
  fetchTrackerGrant,
  requestTrackerGrantDecision,
  type TrackerGrantDecisionKind,
  type TrackerPermissionGrant,
} from "../tracker/trackerEricProxy";
import { Button } from "../ui/button";

export type PermissionRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "permission_request" }
>;

const TTL_PRESETS = [
  { label: "15 min", seconds: 900 },
  { label: "1 hour", seconds: 3600 },
  { label: "4 hours", seconds: 14400 },
] as const;

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  const mins = Math.round(seconds / 60);
  return `${mins} min`;
}

function formatTimestamp(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function statusMeta(status: OrchestrationV2PermissionRequestStatus): {
  readonly label: string;
  readonly toneClass: string;
  readonly Icon: typeof ShieldAlertIcon;
} {
  switch (status) {
    case "pending":
      return {
        label: "Pending approval",
        toneClass: "border-border bg-muted text-foreground",
        Icon: ShieldAlertIcon,
      };
    case "approved":
      return {
        label: "Approved",
        toneClass: "border-emerald-600/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
        Icon: ShieldCheckIcon,
      };
    case "denied":
      return {
        label: "Denied",
        toneClass: "border-destructive/40 bg-destructive/10 text-destructive",
        Icon: XIcon,
      };
    case "revoked":
      return {
        label: "Revoked",
        toneClass: "border-destructive/40 bg-destructive/10 text-destructive",
        Icon: ShieldOffIcon,
      };
    case "expired":
      return {
        label: "Expired",
        toneClass: "border-border bg-muted text-muted-foreground",
        Icon: ShieldOffIcon,
      };
    case "exhausted":
      return {
        label: "Uses exhausted",
        toneClass: "border-border bg-muted text-muted-foreground",
        Icon: ShieldOffIcon,
      };
  }
}

/**
 * Inline card for an agent's scoped permission grant request.
 *
 * All Approve, Deny, and Revoke clicks go directly through the Caddy Eric proxy
 * (`/api/tracker-eric/v1/grants/*`) with zero fallback to `t3-serve`.
 * Authoritative state is reconciled from Tracker on mount and on Refresh.
 */
export function PermissionRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: PermissionRequestItem;
}) {
  const { environmentId, item } = props;
  const ttlSelectId = useId();
  const [liveGrant, setLiveGrant] = useState<TrackerPermissionGrant | null>(null);
  const [selectedTtl, setSelectedTtl] = useState<number>(() => item.ttlSeconds);
  const [busyAction, setBusyAction] = useState<TrackerGrantDecisionKind | "refresh" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const reconcile = useCallback(
    async (explicit: boolean) => {
      if (explicit) {
        setBusyAction("refresh");
        setError(null);
      }
      try {
        const latest = await fetchTrackerGrant(environmentId, item.grantId);
        setLiveGrant(latest);
        if (explicit) setError(null);
      } catch (err) {
        if (explicit) {
          setError(err instanceof Error ? err.message : "Could not refresh grant state.");
        }
      } finally {
        if (explicit) setBusyAction(null);
      }
    },
    [environmentId, item.grantId],
  );

  useEffect(() => {
    void reconcile(false);
  }, [reconcile]);

  const status: OrchestrationV2PermissionRequestStatus =
    liveGrant?.status ?? item.permissionStatus;
  const enforcer = liveGrant?.enforcer ?? item.enforcer;
  const action = liveGrant?.action ?? item.action;
  const resource = liveGrant?.resource ?? item.resource;
  const ttlSeconds = liveGrant?.ttlSeconds ?? item.ttlSeconds;
  const maxUses = liveGrant !== null ? liveGrant.maxUses : (item.maxUses ?? null);
  const uses = liveGrant?.uses ?? 0;
  const expiresAt = liveGrant !== null ? liveGrant.expiresAt : (item.expiresAt ?? null);
  const revokedAt = liveGrant !== null ? liveGrant.revokedAt : (item.revokedAt ?? null);
  const decidedAt = liveGrant !== null ? liveGrant.decidedAt : (item.decidedAt ?? null);

  const meta = statusMeta(status);
  const StatusIcon = meta.Icon;

  const submitDecision = async (decision: TrackerGrantDecisionKind) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusyAction(decision);
    setError(null);
    try {
      const expectedScopeHash = liveGrant?.scopeHash ?? item.scopeHash;
      const updated = await requestTrackerGrantDecision(
        environmentId,
        item.grantId,
        decision,
        decision === "approve"
          ? { expectedScopeHash, ttlSeconds: selectedTtl }
          : undefined,
      );
      setLiveGrant(updated);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Failed to ${decision} permission grant. Refresh to verify current state.`,
      );
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  };

  const ttlChoices = TTL_PRESETS.some((preset) => preset.seconds === item.ttlSeconds)
    ? TTL_PRESETS
    : [{ label: formatDuration(item.ttlSeconds), seconds: item.ttlSeconds }, ...TTL_PRESETS];

  const expiryText = formatTimestamp(expiresAt);
  const revokedText = formatTimestamp(revokedAt);
  const decidedText = formatTimestamp(decidedAt);

  return (
    <section
      data-v2-item-type={item.type}
      data-grant-id={item.grantId}
      data-grant-status={status}
      aria-label={`Permission request: ${enforcer} ${action}`}
      className="flex min-w-0 flex-col gap-3 border border-border bg-card p-4"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm font-semibold text-foreground">
            {enforcer} · {action}
          </p>
          <p className="break-all font-mono text-xs text-muted-foreground">{resource}</p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 border px-2 py-0.5 text-xs font-medium ${meta.toneClass}`}
          >
            <StatusIcon className="size-3.5" aria-hidden />
            {meta.label}
          </span>
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-label="Refresh permission grant status"
            disabled={busyAction !== null}
            onClick={() => void reconcile(true)}
            className="min-h-8 min-w-8"
          >
            <RefreshCwIcon
              className={`size-3.5 ${busyAction === "refresh" ? "animate-spin" : ""}`}
              aria-hidden
            />
          </Button>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-border/60 pt-2 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-muted-foreground">Duration</dt>
          <dd className="font-medium text-foreground">
            {formatDuration(ttlSeconds)}
            {expiryText ? ` (until ${expiryText})` : ""}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Uses</dt>
          <dd className="font-medium text-foreground">
            {maxUses !== null ? `${uses} / ${maxUses}` : `${uses} (unlimited)`}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Grant ID</dt>
          <dd className="truncate font-mono text-foreground" title={item.grantId}>
            {item.grantId}
          </dd>
        </div>
      </dl>

      {item.reason.trim().length > 0 ? (
        <details className="border-t border-border/60 pt-2 text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
            Agent reason (untrusted)
          </summary>
          <p className="mt-1.5 whitespace-pre-wrap text-foreground">{item.reason}</p>
        </details>
      ) : null}

      {error !== null ? (
        <p role="alert" className="border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {status === "pending" ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <label
            htmlFor={ttlSelectId}
            className="flex items-center gap-2 text-xs text-muted-foreground"
          >
            <span>Grant for</span>
            <select
              id={ttlSelectId}
              value={selectedTtl}
              disabled={busyAction !== null}
              onChange={(event) => setSelectedTtl(Number(event.target.value))}
              className="min-h-9 border border-border bg-background px-2 py-1 text-sm text-foreground sm:text-xs"
            >
              {ttlChoices.map((choice) => (
                <option key={choice.seconds} value={choice.seconds}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost-muted"
              disabled={busyAction !== null}
              onClick={() => void submitDecision("deny")}
              className="min-h-11 px-3 sm:min-h-8"
            >
              {busyAction === "deny" ? "Denying…" : "Deny"}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => void submitDecision("approve")}
              className="min-h-11 px-3 sm:min-h-8"
            >
              <CheckIcon className="mr-1 size-3.5" aria-hidden />
              {busyAction === "approve" ? "Approving…" : "Approve"}
            </Button>
          </div>
        </div>
      ) : status === "approved" || status === "exhausted" ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <p className="text-xs text-muted-foreground">
            {status === "exhausted"
              ? `Use cap reached (${uses}/${maxUses ?? uses})${expiryText ? ` · expires at ${expiryText}` : ""}.`
              : `Active grant${expiryText ? ` · expires at ${expiryText}` : ""}.`}
          </p>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={busyAction !== null}
            onClick={() => void submitDecision("revoke")}
            className="min-h-11 px-3 sm:min-h-8"
          >
            <ShieldOffIcon className="mr-1 size-3.5" aria-hidden />
            {busyAction === "revoke" ? "Revoking…" : "Revoke"}
          </Button>
        </div>
      ) : (
        <p className="border-t border-border/60 pt-2 text-xs text-muted-foreground">
          {status === "revoked"
            ? `Revoked${revokedText ? ` at ${revokedText}` : ""}. Future enforcer checks will be refused.`
            : status === "denied"
              ? `Denied${decidedText ? ` at ${decidedText}` : ""}.`
              : status === "exhausted"
                ? `Use cap reached (${uses}/${maxUses ?? uses}).`
                : `Expired${expiryText ? ` at ${expiryText}` : ""}.`}
        </p>
      )}
    </section>
  );
}
