import {
  type EnvironmentId,
  type OrchestrationV2PermissionRequestStatus,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "../ui/button";
import { TrackerLink } from "./TrackerLink";
import {
  fetchTrackerGrant,
  requestTrackerGrantDecision,
  type TrackerGrantDecisionKind,
  type TrackerPermissionGrant,
} from "./trackerEricProxy";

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
  readonly projectTitle?: string | null;
  readonly threadLink?: string | null;
}

function formatDuration(seconds: number, gt: Gt): string {
  if (seconds < 60) return gt("{seconds}s", { seconds });
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return hours === 1 ? gt("1 hour") : gt("{hours} hours", { hours });
  }
  const mins = Math.round(seconds / 60);
  return gt("{mins} min", { mins });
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
        label: gt("Pending approval"),
        toneClass: "border-border bg-muted text-foreground",
        Icon: ShieldAlertIcon,
      };
    case "approved":
      return {
        label: gt("Approved"),
        toneClass: "border-emerald-600/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
        Icon: ShieldCheckIcon,
      };
    case "denied":
      return {
        label: gt("Denied"),
        toneClass: "border-destructive/40 bg-destructive/10 text-destructive",
        Icon: XIcon,
      };
    case "revoked":
      return {
        label: gt("Revoked"),
        toneClass: "border-destructive/40 bg-destructive/10 text-destructive",
        Icon: ShieldOffIcon,
      };
    case "expired":
      return {
        label: gt("Expired"),
        toneClass: "border-border bg-muted text-muted-foreground",
        Icon: ShieldOffIcon,
      };
    case "exhausted":
      return {
        label: gt("Uses exhausted"),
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

/** Shared card for a scoped permission grant in chat and the domain Pulse sidebar. */
export function PermissionGrantCard(props: {
  readonly environmentId: EnvironmentId;
  readonly grant: PermissionGrantCardSubject;
  readonly itemTypeAttr?: string;
  readonly pollOnMount?: boolean;
  readonly onDecided?: (updated: TrackerPermissionGrant) => void;
}) {
  const { environmentId, grant, itemTypeAttr, pollOnMount = true, onDecided } = props;
  const gt = useGT();
  const ttlSelectId = useId();
  const grantVersionKey = `${grant.id}:${grant.status}:${grant.uses ?? 0}:${grant.expiresAt ?? ""}:${grant.ttlSeconds}`;
  const [liveState, setLiveState] = useState<{
    readonly key: string;
    readonly grant: TrackerPermissionGrant;
  } | null>(null);
  const [ttlOverride, setTtlOverride] = useState<{
    readonly key: string;
    readonly seconds: number;
  } | null>(null);
  const [busyAction, setBusyAction] = useState<TrackerGrantDecisionKind | "refresh" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const liveGrant = liveState?.key === grantVersionKey ? liveState.grant : null;
  const selectedTtl = ttlOverride?.key === grantVersionKey ? ttlOverride.seconds : grant.ttlSeconds;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles persisted chat turn-item grant status/usage with live Tracker state on mount.
  useEffect(() => {
    if (!pollOnMount) return;
    let cancelled = false;
    void fetchTrackerGrant(environmentId, grant.id).then(
      (latest) => {
        if (!cancelled) {
          setLiveState({ key: grantVersionKey, grant: latest });
        }
      },
      () => {
        // Silent best-effort sync on mount; explicit Refresh surfaces errors.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [environmentId, grant.id, grantVersionKey, pollOnMount]);

  const refreshGrant = async () => {
    setBusyAction("refresh");
    setError(null);
    try {
      const latest = await fetchTrackerGrant(environmentId, grant.id);
      setLiveState({ key: grantVersionKey, grant: latest });
    } catch (err) {
      setError(err instanceof Error ? err.message : gt("Could not refresh grant state."));
    }
    // After the catch rather than in `finally`, which React Compiler cannot compile; the catch never rethrows.
    setBusyAction(null);
  };

  const status: OrchestrationV2PermissionRequestStatus = liveGrant?.status ?? grant.status;
  const enforcer = liveGrant?.enforcer ?? grant.enforcer;
  const action = liveGrant?.action ?? grant.action;
  const resource = liveGrant?.resource ?? grant.resource;
  const ttlSeconds = liveGrant?.ttlSeconds ?? grant.ttlSeconds;
  const maxUses = liveGrant !== null ? liveGrant.maxUses : grant.maxUses;
  const uses = liveGrant?.uses ?? grant.uses ?? 0;
  const expiresAt = liveGrant !== null ? liveGrant.expiresAt : (grant.expiresAt ?? null);
  const revokedAt = liveGrant !== null ? liveGrant.revokedAt : (grant.revokedAt ?? null);
  const decidedAt = liveGrant !== null ? liveGrant.decidedAt : (grant.decidedAt ?? null);

  const meta = statusMeta(status, gt);
  const StatusIcon = meta.Icon;

  const submitDecision = async (decision: TrackerGrantDecisionKind) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusyAction(decision);
    setError(null);
    try {
      const expectedScopeHash = liveGrant?.scopeHash ?? grant.scopeHash;
      const updated = await requestTrackerGrantDecision(
        environmentId,
        grant.id,
        decision,
        decision === "approve" ? { expectedScopeHash, ttlSeconds: selectedTtl } : undefined,
      );
      setLiveState({ key: grantVersionKey, grant: updated });
      onDecided?.(updated);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : gt("Failed to {decision} permission grant. Refresh to verify current state.", {
              decision,
            }),
      );
    }
    inFlightRef.current = false;
    setBusyAction(null);
  };

  const ttlPresets = [
    { label: gt("15 min"), seconds: 900 },
    { label: gt("1 hour"), seconds: 3600 },
    { label: gt("4 hours"), seconds: 14400 },
  ];
  const ttlChoices = ttlPresets.some((preset) => preset.seconds === grant.ttlSeconds)
    ? ttlPresets
    : [{ label: formatDuration(grant.ttlSeconds, gt), seconds: grant.ttlSeconds }, ...ttlPresets];

  const expiryText = formatTimestamp(expiresAt);
  const revokedText = formatTimestamp(revokedAt);
  const decidedText = formatTimestamp(decidedAt);
  const contextLabel = grant.projectTitle ?? grant.project ?? null;

  return (
    <section
      data-v2-item-type={itemTypeAttr}
      data-grant-id={grant.id}
      data-grant-status={status}
      aria-label={gt("Permission request: {enforcer} {action}", { enforcer, action })}
      className="flex min-w-0 flex-col gap-3 border border-border bg-card p-3.5 sm:p-4"
    >
      {contextLabel !== null || grant.threadLink ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs">
          {contextLabel !== null ? (
            <span className="min-w-0 font-medium wrap-anywhere text-foreground">
              {contextLabel}
            </span>
          ) : null}
          {grant.threadLink ? (
            <TrackerLink
              href={grant.threadLink}
              className="inline-flex min-h-11 max-w-full min-w-0 items-center gap-1 text-xs wrap-anywhere text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring sm:min-h-6"
            >
              <T>Open thread</T>
              <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden />
            </TrackerLink>
          ) : null}
        </div>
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
            aria-label={gt("Refresh permission grant status")}
            disabled={busyAction !== null}
            onClick={() => void refreshGrant()}
          >
            <RefreshCwIcon
              className={`size-3.5 ${busyAction === "refresh" ? "animate-spin" : ""}`}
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
              ? gt("{duration} (until {time})", {
                  duration: formatDuration(ttlSeconds, gt),
                  time: expiryText,
                })
              : formatDuration(ttlSeconds, gt)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground">
            <T>Uses</T>
          </dt>
          <dd className="font-medium wrap-anywhere text-foreground">
            {maxUses !== null ? `${uses} / ${maxUses}` : gt("{uses} (unlimited)", { uses })}
          </dd>
        </div>
        <div className="col-span-2 min-w-0 sm:col-span-1">
          <dt className="text-muted-foreground">
            <T>Grant ID</T>
          </dt>
          <dd className="truncate font-mono text-foreground">{grant.id}</dd>
        </div>
      </dl>

      {grant.reason.trim().length > 0 && isEnforcerVerifiedPlan(enforcer, resource) ? (
        <div data-grant-verified-plan className="min-w-0 border-t border-border/60 pt-2 text-xs">
          <p className="flex items-center gap-1.5 font-medium text-muted-foreground">
            <ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden />
            <T>
              Plan steps (verified by <Var>{enforcer}</Var>)
            </T>
          </p>
          <p className="mt-1.5 whitespace-pre-wrap wrap-anywhere text-foreground">{grant.reason}</p>
        </div>
      ) : grant.reason.trim().length > 0 ? (
        <details className="min-w-0 border-t border-border/60 pt-2 text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
            <T>Agent reason (untrusted)</T>
          </summary>
          <p className="mt-1.5 whitespace-pre-wrap wrap-anywhere text-foreground">{grant.reason}</p>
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
              disabled={busyAction !== null}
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
              disabled={busyAction !== null}
              onClick={() => void submitDecision("deny")}
            >
              {busyAction === "deny" ? gt("Denying…") : gt("Deny")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => void submitDecision("approve")}
            >
              <CheckIcon className="mr-1 size-3.5" aria-hidden />
              {busyAction === "approve" ? gt("Approving…") : gt("Approve")}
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
            disabled={busyAction !== null}
            onClick={() => void submitDecision("revoke")}
          >
            <ShieldOffIcon className="mr-1 size-3.5" aria-hidden />
            {busyAction === "revoke" ? gt("Revoking…") : gt("Revoke")}
          </Button>
        </div>
      ) : (
        <p className="border-t border-border/60 pt-2 text-xs wrap-anywhere text-muted-foreground">
          {status === "revoked" ? (
            revokedText ? (
              <T>
                Revoked at <Var>{revokedText}</Var>. Future enforcer checks will be refused.
              </T>
            ) : (
              <T>Revoked. Future enforcer checks will be refused.</T>
            )
          ) : status === "denied" ? (
            decidedText ? (
              <T>
                Denied at <Var>{decidedText}</Var>.
              </T>
            ) : (
              <T>Denied.</T>
            )
          ) : expiryText ? (
            <T>
              Expired at <Var>{expiryText}</Var>.
            </T>
          ) : (
            <T>Expired.</T>
          )}
        </p>
      )}
    </section>
  );
}
