import type {
  EnvironmentId,
  ScopedThreadRef,
  TrackerV2WorkOutcome,
  TrackerV2WorkPanelResult,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleDotIcon,
  CircleSlashIcon,
  ClockIcon,
  type LucideIcon,
  RefreshCwIcon,
  RocketIcon,
  TriangleAlertIcon,
  UserCheckIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { useClientSettings } from "~/hooks/useSettings";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { formatDayAwareTimestamp, formatDayHeading, formatShortTimestamp } from "~/timestampFormat";

import { Button } from "../ui/button";
import {
  eventRefMarkdown,
  firstRowCount,
  isNewOutcome,
  nextRowCount,
  OUTCOME_LABEL,
  outcomeDays,
  type OutcomeLook,
  outcomeLook,
} from "./trackerV2.logic";

const OUTCOME_ICON = {
  live: { Icon: RocketIcon, tone: "text-success-foreground" },
  failed: { Icon: XIcon, tone: "text-destructive-foreground" },
  dropped: { Icon: CircleSlashIcon, tone: "text-muted-foreground" },
  waiting: { Icon: ClockIcon, tone: "text-warning-foreground" },
  rolling: { Icon: RefreshCwIcon, tone: "text-muted-foreground" },
  closed: { Icon: CheckIcon, tone: "text-success-foreground" },
  decision: { Icon: UserCheckIcon, tone: "text-muted-foreground" },
  problem: { Icon: TriangleAlertIcon, tone: "text-warning-foreground" },
  result: { Icon: CircleDotIcon, tone: "text-muted-foreground" },
} satisfies Record<OutcomeLook, { Icon: LucideIcon; tone: string }>;

/** States a reader must not miss are written out; the others are only read aloud. */
const WRITTEN_LOOKS: ReadonlySet<OutcomeLook> = new Set([
  "failed",
  "dropped",
  "waiting",
  "rolling",
]);

function OutcomeRow(props: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef | null;
  outcome: TrackerV2WorkOutcome;
  isNew: boolean;
  /** He has had this row on screen before, so it steps back behind what is new. */
  wasSeen: boolean;
}) {
  const { outcome } = props;
  const resolve = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [open, setOpen] = useState(false);
  const look = outcomeLook(outcome);
  const { Icon, tone } = OUTCOME_ICON[look];
  const more = [outcome.detail.trim(), outcome.refs.map(eventRefMarkdown).join(" · ")]
    .filter(Boolean)
    .join("\n\n");
  const line = (
    <>
      <Icon aria-hidden className={cn("mt-0.75 size-3.5 shrink-0", tone)} />
      <span
        className={cn(
          "min-w-0 flex-1 wrap-anywhere",
          more && !open && (props.isNew ? "line-clamp-3" : "line-clamp-2"),
          props.wasSeen && !open && "text-muted-foreground",
        )}
      >
        {props.isNew ? (
          <span className="me-1.5 font-semibold text-info-foreground text-xs">
            <T context="marks a result that arrived since the last visit">New</T>
          </span>
        ) : null}
        <span className="sr-only">{resolve(OUTCOME_LABEL[look])}: </span>
        {outcome.headline}
      </span>
      <span className="flex shrink-0 flex-col items-end text-muted-foreground text-xs leading-5">
        <time dateTime={outcome.at} className="tabular-nums">
          {formatShortTimestamp(outcome.at, timestampFormat)}
        </time>
        {WRITTEN_LOOKS.has(look) ? (
          <span aria-hidden className={tone}>
            {resolve(OUTCOME_LABEL[look])}
          </span>
        ) : null}
      </span>
      <ChevronRightIcon
        aria-hidden
        className={cn(
          "mt-1 size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
          open && "rotate-90",
          !more && "invisible",
        )}
      />
    </>
  );
  const rowClass = "flex min-h-8 w-full items-start gap-2 rounded-md py-1.5 text-left text-sm";
  if (!more) return <li className={rowClass}>{line}</li>;
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        className={cn(
          rowClass,
          "cursor-pointer hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11",
        )}
        onClick={() => setOpen(!open)}
      >
        {line}
      </button>
      {open ? (
        <div className="min-w-0 pb-2 ps-5.5">
          <ChatMarkdown
            text={more}
            cwd={undefined}
            environmentId={props.environmentId}
            threadRef={props.threadRef ?? undefined}
            className="text-muted-foreground text-sm"
          />
        </div>
      ) : null}
    </li>
  );
}

/** What changed, newest first under one heading per day, with what is new since `baseline`. */
export function WorkOutcomes(props: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef | null;
  panel: Pick<TrackerV2WorkPanelResult, "results" | "resultCount">;
  /** The mark from when the panel was opened, so reading does not clear it. */
  baseline: TrackerV2WorkPanelResult["seen"];
  /** Rows asked for with "Show earlier"; null before it is pressed. */
  rows: number | null;
  loadingMore: boolean;
  onRows: (rows: number) => void;
}) {
  const { baseline, panel } = props;
  const gt = useGT();
  const resolve = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const seenEventId = baseline?.eventId ?? null;
  const newCount = panel.results.filter((outcome) => isNewOutcome(outcome, seenEventId)).length;
  const shown = panel.results.slice(0, props.rows ?? firstRowCount(newCount, baseline === null));
  const earlier = panel.resultCount - shown.length;
  // Every loaded row is new, so older ones that were not sent may be too.
  const count =
    newCount === panel.results.length && panel.resultCount > newCount
      ? `${newCount}+`
      : `${newCount}`;
  const since =
    baseline === null
      ? ""
      : formatDayAwareTimestamp(baseline.at, timestampFormat, nowMs, undefined, resolve);
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="font-medium text-sm">
          <T context="heading over recent results and decisions">What changed</T>
        </h3>
        {newCount > 0 && baseline !== null ? (
          <p className="text-info-foreground text-xs">
            {gt`${{ count }} new since ${{ time: since }}`}
          </p>
        ) : null}
        {newCount === 0 && baseline !== null && shown.length > 0 ? (
          <p className="text-muted-foreground text-xs">
            {panel.results.some((outcome) => outcome.id > baseline.eventId)
              ? gt`Only your own words since ${{ time: since }}`
              : gt`Nothing new since ${{ time: since }}`}
          </p>
        ) : null}
      </div>
      {shown.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <T>No results yet.</T>
        </p>
      ) : (
        outcomeDays(shown, (at) => formatDayHeading(at, nowMs, resolve)).map((day) => (
          <div key={day.outcomes[0]?.id} className="flex min-w-0 flex-col">
            <h4 className="pt-1 font-medium text-muted-foreground text-xs">{day.label}</h4>
            <ul className="flex min-w-0 flex-col">
              {day.outcomes.map((outcome) => (
                <OutcomeRow
                  key={outcome.id}
                  environmentId={props.environmentId}
                  threadRef={props.threadRef}
                  outcome={outcome}
                  isNew={isNewOutcome(outcome, seenEventId)}
                  wasSeen={seenEventId !== null && outcome.id <= seenEventId}
                />
              ))}
            </ul>
          </div>
        ))
      )}
      {earlier > 0 && shown.length < 500 ? (
        <div className="-ms-2">
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={props.loadingMore}
            onClick={() => props.onRows(nextRowCount(shown.length))}
          >
            {props.loadingMore ? <T>Loading…</T> : gt`Show ${{ count: earlier }} earlier`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
