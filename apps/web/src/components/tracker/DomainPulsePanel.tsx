import { Tabs } from "@base-ui/react/tabs";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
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
  type TrackerDomainPulseSweepOutcome,
  type TrackerDomainPulseTicket,
  type TrackerDomainPulseTicketCounts,
  type TrackerTicketActivity,
  type TrackerDomainPulseWait,
  type TrackerPendingRelease,
} from "@t3tools/contracts";
import { plural, part, T, useGT, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ClockIcon,
  PlayIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { useThreadShells } from "~/state/entities";
import { errorText, useTrackerDomainPulse } from "~/state/tracker";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatMonthDayTime } from "../../timestampFormat";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { ReplyReviewDialog } from "./ReplyReviewDialog";
import { PermissionGrantCard } from "./PermissionGrantCard";
import { TrackerHubNotice } from "./TrackerPanel";
import { ReviewRequest } from "./DecisionEvidence";
import { PulseInsights } from "./PulseInsights";
import { UnifiedDecisionCard, type UnifiedImmediateSubmission } from "./UnifiedDecisionCard";
import { UnifiedProjectTitle } from "./UnifiedProjectTitle";
import {
  type DomainThread,
  DomainHoldsPanel,
  TogglePillBar,
  type TogglePillOption,
  domainTimerThreads,
  holdCounts,
  useDomainTimers,
} from "./DomainHoldsPanel";
import { WaitActionBody } from "./WaitActionBody";
import { cardKindWord, frozenReason, plainHeadline, type FrozenReason } from "./pulseReadability";
import { requestTrackerReleaseDecision, withTrackerEricProxy } from "./trackerEricProxy";
import { TrackerLink } from "./TrackerLink";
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
        const label = kind === "approve" ? gt`Release approved` : gt`Release rejected`;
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
          ? gt`Direct release approval requires T3 Code over HTTPS via Caddy. Approve in the Projects hub instead.`
          : reason !== ""
            ? gt`Release ${{ action: kind }} refused (${{ status }}): ${{ reason }}`
            : gt`Release ${{ action: kind }} refused (${{ status }}). Use T3 Code over HTTPS via Caddy or open the Projects hub.`;
      setErrors((current) => ({ ...current, [release.id]: message }));
      toastManager.add({
        type: "error",
        title: kind === "approve" ? gt`Could not approve release` : gt`Could not reject release`,
        description: message,
      });
    } catch (error) {
      const message = gt`Could not reach the release approval endpoint (${{ detail: errorText(error) }}). Approve in the Projects hub instead.`;
      setErrors((current) => ({ ...current, [release.id]: message }));
      toastManager.add({
        type: "error",
        title: kind === "approve" ? gt`Could not approve release` : gt`Could not reject release`,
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
      aria-label={gt`Pending release approvals`}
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
                    {gt`${plural({ count: release.riskyPaths.length }, { one: part`${{ count: release.riskyPaths.length }} risky path`, other: part`${{ count: release.riskyPaths.length }} risky paths` })}`}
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
  "flex min-h-11 min-w-0 flex-wrap items-center justify-center gap-x-1 border-b-2 border-transparent px-1 py-1.5 text-center text-sm font-medium wrap-break-word text-foreground data-active:border-primary data-active:font-semibold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:min-h-8";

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
      return gt`Running`;
    case "waiting-on-eric":
      return gt`Waiting on you`;
    case "blocked":
      return gt`Blocked`;
    case "pr-watch":
      return gt`PR watch`;
    case "hold":
      return gt`Hold`;
    case "idle":
      return gt`Idle`;
  }
}

/** A titled section with a static heading and count (visibility controlled by filter pills). */
function SectionGroup(props: {
  readonly tierId: string;
  readonly title: string;
  readonly count: number;
  /** `data-pulse-section` on Pulse's own sections. */
  readonly section?: string;
  /** `data-project-group` on a Projects status group. */
  readonly projectGroup?: string;
  readonly children: ReactNode;
}) {
  return (
    <section
      className="flex min-w-0 flex-col gap-2"
      data-pulse-tier={props.tierId}
      data-pulse-section={props.section}
      data-project-group={props.projectGroup}
    >
      <div className="flex min-w-0 items-baseline justify-between gap-2 border-b border-border pb-1">
        <h3 className="font-serif text-base wrap-anywhere text-foreground">{props.title}</h3>
        <span className="shrink-0 font-mono text-sm tabular-nums text-foreground">
          {props.count}
        </span>
      </div>
      {props.children}
    </section>
  );
}

const PROJECT_GROUP_ORDER: ReadonlyArray<ActiveProjectState> = [
  "waiting-on-eric",
  "blocked",
  "running",
  "pr-watch",
  "hold",
  "idle",
];

/** Projects tab section headings: the status a group shares, in plain words. */
function projectGroupTitle(state: ActiveProjectState, gt: ReturnType<typeof useGT>): string {
  switch (state) {
    case "pr-watch":
      return gt`Watching`;
    case "hold":
      return gt`On hold`;
    default:
      return projectStateLabel(state, gt);
  }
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
  const command = wait.action?.kind === "terminal" ? wait.action.command : undefined;
  const heading = plainHeadline(wait.text, command);
  const waitBadge = wait.phase !== undefined ? gt`${{ phase: wait.phase }} · Action` : gt`Action`;
  const [mode, setMode] = useState<WaitConverseKind | null>(null);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);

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

  return (
    <li
      data-pulse-wait-key={wait.key}
      className="flex min-w-0 flex-col gap-2 border-t border-l-2 border-border border-l-muted-foreground/40 border-dashed bg-card p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <Badge variant="outline" size="sm" data-card-id-badge={waitBadge}>
          {waitBadge}
        </Badge>
      </div>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span
          className="line-clamp-2 min-w-0 text-sm font-semibold wrap-anywhere text-foreground"
          data-card-headline="true"
        >
          {heading.headline}
        </span>
        {wait.where !== undefined ? (
          <Badge variant="outline" size="sm">
            {wait.where}
          </Badge>
        ) : null}
        {wait.due !== undefined ? (
          <Badge variant={wait.severity === "red" ? "error" : "warning"} size="sm">
            {gt`Due ${{ date: wait.due }}`}
          </Badge>
        ) : null}
        <UnifiedProjectTitle
          environmentId={props.environmentId}
          title={wait.projectTitle ?? wait.project}
          link={wait.link}
          hubProject={wait.project}
        />
      </div>

      <WaitActionBody
        action={wait.action}
        phase={wait.phase}
        hubUrl={wait.url}
        groupName="pulse-wait-drilldown"
        brief
        fullText={heading.shortened ? wait.text : undefined}
      />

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
            placeholder={mode === "reply" ? gt`Your reply` : gt`Comment (optional)`}
            aria-label={mode === "reply" ? gt`Your reply` : gt`Comment (optional)`}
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
  /** Its conversation is stopped on an approval or question (this server only). */
  readonly frozen?: FrozenReason | undefined;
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
          <span className="max-w-full min-w-0 font-medium text-sm wrap-anywhere text-foreground">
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
          {props.frozen !== undefined ? (
            <Badge variant="error" size="sm" data-project-frozen={props.frozen}>
              {props.frozen === "approval"
                ? gt`Stopped · needs approval`
                : gt`Stopped · needs your answer`}
            </Badge>
          ) : null}
          {project.watches > 0 ? (
            <span className="font-mono text-muted-foreground text-xs tabular-nums">
              {gt`${plural({ count: project.watches }, { one: part`${{ count: project.watches }} watch`, other: part`${{ count: project.watches }} watches` })}`}
            </span>
          ) : null}
        </div>
        {props.canSendToConversation ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-expanded={expanded}
            aria-label={gt`Actions for ${{ title: project.title }}`}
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
                ["steer", gt`Steer`],
                ["close", gt`Close`],
                ["park", gt`Park`],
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
                  action === "steer" ? gt`Instruction for this project` : gt`Note (optional)`
                }
                aria-label={
                  action === "steer"
                    ? gt`Instruction for ${{ title: project.title }}`
                    : gt`Note for ${{ title: project.title }}`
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

function ticketActivityOf(
  ticket: TrackerDomainPulseTicket,
  sweepActive: boolean,
): TrackerTicketActivity | null {
  if (ticket.activity !== undefined) return ticket.activity;
  // A blocked ticket is neither being worked nor waiting for an owner; its status says it all.
  if (ticket.status === "blocked") return null;
  if (ticket.status === "claimed") return "verifying";
  if (ticket.status === "owned") return "unknown";
  return sweepActive ? "triaging" : "unassigned";
}

function ticketActivityBadge(
  activity: TrackerTicketActivity,
  gt: ReturnType<typeof useGT>,
): { readonly label: string; readonly variant: "info" | "warning" | "secondary" | "outline" } {
  switch (activity) {
    case "working":
      return { label: gt`Being worked now`, variant: "info" };
    case "triaging":
      return { label: gt`Triage running`, variant: "info" };
    case "queued":
      return { label: gt`Assigned · not running now`, variant: "warning" };
    case "verifying":
      return { label: gt`Fix ready · verifying`, variant: "secondary" };
    case "unassigned":
      return { label: gt`Unassigned · nobody on it`, variant: "warning" };
    case "unknown":
      return { label: gt`Assigned · activity unknown`, variant: "outline" };
  }
}

/**
 * Plain words for a Tracker ticket status, with a one-line tooltip: Eric never has to know
 * what "claimed" means.
 */
function ticketStatusWords(
  status: string,
  sweepActive: boolean,
  gt: ReturnType<typeof useGT>,
): {
  readonly label: string;
  readonly hint: string;
  readonly variant: "info" | "warning" | "error" | "outline";
} {
  switch (status) {
    case "open":
      return sweepActive
        ? {
            label: gt`Triaging`,
            hint: gt`The orchestrator is reading it now to pick an owner.`,
            variant: "info",
          }
        : {
            label: gt`Needs triage`,
            hint: gt`Filed, not yet given an owner. The next orchestrator sweep picks it up.`,
            variant: "warning",
          };
    case "owned":
      return {
        label: gt`In progress`,
        hint: gt`A project is assigned to this ticket.`,
        variant: "outline",
      };
    case "claimed":
      return {
        label: gt`Fix ready · verifying`,
        hint: gt`The fix has shipped; it waits for an independent check before it closes.`,
        variant: "info",
      };
    case "reopened":
      return {
        label: gt`Needs retry`,
        hint: gt`A fix was tried and the check still failed; it needs another owner.`,
        variant: "warning",
      };
    case "blocked":
      return {
        label: gt`Blocked`,
        hint: gt`Work on it cannot continue until something else is cleared.`,
        variant: "warning",
      };
    case "stalled":
      return {
        label: gt`Stuck`,
        hint: gt`Its owner stopped making progress; it needs attention.`,
        variant: "error",
      };
    default:
      return { label: status, hint: status, variant: "outline" };
  }
}

const TICKET_ACTIVITY_ORDER: ReadonlyArray<TrackerTicketActivity> = [
  "working",
  "triaging",
  "queued",
  "unknown",
  "verifying",
  "unassigned",
];

function countTicketActivity(
  tickets: ReadonlyArray<TrackerDomainPulseTicket>,
  sweepActive: boolean,
): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const ticket of tickets) {
    const activity = ticketActivityOf(ticket, sweepActive);
    if (activity !== null) counts[activity] = (counts[activity] ?? 0) + 1;
  }
  return counts;
}
type TicketStatusFilter = "open" | "owned" | "claimed" | "blocked";
const TICKET_STATUS_FILTERS: ReadonlyArray<TicketStatusFilter> = [
  "open",
  "owned",
  "claimed",
  "blocked",
];
type TicketGroupId = "triage" | "in-progress" | "ready-to-verify" | "blocked";

function isTriageStatus(status: string): boolean {
  return status === "open" || status === "reopened" || status === "stalled";
}

function ticketGroupOf(status: string): TicketGroupId {
  if (status === "owned") return "in-progress";
  if (status === "claimed") return "ready-to-verify";
  if (status === "blocked") return "blocked";
  return "triage";
}

function ticketStatusOrder(status: string): number {
  switch (status) {
    case "stalled":
      return 0;
    case "reopened":
      return 1;
    case "open":
      return 2;
    case "owned":
      return 3;
    case "claimed":
      return 4;
    default:
      return 5;
  }
}

function ticketMatchesSearch(ticket: TrackerDomainPulseTicket, needle: string): boolean {
  if (needle === "") return true;
  const haystacks = [
    ticket.id,
    ticket.title,
    ticket.status,
    ticket.owner ?? "",
    ticket.host ?? "",
    ticket.anchor ?? "",
    ticket.kind ?? "",
  ];
  return haystacks.some((value) => value.toLowerCase().includes(needle));
}

function DomainTicketList(props: {
  readonly environmentId: EnvironmentId;
  readonly domainId: string;
  readonly domainLabel: string;
  readonly fallbackHubUrl: string;
  readonly tickets: ReadonlyArray<TrackerDomainPulseTicket>;
  readonly ticketCounts: TrackerDomainPulseTicketCounts | undefined;
  readonly activityCounts: Readonly<Record<string, number>> | undefined;
  readonly totalCount: number;
  readonly truncated: boolean;
  readonly unavailable: boolean;
  readonly sweepActive: boolean;
  readonly sweepState: "queued" | "running" | undefined;
  readonly sweepOutcome: TrackerDomainPulseSweepOutcome | undefined;
  readonly investigating: boolean;
  readonly canInvestigate: boolean;
  readonly investigateNotice: string | null;
  readonly onInvestigateTickets: () => Promise<void>;
  readonly onAskOrchestrator?: ((message: string) => Promise<void>) | undefined;
}) {
  const gt = useGT();
  const [askingId, setAskingId] = useState<string | null>(null);
  const [activeStatuses, setActiveStatuses] = useState<ReadonlySet<TicketStatusFilter>>(
    () => new Set(TICKET_STATUS_FILTERS),
  );
  const [urgentOnly, setUrgentOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [hostFilter, setHostFilter] = useState<string>("all");

  const sorted = [...props.tickets].sort(
    (a, b) =>
      Number(Boolean(b.urgent)) - Number(Boolean(a.urgent)) ||
      ticketStatusOrder(a.status) - ticketStatusOrder(b.status) ||
      a.id.localeCompare(b.id),
  );

  const openTriageCount =
    props.ticketCounts !== undefined
      ? props.ticketCounts.open +
        (props.ticketCounts.reopened ?? 0) +
        (props.ticketCounts.stalled ?? 0)
      : sorted.filter((ticket) => isTriageStatus(ticket.status)).length;
  const ownedCount =
    props.ticketCounts?.owned ?? sorted.filter((ticket) => ticket.status === "owned").length;
  const claimedCount =
    props.ticketCounts?.claimed ?? sorted.filter((ticket) => ticket.status === "claimed").length;
  const blockedCount =
    props.ticketCounts?.blocked ?? sorted.filter((ticket) => ticket.status === "blocked").length;
  const urgentCount =
    props.ticketCounts?.urgent ?? sorted.filter((ticket) => ticket.urgent === true).length;

  const distinctHosts = [
    ...new Set(
      sorted
        .map((ticket) => ticket.host)
        .filter((host): host is string => host !== undefined && host !== ""),
    ),
  ].sort((a, b) => a.localeCompare(b));
  const activeHostFilter =
    hostFilter !== "all" && distinctHosts.includes(hostFilter) ? hostFilter : "all";
  const normalizedQuery = query.trim().toLowerCase();
  const hasActiveFilters =
    activeStatuses.size < TICKET_STATUS_FILTERS.length ||
    urgentOnly ||
    normalizedQuery !== "" ||
    activeHostFilter !== "all";

  const filtered = sorted.filter((ticket) => {
    const statusOk =
      (isTriageStatus(ticket.status) && activeStatuses.has("open")) ||
      (ticket.status === "owned" && activeStatuses.has("owned")) ||
      (ticket.status === "claimed" && activeStatuses.has("claimed")) ||
      (ticket.status === "blocked" && activeStatuses.has("blocked"));
    return (
      statusOk &&
      (!urgentOnly || ticket.urgent === true) &&
      (activeHostFilter === "all" || ticket.host === activeHostFilter) &&
      ticketMatchesSearch(ticket, normalizedQuery)
    );
  });

  const groups: ReadonlyArray<{
    readonly id: TicketGroupId;
    readonly title: string;
    readonly tickets: ReadonlyArray<TrackerDomainPulseTicket>;
  }> = [
    {
      id: "blocked" as const,
      title: gt`Blocked`,
      tickets: filtered.filter((ticket) => ticketGroupOf(ticket.status) === "blocked"),
    },
    {
      id: "triage" as const,
      title: gt`Needs triage`,
      tickets: filtered.filter((ticket) => ticketGroupOf(ticket.status) === "triage"),
    },
    {
      id: "in-progress" as const,
      title: gt`In progress`,
      tickets: filtered.filter((ticket) => ticketGroupOf(ticket.status) === "in-progress"),
    },
    {
      id: "ready-to-verify" as const,
      title: gt`Fix ready · verifying`,
      tickets: filtered.filter((ticket) => ticketGroupOf(ticket.status) === "ready-to-verify"),
    },
  ].filter((group) => group.tickets.length > 0);

  const toggleTicketPill = (id: string) => {
    if (id === "urgent") {
      setUrgentOnly((current) => !current);
      return;
    }
    const statusId = id as TicketStatusFilter;
    setActiveStatuses((current) => {
      const next = new Set(current);
      if (next.has(statusId)) next.delete(statusId);
      else next.add(statusId);
      return next;
    });
  };

  const clearFilters = () => {
    setActiveStatuses(new Set(TICKET_STATUS_FILTERS));
    setUrgentOnly(false);
    setQuery("");
    setHostFilter("all");
  };

  const askAbout = async (ticket: TrackerDomainPulseTicket) => {
    if (!props.onAskOrchestrator) return;
    setAskingId(ticket.id);
    try {
      await props.onAskOrchestrator(
        `Give me a concise status update on ticket ${ticket.id} (${ticket.title}): what is broken, who owns it now, and what happens next?`,
      );
      toastManager.add({
        type: "success",
        title: gt`Asked orchestrator about ${{ id: ticket.id }}`,
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not send ticket question`,
        description: errorText(error),
      });
    }
    setAskingId(null);
  };

  if (props.unavailable) {
    return (
      <p className="text-destructive-foreground text-sm" role="alert">
        <T>Could not load domain tickets from Tracker.</T>
      </p>
    );
  }

  const isRunning = props.investigating || props.sweepActive;
  const hasBlocker = blockedCount > 0;
  const investigateDisabled =
    isRunning || (openTriageCount === 0 && !hasBlocker) || !props.canInvestigate;

  const ticketPills: ReadonlyArray<TogglePillOption> = [
    {
      id: "open",
      label: gt`Needs triage`,
      count: openTriageCount,
      active: activeStatuses.has("open"),
    },
    {
      id: "owned",
      label: gt`In progress`,
      count: ownedCount,
      active: activeStatuses.has("owned"),
    },
    {
      id: "claimed",
      label: gt`Fix ready`,
      count: claimedCount,
      active: activeStatuses.has("claimed"),
    },
    {
      id: "blocked",
      label: gt`Blocked`,
      count: blockedCount,
      active: activeStatuses.has("blocked"),
    },
    { id: "urgent", label: gt`Urgent`, count: urgentCount, active: urgentOnly },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-3" data-domain-tickets="true">
      <div className="flex min-w-0 flex-col gap-2" data-tickets-toolbar="true">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            size="sm"
            variant={openTriageCount > 0 && !isRunning ? "default" : "outline"}
            disabled={investigateDisabled}
            data-investigate-tickets="true"
            onClick={() => void props.onInvestigateTickets()}
          >
            {isRunning ? <ClockIcon aria-hidden /> : <PlayIcon aria-hidden />}
            {isRunning
              ? gt`Investigating…`
              : openTriageCount > 0
                ? gt`Investigate tickets (${{ count: openTriageCount }})`
                : gt`Investigate tickets`}
          </Button>
          {openTriageCount === 0 && (hasBlocker || sorted.length > 0) ? (
            <span className="text-muted-foreground text-xs">
              {hasBlocker ? <T>No tickets to assign</T> : <T>All active tickets assigned</T>}
            </span>
          ) : null}
        </div>

        {sorted.length > 0 ? (
          <TicketActivityRibbon
            sweepActive={props.sweepActive}
            sweepState={props.sweepState}
            activityCounts={props.activityCounts}
          />
        ) : null}

        {props.sweepActive ? (
          <p
            role="status"
            data-tickets-sweep-status="active"
            className="text-xs leading-relaxed wrap-anywhere text-foreground"
          >
            {gt`Sweep active on ${{ domain: props.domainLabel }} orchestrator. Ticket updates appear automatically.`}
          </p>
        ) : props.investigateNotice !== null ? (
          <p
            role="status"
            data-tickets-sweep-status="notice"
            className="text-xs leading-relaxed wrap-anywhere text-foreground"
          >
            {props.investigateNotice}
          </p>
        ) : props.sweepOutcome !== undefined ? (
          <p
            role="status"
            data-tickets-sweep-status={props.sweepOutcome.status}
            className={cn(
              "text-xs leading-relaxed wrap-anywhere",
              props.sweepOutcome.status === "failed"
                ? "text-destructive-foreground"
                : "text-muted-foreground",
            )}
          >
            {(() => {
              const outcome = props.sweepOutcome;
              const parsed = Date.parse(outcome.at);
              const when = Number.isNaN(parsed)
                ? outcome.at
                : new Date(parsed).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
              const reason = outcome.reason?.trim() ?? "";
              // What the sweep left behind, from the hub's tally when it sends one.
              const stillOpen = outcome.open ?? openTriageCount;
              const tally =
                outcome.assigned !== undefined
                  ? gt`${{ assigned: outcome.assigned }} assigned · ${plural({ open: stillOpen }, { one: part`${{ open: stillOpen }} still open`, other: part`${{ open: stillOpen }} still open` })}`
                  : stillOpen > 0
                    ? gt`${plural({ count: stillOpen }, { one: part`${{ count: stillOpen }} ticket still open`, other: part`${{ count: stillOpen }} tickets still open` })}`
                    : null;
              if (outcome.status === "completed") {
                return [gt`Last sweep completed ${{ when }}`, tally, reason || null]
                  .filter((part): part is string => part !== null)
                  .join(" · ");
              }
              if (outcome.status === "failed") {
                return reason !== ""
                  ? gt`Last sweep failed ${{ when }} · ${{ reason }}`
                  : gt`Last sweep failed ${{ when }}`;
              }
              return [
                gt`Sweep wake delivered ${{ when }} · waiting for completion`,
                outcome.assigned !== undefined ? tally : null,
              ]
                .filter((part): part is string => part !== null)
                .join(" · ");
            })()}
          </p>
        ) : null}
      </div>

      {sorted.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <T>No active tickets in this domain.</T>
        </p>
      ) : (
        <>
          <div className="flex min-w-0 flex-col gap-2" data-ticket-filters="true">
            <TogglePillBar
              ariaLabel={gt`Filter tickets by status`}
              dataAttr="data-ticket-filter"
              options={ticketPills}
              onToggle={toggleTicketPill}
            />

            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                placeholder={gt`Filter tickets…`}
                aria-label={gt`Search tickets`}
                data-ticket-search="true"
                className="h-11 min-w-0 flex-1 border border-input bg-background px-2.5 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring sm:h-8 sm:text-sm"
              />
              {distinctHosts.length > 1 ? (
                <select
                  aria-label={gt`Filter by host`}
                  data-ticket-host-filter="true"
                  value={activeHostFilter}
                  onChange={(event) => setHostFilter(event.currentTarget.value)}
                  className="h-11 min-w-0 max-w-full border border-input bg-background px-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:h-8 sm:text-xs"
                >
                  <option value="all">{gt`All hosts`}</option>
                  {distinctHosts.map((host) => (
                    <option key={host} value={host}>
                      {host}
                    </option>
                  ))}
                </select>
              ) : null}
              {hasActiveFilters ? (
                <Button type="button" size="xs" variant="ghost" onClick={clearFilters}>
                  <T>Clear filters</T>
                </Button>
              ) : null}
            </div>
          </div>

          {groups.length === 0 ? (
            <div className="flex min-w-0 flex-col gap-2 border border-border bg-card p-3 text-sm text-muted-foreground">
              <p>
                <T>No tickets match the current filter.</T>
              </p>
              {props.truncated ? (
                <p className="text-xs leading-relaxed">
                  {gt`Showing top ${{ shown: sorted.length }} of ${{ total: props.totalCount }} active tickets. Matching tickets may be outside this window.`}{" "}
                  <a
                    href={props.fallbackHubUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-foreground underline underline-offset-4"
                  >
                    <T>Open in Hub</T>
                    <ArrowUpRightIcon className="size-3" aria-hidden />
                  </a>
                </p>
              ) : null}
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-3">
              {groups.map((group) => (
                <section
                  key={group.id}
                  data-ticket-group={group.id}
                  className="flex min-w-0 flex-col gap-2"
                >
                  <div className="flex min-w-0 items-baseline justify-between gap-2 border-b border-border pb-1">
                    <h4 className="font-serif text-base wrap-anywhere text-foreground">
                      {group.title}
                    </h4>
                    <span className="shrink-0 font-mono text-sm tabular-nums text-foreground">
                      {group.tickets.length}
                    </span>
                  </div>

                  <ul className="flex min-w-0 flex-col gap-2">
                    {group.tickets.map((ticket) => (
                      <li
                        key={ticket.id}
                        data-ticket-id={ticket.id}
                        className="flex min-w-0 flex-col gap-1.5 border border-border bg-card p-3"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="w-full text-base font-medium leading-snug wrap-anywhere text-foreground">
                            {ticket.title}
                          </span>
                          <span className="font-mono text-xs text-muted-foreground">
                            {ticket.id}
                          </span>
                          {(() => {
                            const activity = ticketActivityOf(ticket, props.sweepActive);
                            if (activity === null) return null;
                            const badge = ticketActivityBadge(activity, gt);
                            return (
                              <Badge
                                variant={badge.variant}
                                size="sm"
                                data-ticket-activity={activity}
                              >
                                {badge.label}
                              </Badge>
                            );
                          })()}
                          {(() => {
                            const words = ticketStatusWords(ticket.status, props.sweepActive, gt);
                            return (
                              <Badge
                                variant={words.variant}
                                size="sm"
                                title={words.hint}
                                data-ticket-status={ticket.status}
                              >
                                {words.label}
                              </Badge>
                            );
                          })()}
                          {ticket.urgent ? (
                            <Badge variant="error" size="sm">
                              <T>Urgent</T>
                            </Badge>
                          ) : null}
                          {ticket.host !== undefined ? (
                            <span className="min-w-0 font-mono text-xs wrap-anywhere text-muted-foreground">
                              {ticket.host}
                            </span>
                          ) : null}
                        </div>

                        {ticket.ownerSummary !== undefined ? (
                          <p className="min-w-0 text-xs leading-relaxed wrap-anywhere text-foreground">
                            {ticket.owner?.startsWith("delegate:")
                              ? ticket.ownerSummary
                              : gt`Owner says: ${{ summary: ticket.ownerSummary }}`}
                          </p>
                        ) : null}

                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          {ticket.owner !== undefined ? (
                            ticket.ownerLink !== undefined ? (
                              <span className="min-w-0 max-w-full">
                                <UnifiedProjectTitle
                                  environmentId={props.environmentId}
                                  title={ticket.owner}
                                  link={ticket.ownerLink}
                                  hubProject={ticket.owner}
                                />
                              </span>
                            ) : (
                              <span className="min-w-0 font-mono wrap-anywhere">
                                {ticket.owner}
                              </span>
                            )
                          ) : (
                            <span>
                              <T>Unassigned</T>
                            </span>
                          )}
                          {ticket.updatedAt !== undefined ? (
                            <span className="shrink-0">
                              {formatMonthDayTime(ticket.updatedAt) || ticket.updatedAt}
                            </span>
                          ) : null}
                        </div>

                        <details
                          name={`ticket-drilldown-${props.domainId}`}
                          className="min-w-0 text-xs text-muted-foreground"
                          data-ticket-drilldown="true"
                        >
                          <summary className="flex min-h-11 cursor-pointer select-none items-center py-1 text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:min-h-6">
                            <T>Inspect ticket</T>
                          </summary>
                          <div className="mt-1.5 flex min-w-0 flex-col gap-1.5 leading-relaxed">
                            {ticket.anchor !== undefined ? (
                              <div className="min-w-0">
                                <span className="font-mono text-foreground">
                                  <T>Affected:</T>{" "}
                                </span>
                                <span className="wrap-anywhere">{ticket.anchor}</span>
                              </div>
                            ) : null}
                            {ticket.check !== undefined ? (
                              <div className="min-w-0">
                                <span className="font-mono text-foreground">
                                  <T>Pass check:</T>{" "}
                                </span>
                                <span className="wrap-anywhere">{ticket.check}</span>
                              </div>
                            ) : null}
                            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                              {ticket.revision !== undefined ? (
                                <span className="font-mono">
                                  <T>
                                    Rev <Var>{ticket.revision.slice(0, 7)}</Var>
                                  </T>
                                </span>
                              ) : null}
                              {ticket.attempts !== undefined && ticket.attempts > 0 ? (
                                <span className="font-mono">
                                  {gt`${plural({ count: ticket.attempts }, { one: part`${{ count: ticket.attempts }} attempt`, other: part`${{ count: ticket.attempts }} attempts` })}`}
                                </span>
                              ) : null}
                              <TrackerLink
                                href={ticket.url ?? props.fallbackHubUrl}
                                className="inline-flex items-center gap-1 text-foreground underline underline-offset-4"
                              >
                                <T>Open in Hub</T>
                                <ArrowUpRightIcon className="size-3" aria-hidden />
                              </TrackerLink>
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
                                  {askingId === ticket.id ? (
                                    <T>Asking…</T>
                                  ) : (
                                    <T>Ask orchestrator</T>
                                  )}
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        </details>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}

          {props.truncated && groups.length > 0 ? (
            <p className="text-muted-foreground text-xs leading-relaxed">
              {gt`Showing top ${{ shown: sorted.length }} of ${{ total: props.totalCount }} active tickets.`}{" "}
              <a
                href={props.fallbackHubUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-foreground underline underline-offset-4"
              >
                <T>Open in Hub</T>
                <ArrowUpRightIcon className="size-3" aria-hidden />
              </a>
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function TicketActivityRibbon(props: {
  readonly sweepActive: boolean;
  readonly sweepState: "queued" | "running" | undefined;
  readonly activityCounts: Readonly<Record<string, number>> | undefined;
}) {
  const gt = useGT();
  const activities = TICKET_ACTIVITY_ORDER.filter(
    (activity) => (props.activityCounts?.[activity] ?? 0) > 0,
  );
  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 border border-border bg-card p-2.5"
      data-ticket-activity-ribbon="true"
    >
      <p className="text-xs font-medium text-foreground">
        {props.sweepState === "queued"
          ? gt`Orchestrator triage: queued, starting soon`
          : props.sweepActive
            ? gt`Orchestrator triage: running now`
            : gt`Orchestrator triage: not running`}
      </p>
      {activities.length > 0 ? (
        <ul className="flex min-w-0 flex-wrap gap-1.5">
          {activities.map((activity) => {
            const badge = ticketActivityBadge(activity, gt);
            return (
              <li key={activity} data-ticket-activity-count={activity}>
                <Badge variant={badge.variant} size="sm">
                  <span className="font-mono tabular-nums">{props.activityCounts?.[activity]}</span>{" "}
                  {badge.label}
                </Badge>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

interface FrozenThread {
  readonly threadId: string;
  readonly title: string;
  readonly link: string | undefined;
  readonly project: string | undefined;
  readonly reason: FrozenReason;
}

/** Domain conversations on this server stopped on an approval or a question nobody answered. */
function useFrozenDomainThreads(
  threads: ReadonlyMap<string, DomainThread>,
): ReadonlyArray<FrozenThread> {
  const shells = useThreadShells();
  if (!Array.isArray(shells)) return [];
  const frozen: Array<FrozenThread> = [];
  for (const shell of shells as ReadonlyArray<EnvironmentThreadShell>) {
    const thread = threads.get(shell.id);
    if (thread === undefined) continue;
    const reason = frozenReason(shell);
    if (reason === null) continue;
    frozen.push({
      threadId: shell.id,
      title: thread.title,
      link: thread.link,
      project: thread.project,
      reason,
    });
  }
  return frozen;
}

function FrozenThreadsAlert(props: {
  readonly environmentId: EnvironmentId;
  readonly threads: ReadonlyArray<FrozenThread>;
}) {
  const gt = useGT();
  if (props.threads.length === 0) return null;
  return (
    <section
      role="alert"
      data-pulse-frozen="true"
      className="flex min-w-0 flex-col gap-1.5 border border-destructive/40 bg-destructive/8 p-2.5"
    >
      <p className="text-sm font-semibold text-destructive-foreground">
        {gt`${plural({ count: props.threads.length }, { one: part`${{ count: props.threads.length }} conversation is stopped until you answer it`, other: part`${{ count: props.threads.length }} conversations are stopped until you answer them` })}`}
      </p>
      <ul className="flex min-w-0 flex-col gap-1">
        {props.threads.map((thread) => (
          <li
            key={thread.threadId}
            data-frozen-thread={thread.threadId}
            className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm"
          >
            <Badge variant="error" size="sm">
              {thread.reason === "approval" ? gt`Needs approval` : gt`Needs your answer`}
            </Badge>
            <UnifiedProjectTitle
              environmentId={props.environmentId}
              title={thread.title}
              link={thread.link}
              hubProject={thread.project}
            />
          </li>
        ))}
      </ul>
    </section>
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
  const investigateTickets = useAtomCommand(serverEnvironment.trackerInvestigateTickets, {
    reportFailure: false,
  });
  const canInvestigateTickets = useAtomValue(
    serverEnvironment.trackerInvestigateTickets.permissionAtom(props.environmentId),
  );
  // The value being saved; null once the hub answered, so a failure shows the prior state.
  const [pendingTrainAutoStart, setPendingTrainAutoStart] = useState<boolean | null>(null);
  const [investigatingTickets, setInvestigatingTickets] = useState(false);
  const [queuedAtFetch, setQueuedAtFetch] = useState<string | null>(null);
  const [investigateNotice, setInvestigateNotice] = useState<{
    readonly text: string;
    readonly queuedAtFetch: string | null;
    // A reply describes the moment of the click; a newer sweep outcome supersedes it.
    readonly outcomeAt: string | null;
  } | null>(null);

  // Hold the freshest write response until the 5-second poll catches up.
  const [freshPulse, setFreshPulse] = useState<TrackerDomainPulse | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [openReplyReview, setOpenReplyReview] = useState<TrackerDomainPulseDecision | null>(null);
  const [showAllMoved, setShowAllMoved] = useState(false);
  const [sentWaits, setSentWaits] = useState<Readonly<Record<string, string>>>({});
  const [sentProjects, setSentProjects] = useState<Readonly<Record<string, string>>>({});
  const [decidedReleases, setDecidedReleases] = useState<
    Readonly<Record<string, ReleaseDecisionOutcome>>
  >({});
  const [hiddenPulseSections, setHiddenPulseSections] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [activeProjectPills, setActiveProjectPills] = useState<ReadonlySet<string>>(
    () => new Set(["waiting-on-eric", "blocked", "running", "pr-watch", "hold"]),
  );
  const togglePulseSection = (id: string) => {
    setHiddenPulseSections((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleProjectPill = (id: string) => {
    setActiveProjectPills((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const pulse =
    freshPulse !== null &&
    freshPulse.domain === props.domainId &&
    (polled.value === null || freshPulse.fetchedAt >= polled.value.fetchedAt)
      ? freshPulse
      : polled.value;
  const timerThreads = domainTimerThreads(pulse, gt`${{ domain: props.domainLabel }} orchestrator`);
  const domainTimers = useDomainTimers(props.environmentId, timerThreads);
  const frozenThreads = useFrozenDomainThreads(timerThreads);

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
        <div className="flex items-center justify-between gap-2">
          {refreshButton}
          {props.headerMenu}
        </div>
        {polled.loading ? <Skeleton className="h-64 w-full" /> : null}
        {props.headerMenu === undefined ? props.agentActions : null}
        {props.headerMenu === undefined && props.actions ? (
          <div className="flex flex-wrap gap-2">{props.actions}</div>
        ) : null}
      </div>
    );
  }

  const { digest } = pulse;
  const reviewMissing =
    openReplyReview && !digest.decisions.some((decision) => decision.key === openReplyReview.key);
  const visibleDecisions = reviewMissing
    ? [...digest.decisions, openReplyReview]
    : digest.decisions;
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
  const domainHubUrl = `${TRACKER_PUBLIC_URL}/d/${encodeURIComponent(props.domainId)}`;
  const activeTickets = pulse.tickets ?? [];
  const totalTickets = pulse.ticketCounts?.total ?? activeTickets.length;
  const activityCounts =
    pulse.ticketCounts?.activity ??
    (pulse.ticketsTruncated || pulse.ticketsUnavailable
      ? undefined
      : countTicketActivity(activeTickets, pulse.sweepActive === true));
  const liveTickets = (activityCounts?.working ?? 0) + (activityCounts?.triaging ?? 0);
  const unownedTickets = activityCounts?.unassigned ?? 0;

  const permissionGrants = pulse.permissionGrants ?? [];
  const pendingPermissionsCount = permissionGrants.filter(
    (grant) => grant.status === "pending",
  ).length;
  const pendingReleases = (pulse.pendingReleases ?? []).filter(
    (release) => release.status === "pending",
  );
  const pulseCount =
    pendingPermissionsCount +
    pendingReleases.length +
    digest.decisions.length +
    ericWaits.length +
    frozenThreads.length;
  const frozenByProject = new Map(
    frozenThreads.flatMap((thread) =>
      thread.project === undefined ? [] : [[thread.project, thread.reason] as const],
    ),
  );
  const tier3Count = externalWaits.length + digest.watching.length + pulse.held.length;
  const tier4Count = digest.moved.length + acknowledgedWaits.length;
  const timers = domainTimers.tasks;
  const holdTotals = holdCounts(pulse.holds, {
    pendingReleases: pendingReleases.length,
    timers: timers.length,
  });
  const holdsCount = holdTotals.trains + holdTotals.pr + holdTotals.soaks + holdTotals.deps;
  const shippingHolds = (pulse.holds?.trains ?? []).reduce(
    (sum, train) => sum + train.items.filter((item) => item.state === "in-flight").length,
    0,
  );
  const overdueHolds = (pulse.holds?.soaks ?? []).filter((soak) => soak.severity === "red").length;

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
        title: gt`Could not save your answer`,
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
            title: gt`Your answer was saved, but notifying the agent failed`,
            description: saved.handoffError,
          });
          return true;
        }
      }
      toastManager.add({
        type: "success",
        title: gt`Saved answer for ${{ title: decision.title }}`,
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
        title: action === "acknowledge" ? gt`Acknowledged wait` : gt`Unacknowledged wait`,
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title:
          action === "acknowledge"
            ? gt`Could not acknowledge wait`
            : gt`Could not unacknowledge wait`,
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
        title: autoStart ? gt`Automatic trains on` : gt`Automatic trains off`,
      });
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not change automatic trains`,
        description: errorText(squashAtomCommandFailure(result)),
      });
    }
  };

  const handleInvestigateTickets = async () => {
    const fetchBefore = pulse.fetchedAt;
    const outcomeAt = pulse.sweepOutcome?.at ?? null;
    setInvestigatingTickets(true);
    setInvestigateNotice(null);
    const result = await investigateTickets({
      environmentId: props.environmentId,
      input: { domain: props.domainId },
    });
    setInvestigatingTickets(false);
    if (result._tag === "Success") {
      const { state, reason, openCount } = result.value;
      polled.refresh();
      if (state === "queued") {
        setQueuedAtFetch(fetchBefore);
        // The hub queues a sweep with nothing open only to review blockers.
        const message =
          openCount === 0
            ? gt`Started blocker review on ${{ domain: props.domainLabel }}. No tickets to assign.`
            : gt`Started ticket investigation on ${{ domain: props.domainLabel }} (${plural({ count: openCount }, { one: part`${{ count: openCount }} open ticket`, other: part`${{ count: openCount }} open tickets` })}).`;
        setInvestigateNotice({ text: message, queuedAtFetch: fetchBefore, outcomeAt });
        toastManager.add({
          type: "success",
          title: gt`Ticket investigation started`,
          description: message,
        });
      } else if (state === "alreadyRunning") {
        const message = gt`${{ domain: props.domainLabel }} orchestrator is already running a sweep.`;
        setInvestigateNotice({ text: message, queuedAtFetch: null, outcomeAt });
        toastManager.add({
          type: "info",
          title: gt`Sweep already running`,
          description: message,
        });
      } else if (state === "noOpenTickets") {
        const message = gt`No unassigned tickets to investigate in ${{ domain: props.domainLabel }}.`;
        setInvestigateNotice({ text: message, queuedAtFetch: null, outcomeAt });
        toastManager.add({ type: "info", title: gt`No open tickets`, description: message });
      } else if (state === "coolingDown") {
        const message = gt`A sweep was just delivered to ${{ domain: props.domainLabel }}. Wait a moment before triggering again.`;
        setInvestigateNotice({ text: message, queuedAtFetch: null, outcomeAt });
        toastManager.add({
          type: "info",
          title: gt`Sweep recently delivered`,
          description: message,
        });
      } else {
        const message = reason
          ? gt`Could not start ticket investigation (${{ reason }}).`
          : gt`Could not start ticket investigation.`;
        setInvestigateNotice({ text: message, queuedAtFetch: null, outcomeAt });
        toastManager.add({
          type: "warning",
          title: gt`Ticket investigation deferred`,
          description: message,
        });
      }
    } else if (!isAtomCommandInterrupted(result)) {
      const detail = errorText(squashAtomCommandFailure(result));
      setInvestigateNotice({ text: detail, queuedAtFetch: null, outcomeAt });
      toastManager.add({
        type: "error",
        title: gt`Could not start ticket investigation`,
        description: detail,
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
        title: gt`Orchestrator moved to another conversation`,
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
      const label = action === "done" ? gt`Sent: Accept` : gt`Sent: Reply`;
      setSentWaits((current) => ({ ...current, [waitReceiptKey(wait)]: label }));
      toastManager.add({ type: "success", title: label });
      return true;
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not send wait response`,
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
        title: gt`Orchestrator moved to another conversation`,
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
          ? gt`Sent: Steer`
          : action === "close"
            ? gt`Sent: Close`
            : gt`Sent: Park`;
      setSentProjects((current) => ({ ...current, [project.project]: label }));
      toastManager.add({ type: "success", title: label });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not send project action`,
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
              <Popover>
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      data-standing-badge="true"
                      className="inline-flex min-h-8 items-center focus-visible:outline-2 focus-visible:outline-ring sm:min-h-6"
                    />
                  }
                >
                  <Badge variant="outline" size="sm">
                    <T>Standing</T>
                  </Badge>
                </PopoverTrigger>
                <PopoverPopup align="start" width="sm" padding="compact">
                  <p className="text-xs leading-relaxed text-foreground">{props.standingReason}</p>
                </PopoverPopup>
              </Popover>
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
            {gt`${{ count: counts.active }} active`}
          </span>
          <span className="text-foreground">{gt`${{ count: counts.running }} running`}</span>
          {Math.max(counts.waitingOnEric, pendingPermissionsCount > 0 ? 1 : 0) > 0 ? (
            <span className="text-foreground" data-pulse-waiting-count="true">
              {gt`${{ count: Math.max(counts.waitingOnEric, pendingPermissionsCount > 0 ? 1 : 0) }} waiting`}
            </span>
          ) : null}
          {counts.blocked > 0 ? (
            <span className="text-destructive-foreground">
              {gt`${{ count: counts.blocked }} blocked`}
            </span>
          ) : null}
          {counts.prWatch > 0 ? (
            <span className="text-muted-foreground">
              {gt`${{ count: counts.prWatch }} watching`}
            </span>
          ) : null}
        </div>
      </header>

      <Tabs.Root defaultValue="pulse" className="min-w-0">
        <Tabs.List
          aria-label={gt`Domain sections`}
          className="sticky top-0 z-10 grid min-w-0 grid-cols-[repeat(4,minmax(min-content,1fr))] border-b border-border bg-background"
        >
          <Tabs.Tab value="pulse" className={PULSE_TAB_CLASS}>
            <T>Pulse</T>
            <span className="font-mono text-sm tabular-nums">{pulseCount}</span>
          </Tabs.Tab>
          <Tabs.Tab value="tickets" className={PULSE_TAB_CLASS}>
            <T>Tickets</T>
            <span className="font-mono text-sm tabular-nums">{totalTickets}</span>
            {liveTickets > 0 ? (
              <span
                className="font-mono text-xs tabular-nums text-info-foreground"
                data-tab-live="tickets"
              >
                {gt`${{ count: liveTickets }} live`}
              </span>
            ) : null}
            {unownedTickets > 0 ? (
              <span
                className="font-mono text-xs tabular-nums text-warning-foreground"
                data-tab-attention="tickets"
              >
                {gt`${{ count: unownedTickets }} need owner`}
              </span>
            ) : null}
          </Tabs.Tab>
          <Tabs.Tab value="projects" className={PULSE_TAB_CLASS}>
            <T>Projects</T>
            <span className="font-mono text-sm tabular-nums">{counts.active}</span>
            {counts.running > 0 ? (
              <span
                className="font-mono text-xs tabular-nums text-info-foreground"
                data-tab-live="projects"
              >
                {gt`${{ count: counts.running }} live`}
              </span>
            ) : null}
          </Tabs.Tab>
          <Tabs.Tab value="trains" className={PULSE_TAB_CLASS}>
            <T>Trains</T>
            <span className="font-mono text-sm tabular-nums">{holdsCount}</span>
            {overdueHolds > 0 ? (
              <span
                className="font-mono text-xs tabular-nums text-destructive-foreground"
                data-tab-live="trains-overdue"
              >
                {gt`${{ count: overdueHolds }} overdue`}
              </span>
            ) : null}
            {shippingHolds > 0 ? (
              <span
                className="font-mono text-xs tabular-nums text-info-foreground"
                data-tab-live="trains"
              >
                {gt`${{ count: shippingHolds }} live`}
              </span>
            ) : null}
          </Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="pulse" keepMounted className="min-w-0 pt-3">
          {pulseCount === 0 && visibleDecisions.length === 0 && permissionGrants.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              <T>No decisions or waits for you.</T>
            </p>
          ) : (
            <div className="flex min-w-0 flex-col gap-3">
              <TogglePillBar
                ariaLabel={gt`Filter Pulse sections`}
                dataAttr="data-pulse-pill"
                options={[
                  ...(permissionGrants.length > 0
                    ? [
                        {
                          id: "permissions",
                          label: gt`Permissions`,
                          count: permissionGrants.length,
                          active: !hiddenPulseSections.has("permissions"),
                        },
                      ]
                    : []),
                  ...(visibleDecisions.length > 0
                    ? [
                        {
                          id: "decide",
                          label: gt`Decide`,
                          count: digest.decisions.length,
                          active: !hiddenPulseSections.has("decide"),
                        },
                      ]
                    : []),
                  ...(actionableEricWaits.length > 0
                    ? [
                        {
                          id: "by-hand",
                          label: gt`Do by hand`,
                          count: actionableEricWaits.length,
                          active: !hiddenPulseSections.has("by-hand"),
                        },
                      ]
                    : []),
                  ...(noticeEricWaits.length > 0
                    ? [
                        {
                          id: "notes",
                          label: gt`For your information`,
                          count: noticeEricWaits.length,
                          active: !hiddenPulseSections.has("notes"),
                        },
                      ]
                    : []),
                ]}
                onToggle={togglePulseSection}
              />

              <FrozenThreadsAlert environmentId={props.environmentId} threads={frozenThreads} />

              <PendingReleaseApprovalList
                environmentId={props.environmentId}
                releases={pendingReleases}
                decided={decidedReleases}
                onDecided={handleReleaseDecided}
              />

              {permissionGrants.length > 0 && !hiddenPulseSections.has("permissions") ? (
                <SectionGroup
                  tierId="permissions"
                  section="permissions"
                  title={gt`Permissions`}
                  count={permissionGrants.length}
                >
                  <ol className="flex min-w-0 flex-col gap-2">
                    {permissionGrants.map((grant) => (
                      <li key={grant.id} className="min-w-0 list-none">
                        <PermissionGrantCard
                          environmentId={props.environmentId}
                          grant={grant}
                          pollOnMount={false}
                          onDecided={() => {
                            setFreshPulse(null);
                            polled.refresh();
                          }}
                        />
                      </li>
                    ))}
                  </ol>
                </SectionGroup>
              ) : null}

              {visibleDecisions.length > 0 && !hiddenPulseSections.has("decide") ? (
                <SectionGroup
                  tierId="decide"
                  section="decide"
                  title={gt`Decide`}
                  count={digest.decisions.length}
                >
                  <ol className="flex min-w-0 flex-col gap-3">
                    {visibleDecisions.map((decision) => (
                      <li key={decision.key} className="list-none border-l-2 border-info">
                        {decision.replyReview !== undefined && decision.replyReview !== null ? (
                          <ReplyReviewDialog
                            environmentId={props.environmentId}
                            decision={decision}
                            disabled={!canAnswerCard}
                            onOpenChange={(open) => setOpenReplyReview(open ? decision : null)}
                            onSaved={() => {
                              setFreshPulse(null);
                              polled.refresh();
                            }}
                          />
                        ) : (
                          <>
                            <UnifiedDecisionCard
                              projectId={decision.project}
                              cardKey={decision.key}
                              idBadge={gt`${{ id: decision.cardId }} · ${{
                                kind:
                                  cardKindWord(decision.kind) === "Question"
                                    ? gt({ context: "kind of Pulse card" })`Question`
                                    : gt({ context: "kind of Pulse card" })`Decision`,
                              }}`}
                              brief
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
                            {canSendToConversation && canAnswerCard ? (
                              <ReviewRequest
                                key={JSON.stringify([
                                  decision.key,
                                  decision.version,
                                  pulse.cardHashes?.[decision.key],
                                ])}
                                cardKey={decision.key}
                                version={decision.version}
                                hash={pulse.cardHashes?.[decision.key]}
                                disabled={busyKey !== null}
                                send={async (message) => {
                                  if (
                                    !props.onSendToConversation ||
                                    !(await verifyLiveOrchestratorOwner())
                                  )
                                    throw new Error("Owner unavailable");
                                  await props.onSendToConversation(message);
                                }}
                              />
                            ) : null}
                          </>
                        )}
                      </li>
                    ))}
                  </ol>
                </SectionGroup>
              ) : null}

              {actionableEricWaits.length > 0 && !hiddenPulseSections.has("by-hand") ? (
                <SectionGroup
                  tierId="by-hand"
                  section="by-hand"
                  title={gt`Do by hand`}
                  count={actionableEricWaits.length}
                >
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
                </SectionGroup>
              ) : null}

              {noticeEricWaits.length > 0 && !hiddenPulseSections.has("notes") ? (
                <SectionGroup
                  tierId="notes"
                  section="notes"
                  title={gt`For your information`}
                  count={noticeEricWaits.length}
                >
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
                </SectionGroup>
              ) : null}
            </div>
          )}
          <PulseInsights pulse={pulse} />
        </Tabs.Panel>

        <Tabs.Panel value="tickets" keepMounted className="min-w-0 space-y-3 pt-3">
          <DomainTicketList
            environmentId={props.environmentId}
            domainId={props.domainId}
            domainLabel={props.domainLabel}
            fallbackHubUrl={domainHubUrl}
            tickets={activeTickets}
            ticketCounts={pulse.ticketCounts}
            activityCounts={activityCounts}
            totalCount={totalTickets}
            truncated={pulse.ticketsTruncated === true}
            unavailable={pulse.ticketsUnavailable === true}
            sweepActive={pulse.sweepActive === true}
            sweepState={pulse.sweepState}
            sweepOutcome={pulse.sweepOutcome}
            investigating={
              investigatingTickets || (queuedAtFetch !== null && pulse.fetchedAt === queuedAtFetch)
            }
            canInvestigate={canInvestigateTickets}
            investigateNotice={
              investigateNotice !== null &&
              investigateNotice.outcomeAt === (pulse.sweepOutcome?.at ?? null) &&
              (investigateNotice.queuedAtFetch === null ||
                pulse.fetchedAt === investigateNotice.queuedAtFetch)
                ? investigateNotice.text
                : null
            }
            onInvestigateTickets={handleInvestigateTickets}
            onAskOrchestrator={canSendToConversation ? props.onSendToConversation : undefined}
          />
        </Tabs.Panel>

        <Tabs.Panel value="projects" keepMounted className="min-w-0 space-y-3 pt-3">
          {(() => {
            const groupedProjects = PROJECT_GROUP_ORDER.map((groupState) => ({
              groupState,
              members: digest.activeProjects.filter((project) => project.state === groupState),
            })).filter((group) => group.members.length > 0);
            const projectPillOptions: readonly TogglePillOption[] = [
              ...groupedProjects.map(({ groupState, members }) => ({
                id: groupState,
                label: projectGroupTitle(groupState, gt),
                count: members.length,
                active: activeProjectPills.has(groupState),
              })),
              ...(tier3Count > 0
                ? [
                    {
                      id: "waiting-watching-held",
                      label: gt`Waiting & Held`,
                      count: tier3Count,
                      active: activeProjectPills.has("waiting-watching-held"),
                    },
                  ]
                : []),
              ...(tier4Count > 0
                ? [
                    {
                      id: "recent-acknowledged",
                      label: gt`Recent & Acked`,
                      count: tier4Count,
                      active: activeProjectPills.has("recent-acknowledged"),
                    },
                  ]
                : []),
            ];
            const anyProjectSectionVisible = projectPillOptions.some((option) => option.active);

            if (projectPillOptions.length === 0) {
              return (
                <p className="text-muted-foreground text-sm">
                  <T>No active projects in this domain.</T>
                </p>
              );
            }

            return (
              <div className="flex min-w-0 flex-col gap-3">
                <TogglePillBar
                  ariaLabel={gt`Filter Projects sections`}
                  dataAttr="data-project-pill"
                  options={projectPillOptions}
                  onToggle={toggleProjectPill}
                />

                {!anyProjectSectionVisible ? (
                  <p className="text-muted-foreground text-xs">
                    <T>All sections hidden. Toggle a filter above to show items.</T>
                  </p>
                ) : null}

                {groupedProjects.map(({ groupState, members }) =>
                  activeProjectPills.has(groupState) ? (
                    <SectionGroup
                      key={groupState}
                      tierId={`projects-${groupState}`}
                      projectGroup={groupState}
                      title={projectGroupTitle(groupState, gt)}
                      count={members.length}
                    >
                      <ul className="flex min-w-0 flex-col gap-2">
                        {members.map((project) => (
                          <PulseActiveProjectRow
                            key={project.project}
                            environmentId={props.environmentId}
                            project={project}
                            frozen={frozenByProject.get(project.project)}
                            canSendToConversation={canSendToConversation}
                            sentLabel={sentProjects[project.project] ?? null}
                            onSendProjectAction={(action, comment) =>
                              handleSendProjectAction(project, action, comment)
                            }
                          />
                        ))}
                      </ul>
                    </SectionGroup>
                  ) : null,
                )}

                {tier3Count > 0 && activeProjectPills.has("waiting-watching-held") ? (
                  <SectionGroup
                    tierId="waiting-watching-held"
                    title={gt`Waiting, Watching & Held`}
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
                                    {gt`Due ${{ date: wait.due }}`}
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
                  </SectionGroup>
                ) : null}

                {tier4Count > 0 && activeProjectPills.has("recent-acknowledged") ? (
                  <SectionGroup
                    tierId="recent-acknowledged"
                    title={gt`Recent Movement & Acknowledged`}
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
                                  ? gt`Show fewer`
                                  : gt`Show ${{ count: hiddenMoved }} more`}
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
                                    ? formatMonthDayTime(wait.acknowledgedUntil) ||
                                      wait.acknowledgedUntil
                                    : null;
                                return (
                                  <li
                                    key={rowKey}
                                    data-acknowledged-wait-key={wait.key}
                                    className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/40 px-2.5 py-1.5"
                                  >
                                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs">
                                      {wait.projectTitle !== undefined ||
                                      wait.project !== undefined ? (
                                        <UnifiedProjectTitle
                                          environmentId={props.environmentId}
                                          title={wait.projectTitle ?? wait.project ?? ""}
                                          link={wait.link}
                                          hubProject={wait.project}
                                        />
                                      ) : null}
                                      <span className="wrap-anywhere text-foreground">
                                        {wait.text}
                                      </span>
                                      {untilLabel !== null ? (
                                        <span className="text-muted-foreground">
                                          {gt`Until ${{ when: untilLabel }}`}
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
                  </SectionGroup>
                ) : null}
              </div>
            );
          })()}
        </Tabs.Panel>

        <Tabs.Panel value="trains" keepMounted className="min-w-0 pt-3">
          <DomainHoldsPanel
            environmentId={props.environmentId}
            domainId={props.domainId}
            holds={pulse.holds}
            pendingReleaseCount={pendingReleases.length}
            timers={timers}
            timeZone={domainTimers.timeZone}
            timerThreads={timerThreads}
            timersFailed={domainTimers.failed}
            trainControls={
              <div className="flex min-w-0 flex-col gap-3" data-train-controls="true">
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
              </div>
            }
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
    ? gt`This tracker hub has no switch yet. Update the hub to use it.`
    : props.pending
      ? gt`Saving…`
      : props.value
        ? gt`On for every domain: ready work ships by itself. Run train ships all waiting repos (including T3 if queued).`
        : gt`Off for every domain: Run train ships all waiting repos (including T3 if queued).`;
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
