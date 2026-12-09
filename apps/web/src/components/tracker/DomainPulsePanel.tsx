import { Tabs } from "@base-ui/react/tabs";
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  ThreadId,
  type EnvironmentId,
  type TrackerAckDomainWaitInput,
  type TrackerDomainPulse,
  type TrackerDomainPulseActiveProject,
  type TrackerDomainPulseCounts,
  type TrackerDomainPulseDecision,
  type TrackerDomainPulseTicket,
  type TrackerDomainPulseWait,
  type TrackerPendingRelease,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CopyIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { errorText, useTrackerDomainPulse } from "~/state/tracker";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatMonthDayTime } from "../../timestampFormat";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { TrackerHubNotice } from "./TrackerPanel";
import { UnifiedDecisionCard, type UnifiedImmediateSubmission } from "./UnifiedDecisionCard";
import { UnifiedProjectTitle } from "./UnifiedProjectTitle";
import { requestTrackerReleaseDecision, withTrackerEricProxy } from "./trackerEricProxy";
import { TRACKER_PUBLIC_URL } from "./tracker.logic";

type ActiveProjectState = TrackerDomainPulseActiveProject["state"];
type ProjectActionKind = "steer" | "close" | "park";
type WaitConverseKind = "done" | "reply";
type ReleaseDecisionKind = "approve" | "reject";

interface ReleaseDecisionOutcome {
  readonly kind: ReleaseDecisionKind;
  readonly label: string;
}

function PendingReleaseApprovalList(props: {
  readonly environmentId: EnvironmentId;
  readonly releases: ReadonlyArray<TrackerPendingRelease>;
  readonly decided: Readonly<Record<string, ReleaseDecisionOutcome>>;
  readonly onDecided: (releaseId: string, outcome: ReleaseDecisionOutcome) => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState<{
    readonly id: string;
    readonly kind: ReleaseDecisionKind;
  } | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});

  if (props.releases.length === 0) return null;

  const saveRelease = async (release: TrackerPendingRelease, kind: ReleaseDecisionKind) => {
    setErrors((current) => {
      if (!(release.id in current)) return current;
      const next = { ...current };
      delete next[release.id];
      return next;
    });
    try {
      const response = await requestTrackerReleaseDecision(props.environmentId, release.id, kind);
      if (response?.ok) {
        const label = kind === "approve" ? gt("Release approved") : gt("Release rejected");
        props.onDecided(release.id, { kind, label });
        toastManager.add({ type: "success", title: label });
        return;
      }
      const status = response?.status ?? 404;
      let reason = "";
      try {
        const payload = response
          ? (JSON.parse(await response.text()) as { readonly reason?: unknown })
          : {};
        if (typeof payload.reason === "string" && payload.reason.trim() !== "") {
          reason = payload.reason.trim();
        }
      } catch {
        // Non-JSON error body (e.g. Caddy 403/404 or direct t3-serve 404).
      }
      const message =
        status === 404 || status === 405
          ? gt(
              "Direct release approval requires T3 Code over HTTPS via Caddy. Approve in the Projects hub instead.",
            )
          : reason !== ""
            ? gt("Release {action} refused ({status}): {reason}", {
                action: kind,
                status,
                reason,
              })
            : gt(
                "Release {action} refused ({status}). Use T3 Code over HTTPS via Caddy or open the Projects hub.",
                { action: kind, status },
              );
      setErrors((current) => ({ ...current, [release.id]: message }));
      toastManager.add({
        type: "error",
        title:
          kind === "approve" ? gt("Could not approve release") : gt("Could not reject release"),
        description: message,
      });
    } catch (error) {
      const message = gt(
        "Could not reach the release approval endpoint ({detail}). Approve in the Projects hub instead.",
        { detail: errorText(error) },
      );
      setErrors((current) => ({ ...current, [release.id]: message }));
      toastManager.add({
        type: "error",
        title:
          kind === "approve" ? gt("Could not approve release") : gt("Could not reject release"),
        description: message,
      });
    }
  };

  const decide = (release: TrackerPendingRelease, kind: ReleaseDecisionKind) => {
    setBusy({ id: release.id, kind });
    return saveRelease(release, kind).finally(() => setBusy(null));
  };

  return (
    <section
      aria-label={gt("Pending release approvals")}
      data-pending-releases="true"
      className="flex min-w-0 flex-col gap-2"
    >
      <ol className="flex min-w-0 flex-col gap-2">
        {props.releases.map((release) => {
          const shortSha = release.commitSha.slice(0, 8);
          const isBusy = busy !== null;
          const isThisBusy = busy?.id === release.id;
          const outcome = props.decided[release.id] ?? null;
          const error = errors[release.id] ?? null;
          return (
            <li
              key={release.id}
              data-pending-release-id={release.id}
              className="flex min-w-0 flex-col gap-2 border border-border bg-card p-3"
            >
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <Badge variant="warning" size="sm">
                    {release.repo}
                  </Badge>
                  <span className="font-mono text-xs text-foreground">{shortSha}</span>
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    {gt("{count, plural, one {# risky path} other {# risky paths}}", {
                      count: release.riskyPaths.length,
                    })}
                  </span>
                </div>
                <a
                  href={TRACKER_PUBLIC_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 text-xs text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <T>Projects hub</T>
                  <ArrowUpRightIcon className="size-3" aria-hidden />
                </a>
              </div>

              {release.summary ? (
                <p className="text-sm leading-relaxed wrap-anywhere text-foreground">
                  {release.summary}
                </p>
              ) : null}

              {release.riskyPaths.length > 0 ? (
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer select-none text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                    <T>Risky paths</T>
                  </summary>
                  <ul className="mt-1.5 flex flex-col gap-0.5 pl-4 font-mono text-xs">
                    {release.riskyPaths.map((path) => (
                      <li key={path} className="list-disc wrap-anywhere">
                        {path}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}

              {outcome !== null ? (
                <p className="flex items-center gap-1.5 text-xs text-success-foreground">
                  <CheckIcon className="size-3.5 shrink-0" aria-hidden />
                  <span>{outcome.label}</span>
                </p>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    disabled={isBusy}
                    onClick={() => void decide(release, "approve")}
                  >
                    {isThisBusy && busy.kind === "approve" ? (
                      <T>Approving…</T>
                    ) : (
                      <T>Approve release</T>
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isBusy}
                    onClick={() => void decide(release, "reject")}
                  >
                    {isThisBusy && busy.kind === "reject" ? <T>Rejecting…</T> : <T>Reject</T>}
                  </Button>
                </div>
              )}

              {error !== null ? (
                <p
                  role="alert"
                  className="text-xs leading-relaxed wrap-anywhere text-destructive-foreground"
                >
                  {error}{" "}
                  <a
                    href={TRACKER_PUBLIC_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-4"
                  >
                    <T>Open Projects hub</T>
                  </a>
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

const MOVED_CAP = 8;
const PULSE_TAB_CLASS =
  "flex min-h-11 min-w-0 flex-wrap items-center justify-center gap-x-1 border-b-2 border-transparent px-1 py-1.5 text-center text-sm font-medium wrap-anywhere text-foreground data-active:border-primary data-active:font-semibold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:min-h-8";

function isActionablePulseWait(
  wait: TrackerDomainPulseWait,
): wait is TrackerDomainPulseWait & { readonly key: string; readonly project: string } {
  return (
    wait.key !== undefined &&
    wait.key.trim() !== "" &&
    wait.project !== undefined &&
    wait.project.trim() !== ""
  );
}

function resolveCounts(pulse: TrackerDomainPulse): TrackerDomainPulseCounts {
  if (pulse.counts !== undefined) return pulse.counts;
  const projects = pulse.digest.activeProjects;
  const count = (state: ActiveProjectState) =>
    projects.filter((project) => project.state === state).length;
  return {
    active: projects.length,
    running: count("running"),
    waitingOnEric: count("waiting-on-eric"),
    blocked: count("blocked"),
    prWatch: count("pr-watch"),
    hold: count("hold"),
    idle: count("idle"),
  };
}

function projectStateBadgeVariant(
  state: ActiveProjectState,
): "info" | "warning" | "error" | "outline" | "secondary" {
  switch (state) {
    case "running":
      return "info";
    case "waiting-on-eric":
      return "warning";
    case "blocked":
      return "error";
    case "pr-watch":
      return "secondary";
    case "hold":
    case "idle":
      return "outline";
  }
}

function projectStateLabel(state: ActiveProjectState, gt: ReturnType<typeof useGT>): string {
  switch (state) {
    case "running":
      return gt("Running");
    case "waiting-on-eric":
      return gt("Waiting on you");
    case "blocked":
      return gt("Blocked");
    case "pr-watch":
      return gt("PR watch");
    case "hold":
      return gt("Hold");
    case "idle":
      return gt("Idle");
  }
}

function CollapsibleTier(props: {
  readonly tierId: string;
  readonly title: string;
  readonly count: number;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="flex min-w-0 flex-col gap-2" data-pulse-tier={props.tierId}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full items-center justify-between gap-2 min-h-11 border-border border-b pb-1 text-left focus-visible:outline-2 focus-visible:outline-ring sm:min-h-8"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 text-foreground", !open && "-rotate-90")}
          />
          <span className="font-serif text-base text-foreground">{props.title}</span>
        </span>
        <span className="font-mono text-sm tabular-nums text-foreground">{props.count}</span>
      </button>
      {open ? props.children : null}
    </section>
  );
}

function keyedByText<A>(
  items: ReadonlyArray<A>,
  text: (item: A) => string,
): ReadonlyArray<readonly [string, A]> {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const value = text(item);
    const count = seen.get(value) ?? 0;
    seen.set(value, count + 1);
    return [`${count}:${value}`, item] as const;
  });
}

function buildSidebarDigestMessage(
  pulse: TrackerDomainPulse,
  payload: {
    readonly projectActions?: ReadonlyArray<Record<string, unknown>>;
  },
): string {
  const json = JSON.stringify({
    groupKey: pulse.digest.groupKey,
    digestId: pulse.cursor?.lastDigestId ?? `${pulse.domain}-sidebar`,
    generation: pulse.cursor?.generation ?? 0,
    answers: [],
    ...(payload.projectActions && payload.projectActions.length > 0
      ? { projectActions: payload.projectActions }
      : {}),
    remaining: pulse.digest.decisions.length,
  });
  return `[Decision digest submitted] ${pulse.digest.title}\n\`\`\`json\n${json}\n\`\`\``;
}

function PulseWaitRow(props: {
  readonly environmentId: EnvironmentId;
  readonly wait: TrackerDomainPulseWait & { readonly key: string; readonly project: string };
  readonly busy: boolean;
  readonly canAck: boolean;
  readonly canSendToConversation: boolean;
  readonly sentLabel: string | null;
  readonly onAcknowledge: () => Promise<void>;
  readonly onSendWaitAction: (action: WaitConverseKind, comment: string) => Promise<boolean>;
}) {
  const { wait } = props;
  const gt = useGT();
  const [mode, setMode] = useState<WaitConverseKind | null>(null);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);

  const copyCommand = async () => {
    if (!wait.command) return;
    try {
      await navigator.clipboard.writeText(wait.command);
      setCopied(true);
      toastManager.add({ type: "success", title: gt("Command copied") });
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toastManager.add({ type: "error", title: gt("Could not copy command") });
    }
  };

  const submitConverse = async () => {
    if (mode === null) return;
    if (mode === "reply" && comment.trim() === "") return;
    setSending(true);
    const sent = await props
      .onSendWaitAction(mode, comment.trim())
      .finally(() => setSending(false));
    if (sent) {
      setMode(null);
      setComment("");
    }
  };

  const hasDrilldown = Boolean(wait.context || wait.url || wait.phase);

  return (
    <li
      data-pulse-wait-key={wait.key}
      className="flex min-w-0 flex-col gap-2 border-t border-border bg-card p-3"
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground">
          {wait.text}
        </span>
        {wait.where !== undefined ? (
          <Badge variant="outline" size="sm">
            {wait.where}
          </Badge>
        ) : null}
        {wait.due !== undefined ? (
          <Badge variant={wait.severity === "red" ? "error" : "warning"} size="sm">
            {gt("Due {date}", { date: wait.due })}
          </Badge>
        ) : null}
        <UnifiedProjectTitle
          environmentId={props.environmentId}
          title={wait.projectTitle ?? wait.project}
          link={wait.link}
          hubProject={wait.project}
        />
      </div>

      {wait.why !== undefined ? (
        <p className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">{wait.why}</p>
      ) : null}

      {wait.command !== undefined ? (
        <div
          data-wait-command="true"
          className="flex min-w-0 items-center justify-between gap-2 border border-border bg-background px-2.5 py-1.5"
        >
          <code className="min-w-0 flex-1 overflow-x-auto font-mono text-xs text-foreground">
            {wait.command}
          </code>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void copyCommand()}
            aria-label={gt("Copy command")}
          >
            <CopyIcon className="size-3" aria-hidden />
            {copied ? <T>Copied</T> : <T>Copy</T>}
          </Button>
        </div>
      ) : null}

      {wait.actionUrl !== undefined || (wait.steps !== undefined && wait.steps.length > 0) ? (
        <div data-wait-ui-steps="true" className="flex min-w-0 flex-col gap-1 text-xs">
          {wait.actionUrl !== undefined ? (
            <a
              href={wait.actionUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex w-fit items-center gap-1 font-medium text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span className="break-all">{wait.actionUrl}</span>
              <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden />
            </a>
          ) : null}
          {wait.steps !== undefined && wait.steps.length > 0 ? (
            <ol className="flex list-decimal flex-col gap-0.5 pl-4 text-foreground">
              {wait.steps.map((step, index) => (
                <li key={`${index}:${step}`} className="wrap-anywhere">
                  {step}
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}

      {hasDrilldown ? (
        <details className="text-xs text-muted-foreground" data-wait-drilldown="true">
          <summary className="cursor-pointer select-none text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            <T>Context & details</T>
          </summary>
          <div className="mt-1.5 flex flex-col gap-1.5 leading-relaxed">
            {wait.context !== undefined ? (
              <p className="whitespace-pre-wrap wrap-anywhere">{wait.context}</p>
            ) : null}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {wait.phase !== undefined ? (
                <span className="font-mono">
                  <T>
                    Phase <Var>{wait.phase}</Var>
                  </T>
                </span>
              ) : null}
              {wait.url !== undefined ? (
                <a
                  href={wait.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-foreground underline underline-offset-4"
                >
                  <T>Open in Hub</T>
                  <ArrowUpRightIcon className="size-3" aria-hidden />
                </a>
              ) : null}
            </div>
          </div>
        </details>
      ) : null}

      {props.sentLabel !== null ? (
        <p className="flex items-center gap-1.5 text-xs text-success-foreground">
          <CheckIcon className="size-3.5 shrink-0" aria-hidden />
          <span>{props.sentLabel}</span>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={props.busy || sending || !props.canAck}
          onClick={() => void props.onAcknowledge()}
        >
          <ClockIcon aria-hidden />
          <T>Acknowledge</T>
        </Button>
        {props.canSendToConversation ? (
          <>
            <Button
              type="button"
              size="xs"
              variant={mode === "done" ? "default" : "outline"}
              disabled={props.busy || sending}
              onClick={() => setMode((current) => (current === "done" ? null : "done"))}
            >
              <T>Accept</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant={mode === "reply" ? "default" : "outline"}
              disabled={props.busy || sending}
              onClick={() => setMode((current) => (current === "reply" ? null : "reply"))}
            >
              <T>Reply</T>
            </Button>
          </>
        ) : null}
      </div>

      {mode !== null ? (
        <div className="flex flex-col gap-2">
          <Textarea
            size="sm"
            rows={2}
            value={comment}
            disabled={sending}
            placeholder={mode === "reply" ? gt("Your reply") : gt("Comment (optional)")}
            aria-label={mode === "reply" ? gt("Your reply") : gt("Comment (optional)")}
            onChange={(event) => setComment(event.currentTarget.value)}
          />
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="xs"
              disabled={sending || (mode === "reply" && comment.trim() === "")}
              onClick={() => void submitConverse()}
            >
              {sending ? (
                <T>Sending…</T>
              ) : mode === "reply" ? (
                <T>Send Reply</T>
              ) : (
                <T>Send Accept</T>
              )}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={sending}
              onClick={() => {
                setMode(null);
                setComment("");
              }}
            >
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

function PulseActiveProjectRow(props: {
  readonly environmentId: EnvironmentId;
  readonly project: TrackerDomainPulseActiveProject;
  readonly canSendToConversation: boolean;
  readonly sentLabel: string | null;
  readonly onSendProjectAction: (action: ProjectActionKind, comment: string) => Promise<void>;
}) {
  const { project } = props;
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [action, setAction] = useState<ProjectActionKind | null>(null);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);

  const submit = async () => {
    if (action === null) return;
    if (action === "steer" && comment.trim() === "") return;
    setSending(true);
    await props.onSendProjectAction(action, comment.trim()).finally(() => setSending(false));
    setExpanded(false);
    setAction(null);
    setComment("");
  };

  return (
    <li
      data-pulse-project={project.project}
      className="flex min-w-0 flex-col gap-1.5 border-t border-border py-2"
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium text-sm text-foreground">
            <UnifiedProjectTitle
              environmentId={props.environmentId}
              title={project.title}
              link={project.link}
              hubProject={project.project}
            />
          </span>
          <Badge variant={projectStateBadgeVariant(project.state)} size="sm">
            {projectStateLabel(project.state, gt)}
          </Badge>
          {project.watches > 0 ? (
            <span className="font-mono text-muted-foreground text-xs tabular-nums">
              {gt("{count, plural, one {# watch} other {# watches}}", { count: project.watches })}
            </span>
          ) : null}
        </div>
        {props.canSendToConversation ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-expanded={expanded}
            aria-label={gt("Actions for {title}", { title: project.title })}
            onClick={() => setExpanded((current) => !current)}
          >
            <SlidersHorizontalIcon aria-hidden />
          </Button>
        ) : null}
      </div>

      {project.summary ? (
        <p className="text-muted-foreground text-xs leading-relaxed wrap-anywhere">
          {project.summary}
        </p>
      ) : null}

      {props.sentLabel !== null ? (
        <p className="flex items-center gap-1.5 text-xs text-success-foreground">
          <CheckIcon className="size-3.5 shrink-0" aria-hidden />
          <span>{props.sentLabel}</span>
        </p>
      ) : null}

      {expanded && props.canSendToConversation ? (
        <div className="flex flex-col gap-2 pt-1">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["steer", gt("Steer")],
                ["close", gt("Close")],
                ["park", gt("Park")],
              ] as const
            ).map(([kind, label]) => (
              <Button
                key={kind}
                type="button"
                size="xs"
                variant={action === kind ? "default" : "outline"}
                disabled={sending}
                onClick={() => setAction((current) => (current === kind ? null : kind))}
              >
                {label}
              </Button>
            ))}
          </div>
          {action !== null ? (
            <div className="flex flex-col gap-2">
              <Textarea
                size="sm"
                rows={2}
                value={comment}
                disabled={sending}
                placeholder={
                  action === "steer" ? gt("Instruction for this project") : gt("Note (optional)")
                }
                aria-label={
                  action === "steer"
                    ? gt("Instruction for {title}", { title: project.title })
                    : gt("Note for {title}", { title: project.title })
                }
                onChange={(event) => setComment(event.currentTarget.value)}
              />
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  disabled={sending || (action === "steer" && comment.trim() === "")}
                  onClick={() => void submit()}
                >
                  {sending ? (
                    <T>Sending…</T>
                  ) : action === "steer" ? (
                    <T>Send Steer</T>
                  ) : action === "close" ? (
                    <T>Send Close</T>
                  ) : (
                    <T>Send Park</T>
                  )}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={sending}
                  onClick={() => {
                    setAction(null);
                    setComment("");
                  }}
                >
                  <T>Cancel</T>
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function waitReceiptKey(wait: TrackerDomainPulseWait & { readonly key: string }): string {
  return `${wait.key}\n${wait.text}\n${wait.due ?? ""}\n${wait.severity ?? ""}`;
}

function ticketStatusOrder(status: string): number {
  switch (status) {
    case "open":
      return 0;
    case "owned":
      return 1;
    case "claimed":
      return 2;
    default:
      return 3;
  }
}

function DomainTicketList(props: {
  readonly environmentId: EnvironmentId;
  readonly domainId: string;
  readonly tickets: ReadonlyArray<TrackerDomainPulseTicket>;
  readonly onAskOrchestrator?: ((message: string) => Promise<void>) | undefined;
}) {
  const gt = useGT();
  const [askingId, setAskingId] = useState<string | null>(null);
  const sorted = [...props.tickets].sort(
    (a, b) =>
      Number(Boolean(b.urgent)) - Number(Boolean(a.urgent)) ||
      ticketStatusOrder(a.status) - ticketStatusOrder(b.status) ||
      a.id.localeCompare(b.id),
  );

  if (sorted.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        <T>No active tickets in this domain.</T>
      </p>
    );
  }

  const askAbout = async (ticket: TrackerDomainPulseTicket) => {
    if (!props.onAskOrchestrator) return;
    setAskingId(ticket.id);
    try {
      await props.onAskOrchestrator(
        `Give me a concise status update on ticket ${ticket.id} (${ticket.title}): what is broken, who owns it now, and what happens next?`,
      );
      toastManager.add({
        type: "success",
        title: gt("Asked orchestrator about {id}", { id: ticket.id }),
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt("Could not send ticket question"),
        description: errorText(error),
      });
    } finally {
      setAskingId(null);
    }
  };

  return (
    <ul className="flex min-w-0 flex-col gap-2" data-domain-tickets="true">
      {sorted.map((ticket) => (
        <li
          key={ticket.id}
          data-ticket-id={ticket.id}
          className="flex min-w-0 flex-col gap-1.5 border border-border bg-card p-3"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-mono text-xs font-medium text-foreground">{ticket.id}</span>
            <Badge
              variant={
                ticket.status === "claimed"
                  ? "info"
                  : ticket.status === "owned"
                    ? "outline"
                    : "warning"
              }
              size="sm"
            >
              {ticket.status}
            </Badge>
            {ticket.urgent ? (
              <Badge variant="error" size="sm">
                <T>Urgent</T>
              </Badge>
            ) : null}
            {ticket.host !== undefined ? (
              <span className="font-mono text-xs text-muted-foreground">{ticket.host}</span>
            ) : null}
          </div>

          <p className="text-sm font-medium leading-snug wrap-anywhere text-foreground">
            {ticket.title}
          </p>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {ticket.owner !== undefined ? (
              ticket.ownerLink !== undefined ? (
                <UnifiedProjectTitle
                  environmentId={props.environmentId}
                  title={ticket.owner}
                  link={ticket.ownerLink}
                  hubProject={ticket.owner}
                />
              ) : (
                <span className="font-mono">{ticket.owner}</span>
              )
            ) : (
              <span>
                <T>Unassigned</T>
              </span>
            )}
            {ticket.updatedAt !== undefined ? (
              <span>{formatMonthDayTime(ticket.updatedAt) || ticket.updatedAt}</span>
            ) : null}
          </div>

          <details className="text-xs text-muted-foreground" data-ticket-drilldown="true">
            <summary className="cursor-pointer select-none text-foreground focus-visible:outline-2 focus-visible:outline-ring">
              <T>Inspect ticket</T>
            </summary>
            <div className="mt-1.5 flex flex-col gap-1.5 leading-relaxed">
              {ticket.anchor !== undefined ? (
                <div>
                  <span className="font-mono text-foreground">
                    <T>Affected:</T>{" "}
                  </span>
                  <span className="wrap-anywhere">{ticket.anchor}</span>
                </div>
              ) : null}
              {ticket.check !== undefined ? (
                <div>
                  <span className="font-mono text-foreground">
                    <T>Pass check:</T>{" "}
                  </span>
                  <span className="wrap-anywhere">{ticket.check}</span>
                </div>
              ) : null}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {ticket.revision !== undefined ? (
                  <span className="font-mono">
                    <T>
                      Rev <Var>{ticket.revision.slice(0, 7)}</Var>
                    </T>
                  </span>
                ) : null}
                {ticket.attempts !== undefined && ticket.attempts > 0 ? (
                  <span className="font-mono">
                    {gt("{count, plural, one {# attempt} other {# attempts}}", {
                      count: ticket.attempts,
                    })}
                  </span>
                ) : null}
                <a
                  href={`${TRACKER_PUBLIC_URL}/d/${encodeURIComponent(props.domainId)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-foreground underline underline-offset-4"
                >
                  <T>Open in Hub</T>
                  <ArrowUpRightIcon className="size-3" aria-hidden />
                </a>
              </div>
              {props.onAskOrchestrator ? (
                <div className="pt-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={askingId !== null}
                    onClick={() => void askAbout(ticket)}
                  >
                    {askingId === ticket.id ? <T>Asking…</T> : <T>Ask orchestrator</T>}
                  </Button>
                </div>
              ) : null}
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

/**
 * Live domain status and pending-decision surface for standing orchestrator threads,
 * in the T3 Tracker right sidebar.
 */
export function DomainPulsePanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly domainId: string;
  readonly domainLabel: string;
  readonly domainColour: string | null;
  readonly standingReason?: string | null;
  readonly headerMenu?: ReactNode;
  /** Defined only when this thread is the orchestrator record's own linked conversation. */
  readonly onSendToConversation: ((text: string) => Promise<void>) | undefined;
  readonly agentActions?: ReactNode;
  readonly actions?: ReactNode;
}) {
  const gt = useGT();
  const polled = useTrackerDomainPulse(props.environmentId, props.domainId);
  const answerCard = useAtomCommand(serverEnvironment.trackerAnswerDomainCard, {
    reportFailure: false,
  });
  const canAnswerCard = useAtomValue(
    serverEnvironment.trackerAnswerDomainCard.permissionAtom(props.environmentId),
  );
  const ackWait = useAtomCommand(serverEnvironment.trackerAckDomainWait, {
    reportFailure: false,
  });
  const canAckWait = useAtomValue(
    serverEnvironment.trackerAckDomainWait.permissionAtom(props.environmentId),
  );
  const checkThreadOwner = useAtomCommand(serverEnvironment.trackerThreadOwner, {
    reportFailure: false,
  });
  const setTrainAutoStart = useAtomCommand(serverEnvironment.trackerSetTrainAutoStart, {
    reportFailure: false,
  });
  const canSetTrainAutoStart = useAtomValue(
    serverEnvironment.trackerSetTrainAutoStart.permissionAtom(props.environmentId),
  );
  // The value being saved; null once the hub answered, so a failure shows the prior state.
  const [pendingTrainAutoStart, setPendingTrainAutoStart] = useState<boolean | null>(null);

  // Hold the freshest write response until the 5-second poll catches up.
  const [freshPulse, setFreshPulse] = useState<TrackerDomainPulse | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [showAllMoved, setShowAllMoved] = useState(false);
  const [sentWaits, setSentWaits] = useState<Readonly<Record<string, string>>>({});
  const [sentProjects, setSentProjects] = useState<Readonly<Record<string, string>>>({});
  const [decidedReleases, setDecidedReleases] = useState<
    Readonly<Record<string, ReleaseDecisionOutcome>>
  >({});

  const pulse =
    freshPulse !== null &&
    freshPulse.domain === props.domainId &&
    (polled.value === null || freshPulse.fetchedAt >= polled.value.fetchedAt)
      ? freshPulse
      : polled.value;

  const refreshButton = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="sm:hidden"
      disabled={polled.refreshing}
      onClick={polled.refresh}
    >
      {polled.refreshing ? <T>Refreshing…</T> : <T>Refresh</T>}
    </Button>
  );

  if (pulse === null) {
    return (
      <div className="flex flex-col gap-4" data-domain-pulse={props.domainId}>
        {polled.error ? <TrackerHubNotice error={polled.error} stale={false} /> : null}
        <div>{refreshButton}</div>
        {polled.loading ? <Skeleton className="h-64 w-full" /> : null}
        {props.agentActions}
        {props.actions ? <div className="flex flex-wrap gap-2">{props.actions}</div> : null}
      </div>
    );
  }

  const { digest } = pulse;
  const counts = resolveCounts(pulse);
  const ericWaits = digest.waits.filter((wait) => wait.on === "eric");
  const actionableEricWaits = ericWaits.filter(isActionablePulseWait);
  const noticeEricWaits = ericWaits.filter((wait) => !isActionablePulseWait(wait));
  const externalWaits = digest.waits.filter((wait) => wait.on !== "eric");
  const acknowledgedWaits = digest.acknowledgedWaits;
  const visibleMoved = showAllMoved ? digest.moved : digest.moved.slice(0, MOVED_CAP);
  const hiddenMoved = Math.max(0, digest.moved.length - visibleMoved.length);
  const targetMatchesThisThread =
    pulse.target !== null &&
    pulse.target.threadId === props.threadId &&
    pulse.target.host === pulse.host;
  const canSendToConversation = props.onSendToConversation !== undefined && targetMatchesThisThread;
  const domainHubUrl = `${TRACKER_PUBLIC_URL}/?domain=${encodeURIComponent(props.domainId)}`;

  const pendingReleases = (pulse.pendingReleases ?? []).filter(
    (release) => release.status === "pending",
  );
  const pulseCount = pendingReleases.length + digest.decisions.length + ericWaits.length;
  const tier3Count = externalWaits.length + digest.watching.length + pulse.held.length;
  const tier4Count = digest.moved.length + acknowledgedWaits.length;

  const handleReleaseDecided = (releaseId: string, outcome: ReleaseDecisionOutcome) => {
    setDecidedReleases((current) => ({ ...current, [releaseId]: outcome }));
    setFreshPulse(null);
    polled.refresh();
  };

  const saveDecision = async (
    decision: TrackerDomainPulseDecision,
    submission: UnifiedImmediateSubmission,
  ): Promise<boolean> => {
    const input = {
      domain: props.domainId,
      workId: decision.project,
      cardId: decision.cardId,
      expectedVersion: decision.version,
      ...(pulse.cardHashes?.[decision.key] === undefined
        ? {}
        : { expectedFingerprint: pulse.cardHashes[decision.key] }),
      expectedTitle: decision.title,
      expectedQuestion: decision.question,
      expectedKind: decision.kind,
      ...(submission.option === undefined ? {} : { option: submission.option }),
      ...(submission.status === undefined ? {} : { status: submission.status }),
      comment: submission.comment,
      autoHandoff: decision.project === pulse.orchestrator,
    };
    const showError = (error: unknown) =>
      toastManager.add({
        type: "error",
        title: gt("Could not save your answer"),
        description: errorText(error),
      });
    try {
      const saved = await withTrackerEricProxy((proxy) => proxy.answerDomainCard(input), {
        environmentId: props.environmentId,
      });
      if (saved === undefined) {
        const result = await answerCard({ environmentId: props.environmentId, input });
        if (result._tag === "Success") {
          setFreshPulse(result.value);
        } else if (isAtomCommandInterrupted(result)) {
          return false;
        } else {
          showError(squashAtomCommandFailure(result));
          return false;
        }
      } else {
        setFreshPulse(null);
        polled.refresh();
        if (saved.handoffError !== undefined) {
          toastManager.add({
            type: "warning",
            title: gt("Your answer was saved, but notifying the agent failed"),
            description: saved.handoffError,
          });
          return true;
        }
      }
      toastManager.add({
        type: "success",
        title: gt("Saved answer for {title}", { title: decision.title }),
      });
      return true;
    } catch (error) {
      showError(error);
      return false;
    }
  };

  const handleAnswerDecision = (
    decision: TrackerDomainPulseDecision,
    submission: UnifiedImmediateSubmission,
  ) => {
    setBusyKey(decision.key);
    return saveDecision(decision, submission).finally(() => setBusyKey(null));
  };

  const saveWait = async (input: TrackerAckDomainWaitInput) => {
    const saved = await withTrackerEricProxy((proxy) => proxy.ackDomainWait(input), {
      environmentId: props.environmentId,
    });
    if (saved === true) {
      setFreshPulse(null);
      polled.refresh();
      return true;
    }
    const result = await ackWait({ environmentId: props.environmentId, input });
    if (result._tag === "Success") {
      setFreshPulse(result.value);
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;
    throw squashAtomCommandFailure(result);
  };

  const saveWaitAck = async (
    wait: TrackerDomainPulseWait & { readonly key: string; readonly project: string },
    action: "acknowledge" | "unacknowledge",
  ) => {
    const input = {
      domain: props.domainId,
      project: wait.project,
      key: wait.key,
      action,
      ...(action === "acknowledge" ? { text: wait.text } : {}),
      ...(action === "unacknowledge" && wait.acknowledgedUntil !== undefined
        ? { acknowledgedUntil: wait.acknowledgedUntil }
        : {}),
    };
    try {
      if (!(await saveWait(input))) return;
      toastManager.add({
        type: "success",
        title: action === "acknowledge" ? gt("Acknowledged wait") : gt("Unacknowledged wait"),
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title:
          action === "acknowledge"
            ? gt("Could not acknowledge wait")
            : gt("Could not unacknowledge wait"),
        description: errorText(error),
      });
    }
  };

  const handleAckWait = (
    wait: TrackerDomainPulseWait & { readonly key: string; readonly project: string },
    action: "acknowledge" | "unacknowledge",
  ) => {
    setBusyKey(wait.key);
    return saveWaitAck(wait, action).finally(() => setBusyKey(null));
  };

  const handleTrainAutoStart = async (autoStart: boolean) => {
    setPendingTrainAutoStart(autoStart);
    const result = await setTrainAutoStart({
      environmentId: props.environmentId,
      input: { domain: props.domainId, autoStart },
    });
    setPendingTrainAutoStart(null);
    if (result._tag === "Success") {
      setFreshPulse(result.value);
      toastManager.add({
        type: "success",
        title: autoStart ? gt("Automatic trains on") : gt("Automatic trains off"),
      });
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt("Could not change automatic trains"),
        description: errorText(squashAtomCommandFailure(result)),
      });
    }
  };

  const verifyLiveOrchestratorOwner = async (): Promise<boolean> => {
    if (!targetMatchesThisThread || pulse.orchestrator === null) return false;
    const result = await checkThreadOwner({
      environmentId: props.environmentId,
      input: { threadId: ThreadId.make(props.threadId) },
    });
    if (result._tag !== "Success") return false;
    return result.value.workId === pulse.orchestrator;
  };

  const handleSendWaitAction = async (
    wait: TrackerDomainPulseWait & { readonly key: string; readonly project: string },
    action: WaitConverseKind,
    comment: string,
  ) => {
    if (!(await verifyLiveOrchestratorOwner())) {
      toastManager.add({
        type: "error",
        title: gt("Orchestrator moved to another conversation"),
      });
      return false;
    }
    try {
      if (
        !(await saveWait({
          domain: props.domainId,
          key: wait.key,
          project: wait.project,
          ...(wait.phase ? { phase: wait.phase } : {}),
          text: wait.text,
          action,
          ...(comment ? { comment } : {}),
        }))
      )
        return false;
      const label = action === "done" ? gt("Sent: Accept") : gt("Sent: Reply");
      setSentWaits((current) => ({ ...current, [waitReceiptKey(wait)]: label }));
      toastManager.add({ type: "success", title: label });
      return true;
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt("Could not send wait response"),
        description: errorText(error),
      });
      return false;
    }
  };

  const handleSendProjectAction = async (
    project: TrackerDomainPulseActiveProject,
    action: ProjectActionKind,
    comment: string,
  ) => {
    if (!props.onSendToConversation || !(await verifyLiveOrchestratorOwner())) {
      toastManager.add({
        type: "error",
        title: gt("Orchestrator moved to another conversation"),
      });
      return;
    }
    const message = buildSidebarDigestMessage(pulse, {
      projectActions: [
        {
          project: project.project,
          title: project.title,
          action,
          comment: comment || null,
          actionId: `pa-${randomUUID()}`,
        },
      ],
    });
    try {
      await props.onSendToConversation(message);
      const label =
        action === "steer"
          ? gt("Sent: Steer")
          : action === "close"
            ? gt("Sent: Close")
            : gt("Sent: Park");
      setSentProjects((current) => ({ ...current, [project.project]: label }));
      toastManager.add({ type: "success", title: label });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt("Could not send project action"),
        description: errorText(error),
      });
    }
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-3 [color-scheme:light] dark:[color-scheme:dark] [&_button]:max-sm:min-h-11 [&_button]:max-sm:min-w-11 [&_textarea]:max-sm:text-base"
      data-domain-pulse={props.domainId}
    >
      {polled.error ? <TrackerHubNotice error={polled.error} stale /> : null}

      <header className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {props.domainColour ? (
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: props.domainColour }}
              />
            ) : null}
            <span className="font-mono text-muted-foreground text-sm uppercase tracking-wide">
              {props.domainLabel}
            </span>
            {props.standingReason ? (
              <Tooltip>
                <TooltipTrigger
                  tabIndex={0}
                  render={
                    <Badge variant="outline" size="sm" data-standing-badge="true">
                      <T>Standing</T>
                    </Badge>
                  }
                />
                <TooltipPopup>{props.standingReason}</TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {refreshButton}
            <a
              href={domainHubUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 text-sm text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring sm:min-h-8"
            >
              <T>Hub</T>
              <ArrowUpRightIcon className="size-3" aria-hidden />
            </a>
            {props.headerMenu}
          </div>
        </div>

        <div
          className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm tabular-nums"
          data-pulse-counts="true"
        >
          <span className="font-medium text-foreground">
            {gt("{count} active", { count: counts.active })}
          </span>
          <span className="text-foreground">
            {gt("{count} running", { count: counts.running })}
          </span>
          {counts.waitingOnEric > 0 ? (
            <span className="text-foreground">
              {gt("{count} waiting", { count: counts.waitingOnEric })}
            </span>
          ) : null}
          {counts.blocked > 0 ? (
            <span className="text-destructive-foreground">
              {gt("{count} blocked", { count: counts.blocked })}
            </span>
          ) : null}
          {counts.prWatch > 0 ? (
            <span className="text-muted-foreground">
              {gt("{count} watching", { count: counts.prWatch })}
            </span>
          ) : null}
        </div>
      </header>

      <Tabs.Root defaultValue="pulse" className="min-w-0">
        <Tabs.List
          aria-label={gt("Domain sections")}
          className="sticky top-0 z-10 grid min-w-0 grid-cols-4 border-b border-border bg-background"
        >
          <Tabs.Tab value="pulse" className={PULSE_TAB_CLASS}>
            <T>Pulse</T>
            <span className="font-mono text-sm tabular-nums">{pulseCount}</span>
          </Tabs.Tab>
          <Tabs.Tab value="tickets" className={PULSE_TAB_CLASS}>
            <T>Tickets</T>
            <span className="font-mono text-sm tabular-nums">{(pulse.tickets ?? []).length}</span>
          </Tabs.Tab>
          <Tabs.Tab value="projects" className={PULSE_TAB_CLASS}>
            <T>Projects</T>
            <span className="font-mono text-sm tabular-nums">{counts.active}</span>
          </Tabs.Tab>
          <Tabs.Tab value="trains" className={PULSE_TAB_CLASS}>
            <T>Trains</T>
            {pendingReleases.length > 0 ? (
              <span className="font-mono text-sm tabular-nums">{pendingReleases.length}</span>
            ) : null}
          </Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="pulse" keepMounted className="min-w-0 pt-3">
          {pulseCount === 0 ? (
            <p className="text-muted-foreground text-sm">
              <T>No decisions or waits for you.</T>
            </p>
          ) : (
            <div className="flex min-w-0 flex-col gap-3">
              <PendingReleaseApprovalList
                environmentId={props.environmentId}
                releases={pendingReleases}
                decided={decidedReleases}
                onDecided={handleReleaseDecided}
              />

              {digest.decisions.length > 0 ? (
                <ol className="flex min-w-0 flex-col gap-3">
                  {digest.decisions.map((decision) => (
                    <li key={decision.key} className="list-none">
                      <UnifiedDecisionCard
                        cardKey={decision.key}
                        urgency={decision.urgency}
                        project={
                          <UnifiedProjectTitle
                            environmentId={props.environmentId}
                            title={decision.projectTitle}
                            link={decision.link}
                            hubProject={decision.project}
                          />
                        }
                        title={decision.title}
                        question={decision.question}
                        context={decision.context}
                        cardKind={decision.kind}
                        options={decision.options}
                        hubUrl={`${TRACKER_PUBLIC_URL}/p/${encodeURIComponent(decision.project)}/decisions?card=${encodeURIComponent(decision.cardId)}`}
                        status="open"
                        showStatus={false}
                        disabled={busyKey !== null || !canAnswerCard}
                        pending={busyKey === decision.key}
                        mode="immediate"
                        onImmediateSubmit={(submission) =>
                          handleAnswerDecision(decision, submission)
                        }
                        compact
                      />
                    </li>
                  ))}
                </ol>
              ) : null}

              {actionableEricWaits.length > 0 ? (
                <ul className="flex min-w-0 flex-col gap-2">
                  {actionableEricWaits.map((wait) => (
                    <PulseWaitRow
                      key={waitReceiptKey(wait)}
                      environmentId={props.environmentId}
                      wait={wait}
                      busy={busyKey !== null}
                      canAck={canAckWait}
                      canSendToConversation={canAckWait && targetMatchesThisThread}
                      sentLabel={sentWaits[waitReceiptKey(wait)] ?? null}
                      onAcknowledge={() => handleAckWait(wait, "acknowledge")}
                      onSendWaitAction={(action, comment) =>
                        handleSendWaitAction(wait, action, comment)
                      }
                    />
                  ))}
                </ul>
              ) : null}

              {noticeEricWaits.length > 0 ? (
                <ul className="flex min-w-0 flex-col gap-1.5 text-sm text-muted-foreground">
                  {keyedByText(noticeEricWaits, (wait) => wait.text).map(([key, wait]) => (
                    <li key={key} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                      {wait.projectTitle !== undefined || wait.project !== undefined ? (
                        <UnifiedProjectTitle
                          environmentId={props.environmentId}
                          title={wait.projectTitle ?? wait.project ?? ""}
                          link={wait.link}
                          hubProject={wait.project}
                        />
                      ) : null}
                      <span className="wrap-anywhere text-foreground">{wait.text}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
        </Tabs.Panel>

        <Tabs.Panel value="tickets" keepMounted className="min-w-0 space-y-3 pt-3">
          <DomainTicketList
            environmentId={props.environmentId}
            domainId={props.domainId}
            tickets={pulse.tickets ?? []}
            onAskOrchestrator={props.onSendToConversation}
          />
        </Tabs.Panel>

        <Tabs.Panel value="projects" keepMounted className="min-w-0 space-y-3 pt-3">
          {digest.activeProjects.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              <T>No active projects in this domain.</T>
            </p>
          ) : (
            <ul className="flex min-w-0 flex-col gap-2">
              {digest.activeProjects.map((project) => (
                <PulseActiveProjectRow
                  key={project.project}
                  environmentId={props.environmentId}
                  project={project}
                  canSendToConversation={canSendToConversation}
                  sentLabel={sentProjects[project.project] ?? null}
                  onSendProjectAction={(action, comment) =>
                    handleSendProjectAction(project, action, comment)
                  }
                />
              ))}
            </ul>
          )}

          {tier3Count > 0 ? (
            <CollapsibleTier
              tierId="waiting-watching-held"
              title={gt("Waiting, Watching & Held")}
              count={tier3Count}
            >
              <div className="flex min-w-0 flex-col gap-3">
                {externalWaits.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <h4 className="font-mono text-muted-foreground text-sm uppercase tracking-wide">
                      <T>Waiting on Others</T>
                    </h4>
                    <ul className="flex min-w-0 flex-col gap-1.5 text-xs">
                      {keyedByText(
                        externalWaits,
                        (wait) => `${wait.project ?? ""}:${wait.text}`,
                      ).map(([key, wait]) => (
                        <li
                          key={key}
                          className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-muted-foreground"
                        >
                          {wait.projectTitle !== undefined || wait.project !== undefined ? (
                            <UnifiedProjectTitle
                              environmentId={props.environmentId}
                              title={wait.projectTitle ?? wait.project ?? ""}
                              link={wait.link}
                              hubProject={wait.project}
                            />
                          ) : null}
                          {wait.on ? (
                            <span className="font-mono text-foreground">{wait.on}:</span>
                          ) : null}
                          <span className="wrap-anywhere text-foreground">{wait.text}</span>
                          {wait.due !== undefined ? (
                            <Badge
                              variant={wait.severity === "red" ? "error" : "outline"}
                              size="sm"
                            >
                              {gt("Due {date}", { date: wait.due })}
                            </Badge>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {digest.watching.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <h4 className="font-mono text-muted-foreground text-sm uppercase tracking-wide">
                      <T>Watching</T>
                    </h4>
                    <ul className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
                      {keyedByText(digest.watching, (line) => line).map(([key, line]) => (
                        <li key={key} className="wrap-anywhere">
                          {line}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {pulse.held.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <h4 className="font-mono text-muted-foreground text-sm uppercase tracking-wide">
                      <T>Held for Screening</T>
                    </h4>
                    <ul className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
                      {pulse.held.map((entry) => (
                        <li key={entry.askKey} className="wrap-anywhere">
                          <T>
                            <Var>{entry.project}</Var>: <Var>{entry.title}</Var>
                          </T>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            </CollapsibleTier>
          ) : null}

          {tier4Count > 0 ? (
            <CollapsibleTier
              tierId="recent-acknowledged"
              title={gt("Recent Movement & Acknowledged")}
              count={tier4Count}
            >
              <div className="flex min-w-0 flex-col gap-3">
                {digest.moved.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <h4 className="font-mono text-muted-foreground text-sm uppercase tracking-wide">
                      <T>Recent Movement</T>
                    </h4>
                    <ul className="flex min-w-0 flex-col gap-1.5 text-xs text-muted-foreground">
                      {keyedByText(visibleMoved, (line) => line).map(([key, line]) => (
                        <li key={key} className="wrap-anywhere leading-relaxed">
                          {line}
                        </li>
                      ))}
                    </ul>
                    {hiddenMoved > 0 || (showAllMoved && digest.moved.length > MOVED_CAP) ? (
                      <div>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => setShowAllMoved((current) => !current)}
                        >
                          {showAllMoved
                            ? gt("Show fewer")
                            : gt("Show {count} more", { count: hiddenMoved })}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {acknowledgedWaits.length > 0 ? (
                  <div className="flex flex-col gap-1.5" data-section="acknowledged-waits">
                    <h4 className="font-mono text-muted-foreground text-sm uppercase tracking-wide">
                      <T>Acknowledged Waits</T>
                    </h4>
                    <ul className="flex min-w-0 flex-col gap-1.5 text-sm">
                      {keyedByText(acknowledgedWaits, (wait) => wait.key ?? wait.text).map(
                        ([rowKey, wait]) => {
                          const actionable = isActionablePulseWait(wait);
                          const untilLabel =
                            wait.acknowledgedUntil !== undefined
                              ? formatMonthDayTime(wait.acknowledgedUntil) || wait.acknowledgedUntil
                              : null;
                          return (
                            <li
                              key={rowKey}
                              data-acknowledged-wait-key={wait.key}
                              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/40 px-2.5 py-1.5"
                            >
                              <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs">
                                {wait.projectTitle !== undefined || wait.project !== undefined ? (
                                  <UnifiedProjectTitle
                                    environmentId={props.environmentId}
                                    title={wait.projectTitle ?? wait.project ?? ""}
                                    link={wait.link}
                                    hubProject={wait.project}
                                  />
                                ) : null}
                                <span className="wrap-anywhere text-foreground">{wait.text}</span>
                                {untilLabel !== null ? (
                                  <span className="text-muted-foreground">
                                    {gt("Until {when}", { when: untilLabel })}
                                  </span>
                                ) : null}
                              </div>
                              {actionable ? (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={busyKey !== null || !canAckWait}
                                  onClick={() => void handleAckWait(wait, "unacknowledge")}
                                >
                                  <T>Unacknowledge</T>
                                </Button>
                              ) : null}
                            </li>
                          );
                        },
                      )}
                    </ul>
                  </div>
                ) : null}
              </div>
            </CollapsibleTier>
          ) : null}
        </Tabs.Panel>

        <Tabs.Panel value="trains" keepMounted className="min-w-0 space-y-3 pt-3">
          <PendingReleaseApprovalList
            environmentId={props.environmentId}
            releases={pendingReleases}
            decided={decidedReleases}
            onDecided={handleReleaseDecided}
          />
          <TrainAutoStartRow
            value={pendingTrainAutoStart ?? pulse.trainAutoStart}
            pending={pendingTrainAutoStart !== null}
            canChange={canSetTrainAutoStart}
            onChange={handleTrainAutoStart}
          />
        </Tabs.Panel>
      </Tabs.Root>

      {props.headerMenu === undefined ? props.agentActions : null}

      {props.headerMenu === undefined && props.actions ? (
        <div className="flex flex-wrap gap-2">{props.actions}</div>
      ) : null}
    </div>
  );
}

/**
 * The hub-wide "Auto-run trains" switch. It is the same setting in every domain's sidebar;
 * a hub that predates it sends no value, so the switch stays disabled with a hint.
 */
function TrainAutoStartRow(props: {
  readonly value: boolean | undefined;
  readonly pending: boolean;
  readonly canChange: boolean;
  readonly onChange: (autoStart: boolean) => void;
}) {
  const gt = useGT();
  const switchId = useId();
  const hintId = useId();
  const supported = props.value !== undefined;
  const hint = !supported
    ? gt("This tracker hub has no switch yet. Update the hub to use it.")
    : props.pending
      ? gt("Saving…")
      : props.value
        ? gt("On for every domain: ready work ships by itself.")
        : gt("Off for every domain: only Run train starts a train.");
  return (
    <div
      className="flex min-w-0 items-center justify-between gap-3 "
      data-train-auto-start={supported ? String(props.value) : "unsupported"}
    >
      <div className="flex min-w-0 flex-col">
        <label htmlFor={switchId} className="font-medium text-foreground text-xs">
          <T>Auto-run trains</T>
        </label>
        <span id={hintId} className="text-muted-foreground text-xs" aria-live="polite">
          {hint}
        </span>
      </div>
      <Switch
        id={switchId}
        size="sm"
        checked={props.value === true}
        disabled={!supported || props.pending || !props.canChange}
        aria-describedby={hintId}
        onCheckedChange={(checked) => props.onChange(Boolean(checked))}
      />
    </div>
  );
}
