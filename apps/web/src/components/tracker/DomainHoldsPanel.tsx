import type {
  EnvironmentId,
  ScheduledTask,
  TrackerDomainHolds,
  TrackerDomainPulse,
  TrackerHoldSoak,
  TrackerHoldTrain,
  TrackerHoldTrainDrop,
  TrackerHoldTrainItem,
  TrackerHoldTrainRun,
  TrackerHoldWatch,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { formatDayAwareTimestamp, formatMonthDayTime } from "../../timestampFormat";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { Badge } from "../ui/badge";
import { TrackerLink } from "./TrackerLink";
import { UnifiedProjectTitle } from "./UnifiedProjectTitle";
import { TRACKER_PUBLIC_URL, watchWaitingFor } from "./tracker.logic";

export type HoldClassId = "trains" | "pr" | "soaks" | "deps";
type Gt = ReturnType<typeof useGT>;

const PR_KINDS = new Set(["pr-merged", "pr-deployed"]);

function isPrWatch(watch: TrackerHoldWatch): boolean {
  return PR_KINDS.has(watch.kind);
}

/** Per-class counts for the tab badge and the filter row. */
export function holdCounts(
  holds: TrackerDomainHolds | undefined,
  extras: { readonly pendingReleases: number; readonly timers: number },
): Readonly<Record<HoldClassId, number>> {
  const trainItems =
    (holds?.trains ?? []).reduce((sum, train) => sum + train.items.length, 0) +
    (holds?.trainDrops?.length ?? 0);
  const watches = holds?.watches ?? [];
  const pr = watches.filter(isPrWatch).length;
  return {
    trains: trainItems + extras.pendingReleases,
    pr,
    soaks: (holds?.soaks.length ?? 0) + extras.timers,
    deps: watches.length - pr,
  };
}

/** `2m`, `3h 5m`, `4d 2h`: how long something has waited. */
function formatAge(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}

function when(iso: string | undefined): string | null {
  if (iso === undefined) return null;
  return formatMonthDayTime(iso) || iso;
}

/** `13:14` today, `yesterday at 13:14` or a date before that, in the user's clock format. */
function useClock(): (iso: string | undefined) => string | null {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (iso) => {
    if (iso === undefined) return null;
    return formatDayAwareTimestamp(iso, timestampFormat) || iso;
  };
}

/** Seconds since `iso`, or null when it does not parse. */
function secondsSince(iso: string | undefined): number | null {
  if (iso === undefined) return null;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : Math.max(0, (Date.now() - at) / 1000);
}

/**
 * A run log's name as a stage: `gate4-hwc-work` is gate 4 on hwc-work, `tracker-gate1` the
 * tracker lane's first gate, `publish` the release itself. Other names show as written.
 */
function trainStageLabel(stage: string, gt: Gt): string {
  const hostGate = /^gate(\d+)-(.+)$/.exec(stage);
  if (hostGate !== null) return gt`Gate ${{ n: hostGate[1] }} · ${{ what: hostGate[2] }}`;
  const laneGate = /^([a-z0-9]+)-gate(\d+)$/.exec(stage);
  if (laneGate !== null) return gt`${{ lane: laneGate[1] }} gate ${{ n: laneGate[2] }}`;
  if (stage === "publish") return gt`Publishing`;
  if (stage === "results") return gt`Writing results`;
  return stage;
}

function watchState(
  watch: TrackerHoldWatch,
  gt: Gt,
): { readonly label: string; readonly variant: "info" | "warning" | "error" | "outline" } {
  if (watch.unlinked === true) {
    return { label: gt`Cannot fire · no conversation`, variant: "error" };
  }
  if (watch.fired === "failed") return { label: gt`Wake failed`, variant: "error" };
  if (watch.fired !== undefined) return { label: gt`Fired · waking`, variant: "info" };
  if (watch.snoozedUntil !== undefined && Date.parse(watch.snoozedUntil) > Date.now()) {
    return { label: gt`Snoozed`, variant: "outline" };
  }
  return { label: gt`Waiting`, variant: "warning" };
}

function Field(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:gap-2">
      <dt className="shrink-0 font-mono text-xs text-muted-foreground sm:w-24">{props.label}</dt>
      <dd className="min-w-0 text-xs leading-relaxed wrap-anywhere text-foreground">
        {props.children}
      </dd>
    </div>
  );
}

function ExternalLink(props: { readonly href: string; readonly children: ReactNode }) {
  return (
    <TrackerLink
      href={props.href}
      className="inline-flex min-h-11 max-w-full min-w-0 items-center gap-1 text-xs wrap-anywhere text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring sm:min-h-6"
    >
      {props.children}
      <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden />
    </TrackerLink>
  );
}

function Drilldown(props: {
  readonly group: string;
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <details name={props.group} className="min-w-0" data-hold-drilldown="true">
      <summary className="flex min-h-11 cursor-pointer select-none items-center py-1 text-xs font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:min-h-6">
        {props.label}
      </summary>
      <div className="mt-1.5 flex min-w-0 flex-col gap-2 border-l-2 border-border pl-2.5">
        {props.children}
      </div>
    </details>
  );
}

function FollowUp(props: { readonly title: string; readonly text: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1" data-hold-follow-up="true">
      <p className="font-mono text-xs uppercase tracking-wide text-muted-foreground">
        {props.title}
      </p>
      <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground">
        {props.text}
      </p>
    </div>
  );
}

export interface TogglePillOption {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  readonly active: boolean;
}

/** Shared toggleable filter-pill bar used across Pulse, Projects, Tickets, and Trains. */
export function TogglePillBar(props: {
  readonly ariaLabel: string;
  readonly dataAttr: string;
  readonly options: ReadonlyArray<TogglePillOption>;
  readonly onToggle: (id: string) => void;
}) {
  if (props.options.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={props.ariaLabel}
      className="flex min-w-0 flex-wrap items-center gap-1.5"
    >
      {props.options.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={item.active}
          {...{ [props.dataAttr]: item.id }}
          onClick={() => props.onToggle(item.id)}
          className={cn(
            "inline-flex min-h-11 items-center gap-1 border px-2 py-0.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-ring sm:min-h-7",
            item.active
              ? "border-foreground bg-secondary font-semibold text-foreground"
              : "border-border bg-background text-muted-foreground hover:text-foreground",
          )}
        >
          <span>{item.label}</span>
          <span className="font-mono tabular-nums">{item.count}</span>
        </button>
      ))}
    </div>
  );
}

function HoldSection(props: {
  readonly id: HoldClassId;
  readonly title: string;
  readonly count: number;
  readonly hint: string;
  /** Shown above the list or the empty hint, such as the running train. */
  readonly lead?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2" data-hold-section={props.id}>
      <div className="flex min-w-0 items-baseline justify-between gap-2 border-b border-border pb-1">
        <h3 className="font-serif text-base wrap-anywhere text-foreground">{props.title}</h3>
        <span className="shrink-0 font-mono text-sm tabular-nums text-foreground">
          {props.count}
        </span>
      </div>
      {props.lead}
      {props.count === 0 ? (
        <p className="text-xs text-muted-foreground">{props.hint}</p>
      ) : (
        props.children
      )}
    </section>
  );
}

function TrainItemRow(props: {
  readonly environmentId: EnvironmentId;
  readonly domainId: string;
  readonly repo: string;
  readonly item: TrackerHoldTrainItem;
}) {
  const gt = useGT();
  const clock = useClock();
  const { item } = props;
  const inFlight = item.state === "in-flight";
  // Shipping: since the train took it. Waiting: since it was queued.
  const startedAt = clock(inFlight ? (item.since ?? item.at) : item.at);
  const age = item.ageSec === undefined ? null : formatAge(item.ageSec);
  const timing =
    startedAt === null
      ? age
      : age === null
        ? inFlight
          ? gt`started ${{ time: startedAt }}`
          : gt`queued ${{ time: startedAt }}`
        : inFlight
          ? gt`started ${{ time: startedAt }} · ${{ age }}`
          : gt`queued ${{ time: startedAt }} · ${{ age }}`;
  const retryAt = clock(item.retryOf?.at);
  return (
    <li
      data-hold-train-item={`${props.repo}/${item.item}`}
      className="flex min-w-0 flex-col gap-1 px-2.5 py-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <Badge variant={inFlight ? "info" : "warning"} size="sm">
          {inFlight ? gt`Shipping` : gt`Waiting`}
        </Badge>
        <span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground">
          <UnifiedProjectTitle
            environmentId={props.environmentId}
            title={item.title}
            link={item.link}
            hubProject={item.item}
          />
        </span>
      </div>
      <p
        className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono text-xs text-muted-foreground"
        data-hold-train-change="true"
      >
        <span className="shrink-0">{props.repo}</span>
        {item.branch !== undefined ? (
          <span className="min-w-0 wrap-anywhere text-foreground">{item.branch}</span>
        ) : null}
      </p>
      {timing !== null ? (
        <p className="text-xs tabular-nums text-muted-foreground" data-hold-train-timing="true">
          {timing}
        </p>
      ) : null}
      {item.retryOf !== undefined ? (
        <p
          className="line-clamp-3 text-xs leading-relaxed wrap-anywhere text-foreground"
          data-hold-train-retry="true"
        >
          {retryAt !== null
            ? gt`Retry after a drop at ${{ time: retryAt }}`
            : gt`Retry after a drop`}
          {item.retryOf.reason !== undefined ? `: ${item.retryOf.reason}` : null}
        </p>
      ) : null}
      <Drilldown group={`holds-${props.domainId}`} label={gt`Details`}>
        <dl className="flex min-w-0 flex-col gap-1">
          {item.runId !== undefined ? (
            <Field label={gt`Run`}>
              <span className="font-mono wrap-anywhere">{item.runId}</span>
            </Field>
          ) : null}
          {item.branch !== undefined ? (
            <Field label={gt`Branch`}>
              <span className="font-mono wrap-anywhere">{item.branch}</span>
            </Field>
          ) : null}
          {item.head !== undefined ? (
            <Field label={gt`Commit`}>
              <span className="font-mono">{item.head.slice(0, 12)}</span>
            </Field>
          ) : null}
          {item.hosts !== undefined && item.hosts.length > 0 ? (
            <Field label={gt`Hosts`}>{item.hosts.join(", ")}</Field>
          ) : null}
          {item.requires !== undefined ? (
            <Field label={gt`Needs first`}>
              <span className="font-mono">{item.requires}</span>
            </Field>
          ) : null}
          {item.at !== undefined ? <Field label={gt`Queued`}>{when(item.at)}</Field> : null}
          {item.since !== undefined ? <Field label={gt`Started`}>{when(item.since)}</Field> : null}
          {item.check !== undefined ? (
            <Field label={gt`Live check`}>
              <code className="font-mono whitespace-pre-wrap wrap-anywhere">{item.check}</code>
            </Field>
          ) : null}
        </dl>
        <ExternalLink href={`${TRACKER_PUBLIC_URL}/p/${encodeURIComponent(item.item)}`}>
          <T>Open project in Hub</T>
        </ExternalLink>
      </Drilldown>
    </li>
  );
}

function TrainGroup(props: {
  readonly environmentId: EnvironmentId;
  readonly domainId: string;
  readonly train: TrackerHoldTrain;
}) {
  const gt = useGT();
  const { train } = props;
  const parts: Array<string> = [];
  if (train.inFlight > 0) parts.push(gt`${{ count: train.inFlight }} shipping`);
  if (train.waiting > 0) parts.push(gt`${{ count: train.waiting }} waiting`);
  return (
    <div className="flex min-w-0 flex-col gap-1" data-hold-train={train.repo}>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <h4 className="font-mono text-xs uppercase tracking-wide text-muted-foreground">
          {train.repo}
        </h4>
        {parts.length > 0 ? (
          <span className="text-xs tabular-nums text-muted-foreground">{parts.join(" · ")}</span>
        ) : null}
      </div>
      {train.turnsUnknown === true ? (
        <p role="status" className="text-xs text-destructive-foreground">
          <T>Release turns could not be read: an entry shown as waiting may already be shipping.</T>
        </p>
      ) : null}
      <ul className="flex min-w-0 flex-col divide-y divide-border border border-border bg-card">
        {train.items.map((item) => (
          <TrainItemRow
            key={`${item.state}:${item.item}`}
            environmentId={props.environmentId}
            domainId={props.domainId}
            repo={train.repo}
            item={item}
          />
        ))}
      </ul>
    </div>
  );
}

/** The release train running now: which run, since when, and the gate it is on. */
function TrainRunStrip(props: { readonly run: TrackerHoldTrainRun }) {
  const gt = useGT();
  const clock = useClock();
  const { run } = props;
  const started = clock(run.startedAt);
  const stageAge = secondsSince(run.stageAt);
  return (
    <div
      role="status"
      data-train-run={run.id ?? run.train}
      className="flex min-w-0 flex-col gap-1 border border-border bg-card px-2.5 py-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <Badge variant="info" size="sm">
          {gt({ context: "a release train in progress" })`Running`}
        </Badge>
        <span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground">
          {started !== null
            ? gt`${{ train: run.train }} train since ${{ time: started }}`
            : gt`${{ train: run.train }} train`}
        </span>
      </div>
      {run.stage !== undefined ? (
        <p className="text-xs wrap-anywhere text-foreground" data-train-run-stage="true">
          {stageAge !== null
            ? gt`Now at ${{ stage: trainStageLabel(run.stage, gt) }} · ${{ age: formatAge(stageAge) }} ago`
            : gt`Now at ${{ stage: trainStageLabel(run.stage, gt) }}`}
        </p>
      ) : null}
      {run.id !== undefined ? (
        <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{run.id}</p>
      ) : null}
    </div>
  );
}

/** A change a recent run dropped or left failing, so it never leaves the tab unseen. */
function TrainDropRow(props: {
  readonly environmentId: EnvironmentId;
  readonly domainId: string;
  readonly drop: TrackerHoldTrainDrop;
}) {
  const gt = useGT();
  const clock = useClock();
  const { drop } = props;
  const failing = drop.state === "live-but-failing";
  const at = clock(drop.at);
  const age = drop.ageSec === undefined ? null : formatAge(drop.ageSec);
  return (
    <li
      data-hold-train-drop={`${drop.repo}/${drop.item}`}
      className="flex min-w-0 flex-col gap-1 px-2.5 py-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <Badge variant="error" size="sm">
          {failing
            ? gt`Live, check failing`
            : gt({ context: "a release train dropped it" })`Dropped`}
        </Badge>
        <span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground">
          <UnifiedProjectTitle
            environmentId={props.environmentId}
            title={drop.title}
            link={drop.link}
            hubProject={drop.item}
          />
        </span>
      </div>
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono text-xs text-muted-foreground">
        <span className="shrink-0">{drop.repo}</span>
        {drop.branch !== undefined ? (
          <span className="min-w-0 wrap-anywhere text-foreground">{drop.branch}</span>
        ) : null}
      </p>
      {drop.reason !== undefined ? (
        <p
          className="line-clamp-3 text-xs leading-relaxed wrap-anywhere text-foreground"
          data-hold-train-drop-reason="true"
        >
          {drop.reason}
        </p>
      ) : null}
      {at !== null ? (
        <p className="text-xs tabular-nums text-muted-foreground">
          {age !== null ? gt`${{ time: at }} · ${{ age }} ago` : at}
        </p>
      ) : null}
      <Drilldown group={`holds-${props.domainId}`} label={gt`Details`}>
        <dl className="flex min-w-0 flex-col gap-1">
          {drop.reason !== undefined ? (
            <Field label={gt`Reason`}>
              <span className="wrap-anywhere">{drop.reason}</span>
            </Field>
          ) : null}
          {drop.runId !== undefined ? (
            <Field label={gt`Run`}>
              <span className="font-mono wrap-anywhere">{drop.runId}</span>
            </Field>
          ) : null}
          {drop.head !== undefined ? (
            <Field label={gt`Commit`}>
              <span className="font-mono">{drop.head}</span>
            </Field>
          ) : null}
        </dl>
        <ExternalLink href={`${TRACKER_PUBLIC_URL}/p/${encodeURIComponent(drop.item)}`}>
          <T>Open project in Hub</T>
        </ExternalLink>
      </Drilldown>
    </li>
  );
}

function WatchRow(props: {
  readonly environmentId: EnvironmentId;
  readonly domainId: string;
  readonly watch: TrackerHoldWatch;
}) {
  const gt = useGT();
  const { watch } = props;
  const state = watchState(watch, gt);
  const setAt = when(watch.at);
  const snoozed = when(watch.snoozedUntil);
  return (
    <li
      data-hold-watch={watch.id}
      className="flex min-w-0 flex-col gap-1.5 border border-border bg-card p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Badge variant={state.variant} size="sm">
          {state.label}
        </Badge>
        <span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground">
          {watchWaitingFor(watch, gt)}
        </span>
      </div>
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        <span className="inline-flex min-w-0 items-baseline gap-1">
          <T>wakes</T>
          <UnifiedProjectTitle
            environmentId={props.environmentId}
            title={watch.itemTitle}
            link={watch.link}
            hubProject={watch.item}
          />
        </span>
        {watch.fromProject !== undefined ? (
          <span className="min-w-0 wrap-anywhere">
            {gt`handed over by ${{ project: watch.fromProject }}`}
          </span>
        ) : watch.ownerTitle !== undefined ? (
          <span className="min-w-0 wrap-anywhere">{gt`set by ${{ owner: watch.ownerTitle }}`}</span>
        ) : null}
        {setAt !== null ? <span>{gt`since ${{ when: setAt }}`}</span> : null}
        {snoozed !== null ? <span>{gt`snoozed until ${{ when: snoozed }}`}</span> : null}
      </p>
      <Drilldown group={`holds-${props.domainId}`} label={gt`Follow-up when it fires`}>
        {watch.note !== undefined ? (
          <FollowUp title={gt`Then`} text={watch.note} />
        ) : (
          <p className="text-xs text-destructive-foreground">
            <T>No follow-up recorded. Add a note so this wait is not lost.</T>
          </p>
        )}
        <dl className="flex min-w-0 flex-col gap-1">
          {watch.repo !== undefined ? <Field label={gt`Repo`}>{watch.repo}</Field> : null}
          {watch.branch !== undefined ? (
            <Field label={gt`Branch`}>
              <span className="font-mono">{watch.branch}</span>
            </Field>
          ) : null}
          {watch.served !== undefined ? <Field label={gt`Served by`}>{watch.served}</Field> : null}
          <Field label={gt`Watch id`}>
            <span className="font-mono">{watch.id}</span>
          </Field>
        </dl>
        <div className="flex min-w-0 flex-wrap gap-x-3">
          {watch.url !== undefined ? (
            <ExternalLink href={watch.url}>
              <T>Open PR</T>
            </ExternalLink>
          ) : null}
          <ExternalLink href={`${TRACKER_PUBLIC_URL}/p/${encodeURIComponent(watch.item)}`}>
            <T>Open holder in Hub</T>
          </ExternalLink>
          {watch.fromProject !== undefined ? (
            <ExternalLink href={`${TRACKER_PUBLIC_URL}/p/${encodeURIComponent(watch.fromProject)}`}>
              <T>Open source project</T>
            </ExternalLink>
          ) : null}
        </div>
      </Drilldown>
    </li>
  );
}

function SoakRow(props: {
  readonly environmentId: EnvironmentId;
  readonly domainId: string;
  readonly soak: TrackerHoldSoak;
}) {
  const gt = useGT();
  const { soak } = props;
  const overdue = soak.severity === "red";
  return (
    <li
      data-hold-soak={`${soak.project}/${soak.phase ?? ""}`}
      className="flex min-w-0 flex-col gap-1.5 border border-border bg-card p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Badge variant={overdue ? "error" : "warning"} size="sm">
          {soak.until !== undefined
            ? overdue
              ? gt`Due ${{ date: soak.until }} · overdue`
              : gt`Until ${{ date: soak.until }}`
            : soak.on === "agent"
              ? gt`Agent timer`
              : gt`Waiting on others`}
        </Badge>
        <span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground">
          {soak.phaseTitle ?? soak.phase ?? soak.projectTitle}
        </span>
      </div>
      {soak.ask !== undefined ? (
        <p className="text-xs leading-relaxed wrap-anywhere text-foreground">{soak.ask}</p>
      ) : null}
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        <UnifiedProjectTitle
          environmentId={props.environmentId}
          title={soak.projectTitle}
          link={soak.link}
          hubProject={soak.project}
        />
        {soak.phase !== undefined ? <span className="font-mono">{soak.phase}</span> : null}
        {soak.where !== undefined ? (
          <span className="min-w-0 wrap-anywhere">{gt`at ${{ where: soak.where }}`}</span>
        ) : null}
        {soak.since !== undefined ? <span>{gt`since ${{ date: soak.since }}`}</span> : null}
      </p>
      <Drilldown group={`holds-${props.domainId}`} label={gt`Follow-up when it ends`}>
        {soak.check !== undefined ? <FollowUp title={gt`Pass check`} text={soak.check} /> : null}
        {soak.next !== undefined && soak.next.length > 0 ? (
          <div className="flex min-w-0 flex-col gap-1">
            <p className="font-mono text-xs uppercase tracking-wide text-muted-foreground">
              <T>Then</T>
            </p>
            <ol className="flex min-w-0 flex-col gap-1.5 pl-4">
              {soak.next.map((step, index) => (
                <li
                  key={step.id ?? index}
                  className="list-decimal text-sm leading-relaxed wrap-anywhere"
                >
                  <span className="text-foreground">{step.title ?? step.id}</span>
                  {step.status === "waiting" ? (
                    <span className="block text-xs text-foreground">
                      {step.until !== undefined
                        ? gt`Then waits on ${{ on: step.on ?? "?" }} until ${{ date: step.until }}`
                        : gt`Then waits on ${{ on: step.on ?? "?" }}`}
                    </span>
                  ) : null}
                  {step.gate !== undefined && step.gate !== "auto" ? (
                    <span className="block text-xs text-foreground">
                      {gt`Gate: ${{ gate: step.gate }}`}
                    </span>
                  ) : null}
                  {step.check !== undefined ? (
                    <span className="block text-xs text-muted-foreground">{step.check}</span>
                  ) : null}
                </li>
              ))}
            </ol>
          </div>
        ) : null}
        {soak.check === undefined && (soak.next === undefined || soak.next.length === 0) ? (
          <p className="text-xs text-destructive-foreground">
            <T>No follow-up recorded. Add a check or next phase so this wait is not lost.</T>
          </p>
        ) : null}
        {soak.budget !== undefined ? (
          <dl className="flex min-w-0 flex-col gap-1">
            <Field label={gt`Budget`}>{soak.budget}</Field>
          </dl>
        ) : null}
        <ExternalLink href={`${TRACKER_PUBLIC_URL}/p/${encodeURIComponent(soak.project)}/roadmap`}>
          <T>Open roadmap in Hub</T>
        </ExternalLink>
      </Drilldown>
    </li>
  );
}

function TimerRow(props: {
  readonly domainId: string;
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
  /** The domain conversation the timer wakes, by its project title. */
  readonly threadTitle: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { task } = props;
  const failed = task.lastRunStatus === "failed";
  return (
    <li
      data-hold-timer={task.id}
      className="flex min-w-0 flex-col gap-1.5 border border-border bg-card p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Badge
          variant={
            task.blockedByPolicy !== undefined
              ? "error"
              : !task.enabled
                ? "outline"
                : failed
                  ? "error"
                  : "secondary"
          }
          size="sm"
        >
          {task.blockedByPolicy !== undefined
            ? gt`Blocked by policy`
            : !task.enabled
              ? gt`Paused`
              : task.lastRunStatus === "running"
                ? gt`Running now`
                : failed
                  ? gt`Last run failed`
                  : gt`Scheduled`}
        </Badge>
        <span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground">
          {task.title}
        </span>
      </div>
      <p className="text-xs text-muted-foreground wrap-anywhere">
        {props.threadTitle !== undefined
          ? `${gt`wakes ${{ project: props.threadTitle }}`} · `
          : null}
        {task.blockedByPolicy !== undefined ? `${task.blockedByPolicy} · ` : null}
        {scheduleLabel(task.schedule, timestampFormat, props.timeZone, task.nextRunAt, m)}
        {task.enabled && task.nextRunAt !== null ? (
          <>
            {" · "}
            <T>
              next <ScheduledRelativeLabel value={task.nextRunAt} />
            </T>
          </>
        ) : null}
      </p>
      <Drilldown group={`holds-${props.domainId}`} label={gt`What it runs`}>
        <FollowUp title={gt`Prompt`} text={task.prompt} />
        {task.lastRunError !== null ? (
          <p className="text-xs leading-relaxed wrap-anywhere text-destructive-foreground">
            {task.lastRunError}
          </p>
        ) : null}
      </Drilldown>
    </li>
  );
}

/**
 * The conversations whose timers belong to this domain: the orchestrator's (when it lives on
 * this host) and every project's linked thread, mapped to the title shown beside its timers.
 */
export interface DomainThread {
  readonly title: string;
  readonly link?: string | undefined;
  /** The Tracker record that owns the conversation; absent for the orchestrator. */
  readonly project?: string | undefined;
}

export function domainTimerThreads(
  pulse: TrackerDomainPulse | null,
  orchestratorTitle: string,
): ReadonlyMap<string, DomainThread> {
  const threads = new Map<string, DomainThread>();
  if (pulse === null) return threads;
  if (pulse.target !== null && pulse.target.host === pulse.host) {
    threads.set(pulse.target.threadId, { title: orchestratorTitle });
  }
  const add = (link: string | undefined, title: string, project: string | undefined) => {
    const parsed = link === undefined ? null : parseThreadLinkHref(link);
    if (parsed !== null && !threads.has(parsed.threadId)) {
      threads.set(parsed.threadId, { title, link, project });
    }
  };
  for (const project of pulse.digest.activeProjects) {
    add(project.link, project.title, project.project);
  }
  for (const soak of pulse.holds?.soaks ?? []) {
    add(soak.link, soak.projectTitle ?? soak.project, soak.project);
  }
  for (const watch of pulse.holds?.watches ?? []) {
    add(watch.link, watch.ownerTitle ?? watch.fromProject ?? watch.item, watch.item);
  }
  return threads;
}

/**
 * Timers (T3 scheduled tasks) bound to any conversation in the domain: the orchestrator's
 * and each project's. `threads` maps a thread id to the title shown beside its timers.
 */
export function useDomainTimers(
  environmentId: EnvironmentId,
  threads: ReadonlyMap<string, DomainThread>,
): {
  readonly tasks: ReadonlyArray<ScheduledTask>;
  readonly timeZone: string | undefined;
  readonly failed: boolean;
} {
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
    useMessages(),
  );
  return {
    tasks: (query.data?.tasks ?? []).filter(
      (task) => task.threadId !== null && threads.has(task.threadId),
    ),
    timeZone: query.data?.timeZone,
    failed: query.error != null && query.data == null,
  };
}

/**
 * The orchestrator sidebar's fourth tab: everything in the domain waiting on time or an
 * outside trigger, by class, each with what/where/when and the follow-up to run after.
 */
export function DomainHoldsPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly domainId: string;
  readonly holds: TrackerDomainHolds | undefined;
  readonly pendingReleaseCount: number;
  /** Pending release approvals and the auto-run switch, kept with the trains. */
  readonly trainControls: ReactNode;
  readonly timers: ReadonlyArray<ScheduledTask>;
  readonly timeZone: string | undefined;
  readonly timerThreads: ReadonlyMap<string, DomainThread>;
  /** The timer list could not be read: say so rather than show none. */
  readonly timersFailed: boolean;
}) {
  const gt = useGT();
  const [activeClasses, setActiveClasses] = useState<ReadonlySet<HoldClassId>>(
    () => new Set<HoldClassId>(["trains", "pr", "soaks", "deps"]),
  );
  const counts = holdCounts(props.holds, {
    pendingReleases: props.pendingReleaseCount,
    timers: props.timers.length,
  });
  const watches = props.holds?.watches ?? [];
  const prWatches = watches.filter(isPrWatch);
  const depWatches = watches.filter((watch) => !isPrWatch(watch));
  const show = (id: HoldClassId) => activeClasses.has(id);
  const toggleClass = (id: string) => {
    const classId = id as HoldClassId;
    setActiveClasses((current) => {
      const next = new Set(current);
      if (next.has(classId)) next.delete(classId);
      else next.add(classId);
      return next;
    });
  };

  const pillOptions: ReadonlyArray<TogglePillOption> = [
    { id: "trains", label: gt`Release Trains`, count: counts.trains, active: show("trains") },
    { id: "pr", label: gt`PR Waits`, count: counts.pr, active: show("pr") },
    { id: "soaks", label: gt`Timers & Waits`, count: counts.soaks, active: show("soaks") },
    { id: "deps", label: gt`Dependencies`, count: counts.deps, active: show("deps") },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-3" data-domain-holds="true">
      {props.holds === undefined ? (
        <p role="status" className="text-xs text-foreground">
          <T>
            This tracker hub does not report PR waits or timers yet. Update the hub to see them.
          </T>
        </p>
      ) : null}
      {props.holds?.watchesTruncated === true || props.holds?.soaksTruncated === true ? (
        <p role="status" className="text-xs text-foreground" data-holds-truncated="true">
          <T>
            Only the newest waits are listed here. Open the domain on the tracker hub for the full
            list.
          </T>
        </p>
      ) : null}
      {props.timersFailed ? (
        <p role="status" className="text-xs text-destructive-foreground" data-timers-failed="true">
          <T>Timers could not be read from this T3 server, so none are listed.</T>
        </p>
      ) : null}

      <TogglePillBar
        ariaLabel={gt`Filter waits by type`}
        dataAttr="data-hold-filter"
        options={pillOptions}
        onToggle={toggleClass}
      />

      {show("trains") ? (
        <HoldSection
          id="trains"
          title={gt`Release Trains`}
          count={counts.trains}
          hint={gt`Nothing from this domain is queued on a release train.`}
          lead={
            props.holds?.trainRun !== undefined ? (
              <TrainRunStrip run={props.holds.trainRun} />
            ) : null
          }
        >
          <div className="flex min-w-0 flex-col gap-3">
            {(props.holds?.trainDrops ?? []).length > 0 ? (
              <div className="flex min-w-0 flex-col gap-1" data-hold-train-drops="true">
                <h4 className="font-mono text-xs uppercase tracking-wide text-destructive-foreground">
                  <T>Dropped in the last day</T>
                </h4>
                <ul className="flex min-w-0 flex-col divide-y divide-border border border-destructive/60 bg-card">
                  {(props.holds?.trainDrops ?? []).map((drop) => (
                    <TrainDropRow
                      key={`${drop.repo}:${drop.item}`}
                      environmentId={props.environmentId}
                      domainId={props.domainId}
                      drop={drop}
                    />
                  ))}
                </ul>
              </div>
            ) : null}
            {(props.holds?.trains ?? []).map((train) => (
              <TrainGroup
                key={train.repo}
                environmentId={props.environmentId}
                domainId={props.domainId}
                train={train}
              />
            ))}
          </div>
        </HoldSection>
      ) : null}
      {show("trains") ? props.trainControls : null}

      {show("pr") ? (
        <HoldSection
          id="pr"
          title={gt`PR & Deploy Waits`}
          count={counts.pr}
          hint={gt`No pull request, deploy or served-build waits.`}
        >
          <ul className="flex min-w-0 flex-col gap-2">
            {prWatches.map((watch) => (
              <WatchRow
                key={watch.id}
                environmentId={props.environmentId}
                domainId={props.domainId}
                watch={watch}
              />
            ))}
          </ul>
        </HoldSection>
      ) : null}

      {show("soaks") ? (
        <HoldSection
          id="soaks"
          title={gt`Timers & Waits`}
          count={counts.soaks}
          hint={
            props.timersFailed
              ? gt`No timers or dated waits. Timers could not be read.`
              : gt`No timers or dated waits.`
          }
        >
          <ul className="flex min-w-0 flex-col gap-2">
            {(props.holds?.soaks ?? []).map((soak) => (
              <SoakRow
                key={`${soak.project}/${soak.phase ?? ""}`}
                environmentId={props.environmentId}
                domainId={props.domainId}
                soak={soak}
              />
            ))}
            {props.timers.map((task) => (
              <TimerRow
                key={task.id}
                domainId={props.domainId}
                task={task}
                timeZone={props.timeZone}
                threadTitle={
                  task.threadId === null ? undefined : props.timerThreads.get(task.threadId)?.title
                }
              />
            ))}
          </ul>
        </HoldSection>
      ) : null}

      {show("deps") ? (
        <HoldSection
          id="deps"
          title={gt`Dependency Watches`}
          count={counts.deps}
          hint={gt`No waits on other tickets, phases or projects.`}
        >
          <ul className="flex min-w-0 flex-col gap-2">
            {depWatches.map((watch) => (
              <WatchRow
                key={watch.id}
                environmentId={props.environmentId}
                domainId={props.domainId}
                watch={watch}
              />
            ))}
          </ul>
        </HoldSection>
      ) : null}
    </div>
  );
}
