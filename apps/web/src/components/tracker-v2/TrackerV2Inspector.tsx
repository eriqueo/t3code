import type {
  EnvironmentId,
  ScopedThreadRef,
  TrackerV2WorkPanelResult,
  TrackerV2WorkSummary,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { MessageSquareIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { RelativeTime } from "~/components/RelativeTime";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import {
  trackerV2Environment,
  useSessionThreadRef,
  useTrackerV2Domains,
  useTrackerV2FullWork,
  useTrackerV2Panel,
  useTrackerV2PanelSupported,
  useTrackerV2PlanDraft,
  useTrackerV2Write,
} from "~/state/trackerV2";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatDayAwareTimestamp } from "~/timestampFormat";

import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { PanelFold } from "./PanelFold";
import { NewTagForm } from "./TagEditor";
import { TrackerV2Notice } from "./TrackerV2Notice";
import { domainTags, needCount, outcomeLimit, WORK_STATUS_LABEL } from "./trackerV2.logic";
import { useMarkWorkSeen } from "./useMarkWorkSeen";
import { WorkLog } from "./WorkLog";
import { WorkMenu } from "./WorkMenu";
import { WorkNeeds } from "./WorkNeeds";
import { WorkOutcomes } from "./WorkOutcomes";
import { WorkPlan } from "./WorkPlan";

interface InspectorProps {
  environmentId: EnvironmentId;
  workId: string;
  /** The conversation this sits beside, which needs no link to itself. */
  besideThread?: ScopedThreadRef;
  actions?: ReactNode;
  onOpenWork: (workId: string) => void;
  onClose?: () => void;
}

/** The title row: whatever names the work, then its controls, spaced so touch targets stay apart. */
function TitleRow(props: {
  title: ReactNode;
  actions?: ReactNode;
  menu?: ReactNode;
  onClose: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">{props.title}</div>
      <div className="flex shrink-0 items-center gap-1 pointer-coarse:gap-4">
        {props.actions}
        {props.menu}
        {props.onClose ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Close work item`}
            onClick={props.onClose}
          >
            <XIcon aria-hidden />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Holds the shape of a loaded panel, so its text lands where the bars were. */
export function WorkPanelSkeleton(props: { actions?: ReactNode; onClose?: () => void }) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <TitleRow
          title={<Skeleton className="h-6 w-3/4" />}
          actions={props.actions}
          onClose={props.onClose}
        />
        <Skeleton className="my-1 h-4 w-1/3" />
      </div>
      <Skeleton className="h-5 w-2/5" />
      <div className="flex flex-col gap-1">
        <Skeleton className="h-5 w-12" />
        <Skeleton className="h-10 w-full" />
      </div>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-5 w-14" />
        {[0, 1, 2, 3, 4].map((row) => (
          <Skeleton key={row} className="h-9 w-full" />
        ))}
      </div>
      <div className="flex flex-col gap-1">
        <Skeleton className="h-5 w-12" />
        <Skeleton className="h-5 w-5/6" />
      </div>
    </div>
  );
}

function PanelHeader(props: InspectorProps & { work: TrackerV2WorkSummary; needsYou: boolean }) {
  const { environmentId, work } = props;
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const domains = useTrackerV2Domains(environmentId);
  const domain = domains.data?.domains.find((entry) => entry.id === work.domainId);
  const sessionThread = useSessionThreadRef(work.session);
  const [draft, setDraft] = useTrackerV2PlanDraft(environmentId, work.id);
  const [namingTag, setNamingTag] = useState(false);
  const updateTag = useTrackerV2Write(
    environmentId,
    trackerV2Environment.workUpdate,
    gt`Could not change the tag`,
  );
  const saveTag = (tag: string) => {
    if (tag !== "" && tag !== work.tag) void updateTag.run({ id: work.id, tag, actor: "eric" });
  };
  const isBesideItsThread =
    props.besideThread !== undefined && props.besideThread.threadId === work.session?.id;
  return (
    <header className="flex flex-col gap-1">
      <TitleRow
        title={<h2 className="font-semibold text-base leading-snug wrap-anywhere">{work.title}</h2>}
        actions={props.actions}
        menu={
          <WorkMenu
            environmentId={environmentId}
            work={work}
            tags={domainTags(domain?.tags ?? [], [work])}
            onNewTag={() => setNamingTag(true)}
            onTag={saveTag}
            onWritePlan={
              work.hasPlan || draft !== null ? null : () => setDraft({ base: "", text: "" })
            }
          />
        }
        onClose={props.onClose}
      />
      <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
        <span
          className={cn(
            props.needsYou &&
              (work.status === "blocked" || work.status === "waiting") &&
              "font-medium text-warning-foreground",
          )}
        >
          {resolve(WORK_STATUS_LABEL[work.status])}
        </span>
        <span aria-hidden>·</span>
        <span>{domain?.label ?? work.domainId}</span>
        {namingTag ? (
          <NewTagForm workTitle={work.title} onSave={saveTag} onClose={() => setNamingTag(false)} />
        ) : null}
        {isBesideItsThread || work.session === null ? null : sessionThread === null ? (
          <span>
            <T>
              Its conversation is on <Var>{work.session.host}</Var>
            </T>
          </span>
        ) : (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(sessionThread),
              })
            }
          >
            <MessageSquareIcon aria-hidden />
            <T>Open Conversation</T>
          </Button>
        )}
      </div>
    </header>
  );
}

/** A state and the result it reports are often logged together, in either order. */
const OUTDATED_AFTER_MS = 5 * 60_000;

/** What is true now: the hub's short line, with the whole summary one press away. */
function WorkNow(props: {
  now: string;
  nowAt: string;
  summary: string;
  /** The mark from when the panel was opened. */
  baseline: TrackerV2WorkPanelResult["seen"];
  results: TrackerV2WorkPanelResult["results"];
}) {
  const gt = useGT();
  const resolve = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const [all, setAll] = useState(false);
  const summary = props.summary.trim();
  const now = props.now.trim();
  const isNew = props.baseline !== null && Date.parse(props.nowAt) > Date.parse(props.baseline.at);
  const isOutdated = props.results.some(
    (outcome) =>
      !outcome.own && Date.parse(outcome.at) - Date.parse(props.nowAt) > OUTDATED_AFTER_MS,
  );
  const time = formatDayAwareTimestamp(props.nowAt, timestampFormat, nowMs, undefined, resolve);
  const holdsMore = now !== "" && summary !== "" && summary !== now;
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="font-medium text-sm">
          <T context="heading over what is true at the moment">Now</T>
        </h3>
        {now === "" ? null : (
          <p className="text-muted-foreground text-xs">
            {isNew ? (
              <span className="me-1.5 font-semibold text-info-foreground">
                <T context="marks a result that arrived since the last visit">New</T>
              </span>
            ) : null}
            {isOutdated
              ? gt`written ${{ time }}, before the results below`
              : gt`written ${{ time }}`}
          </p>
        )}
      </div>
      {now === "" && summary === "" ? (
        <p className="text-muted-foreground text-sm">
          <T>No summary recorded.</T>
        </p>
      ) : (
        <p className="whitespace-pre-line text-sm wrap-anywhere">
          {now === "" || (all && holdsMore) ? summary : now}
        </p>
      )}
      {holdsMore ? (
        <div className="-ms-2">
          <Button size="xs" variant="ghost-muted" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? (
              <T context="verb: show a shorter text">Less</T>
            ) : (
              <T context="verb: show the whole text">More</T>
            )}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function PanelBody(
  props: InspectorProps & {
    panel: TrackerV2WorkPanelResult;
    rows: number | null;
    loadingMore: boolean;
    onRows: (rows: number) => void;
    onRefresh: () => void;
  },
) {
  const { environmentId, workId, panel } = props;
  const { work } = panel;
  const [baseline] = useState(panel.seen);
  const [planUnfolded, setPlanUnfolded] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [draft] = useTrackerV2PlanDraft(environmentId, workId);
  const planOpen = planUnfolded || draft !== null;
  const full = useTrackerV2FullWork(environmentId, planOpen || logOpen ? workId : null);
  const threadRef = useSessionThreadRef(work.session);
  const latestId = panel.results.reduce((latest, outcome) => Math.max(latest, outcome.id), 0);
  const seenRef = useMarkWorkSeen(environmentId, workId, latestId);
  return (
    <div ref={seenRef} className="flex min-w-0 flex-col gap-5">
      <PanelHeader {...props} work={work} needsYou={needCount(panel) > 0} />
      <WorkNeeds
        environmentId={environmentId}
        panel={panel}
        onOpenWork={props.onOpenWork}
        onGrantSettled={props.onRefresh}
      />
      <WorkNow
        now={panel.now}
        nowAt={panel.nowAt}
        summary={work.summary}
        baseline={baseline}
        results={panel.results}
      />
      <WorkOutcomes
        environmentId={environmentId}
        threadRef={threadRef}
        panel={panel}
        baseline={baseline}
        rows={props.rows}
        loadingMore={props.loadingMore}
        onRows={props.onRows}
      />
      <section className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h3 className="font-medium text-sm">
            <T context="heading over what happens next">Next</T>
          </h3>
          {panel.next?.who === "eric" ? (
            <p className="text-warning-foreground text-xs">
              <T context="beside the next step">you do this</T>
            </p>
          ) : panel.next?.who === "agent" ? (
            <p className="text-muted-foreground text-xs">
              <T context="beside the next step">the agent does this</T>
            </p>
          ) : null}
        </div>
        {panel.next === null ? (
          <p className="text-muted-foreground text-sm">
            <T>No agent has written the next step.</T>
          </p>
        ) : (
          <p className="text-sm wrap-anywhere">{panel.next.text}</p>
        )}
      </section>
      <div className="flex min-w-0 flex-col gap-2">
        {full.error ? <TrackerV2Notice error={full.error} stale={full.data !== null} /> : null}
        {work.hasPlan || draft !== null ? (
          <PanelFold
            title={<T context="a work item's written plan">Plan</T>}
            aside={
              panel.planUpdatedAt === null ? undefined : (
                <T>
                  updated{" "}
                  <Var>
                    <RelativeTime timestamp={panel.planUpdatedAt} />
                  </Var>
                </T>
              )
            }
            open={planOpen}
            onToggle={draft === null ? () => setPlanUnfolded(!planUnfolded) : null}
          >
            {full.error && full.data === null && draft === null ? null : (
              <WorkPlan
                environmentId={environmentId}
                workId={workId}
                plan={full.data?.work.plan ?? null}
                threadRef={threadRef}
              />
            )}
          </PanelFold>
        ) : null}
        <PanelFold
          title={
            <T>
              Full log (<Var>{panel.eventCount}</Var>)
            </T>
          }
          open={logOpen}
          onToggle={() => setLogOpen(!logOpen)}
        >
          {full.error && full.data === null ? null : (
            <WorkLog
              environmentId={environmentId}
              events={full.data?.events ?? null}
              threadRef={threadRef}
            />
          )}
        </PanelFold>
      </div>
    </div>
  );
}

function SupportedInspector(props: InspectorProps) {
  const [rows, setRows] = useState<number | null>(null);
  const panel = useTrackerV2Panel(props.environmentId, props.workId, outcomeLimit(rows));
  return (
    <>
      {panel.error ? <TrackerV2Notice error={panel.error} stale={panel.data !== null} /> : null}
      {panel.data !== null ? (
        <PanelBody
          {...props}
          panel={panel.data}
          rows={rows}
          loadingMore={panel.isLoadingMore}
          onRows={setRows}
          onRefresh={panel.refresh}
        />
      ) : panel.error ? (
        <TitleRow title={null} actions={props.actions} onClose={props.onClose} />
      ) : (
        <WorkPanelSkeleton
          actions={props.actions}
          {...(props.onClose === undefined ? {} : { onClose: props.onClose })}
        />
      )}
    </>
  );
}

/** One work item, readable in seconds: what needs Eric, what is true, what got done, what is next. */
export function TrackerV2Inspector(props: InspectorProps) {
  const supported = useTrackerV2PanelSupported(props.environmentId);
  return (
    // Positioned, so its visually hidden text cannot stretch and scroll the page around it.
    <div className="scrollbar-gutter-both relative h-full min-h-0 min-w-0 overflow-y-auto">
      <div className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-5 p-4">
        {supported ? (
          <SupportedInspector {...props} />
        ) : (
          <TitleRow
            title={
              <Alert variant="notice">
                <AlertDescription>
                  <T>This machine needs a newer T3 Code to show its work here.</T>
                </AlertDescription>
              </Alert>
            }
            actions={props.actions}
            onClose={props.onClose}
          />
        )}
      </div>
    </div>
  );
}
