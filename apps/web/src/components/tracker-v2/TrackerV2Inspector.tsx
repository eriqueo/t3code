import type { EnvironmentId, ScopedThreadRef, TrackerV2Event } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { ArchiveIcon, MessageSquareIcon, UnlinkIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { requestConfirmDialog } from "~/confirmDialog";
import {
  trackerV2Environment,
  useSessionThreadRef,
  useTrackerV2Domains,
  useTrackerV2Work,
  useTrackerV2Write,
} from "~/state/trackerV2";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AskCard } from "./AskCard";
import { TagEditor } from "./TagEditor";
import { TrackerV2Notice } from "./TrackerV2Notice";
import {
  ACTOR_LABEL,
  domainTags,
  eventRefMarkdown,
  WORK_STATUS_LABEL,
  WORK_STATUSES,
} from "./trackerV2.logic";
import { WorkPlan } from "./WorkPlan";

function ActivityLog(props: {
  environmentId: EnvironmentId;
  events: readonly TrackerV2Event[];
  threadRef: ScopedThreadRef | null;
}) {
  const resolve = useMessages();
  const newestFirst = props.events.toSorted((left, right) => right.id - left.id);
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-medium text-sm">
        <T>Activity</T>
      </h3>
      {newestFirst.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <T>Nothing logged yet.</T>
        </p>
      ) : (
        <ol className="flex flex-col gap-3">
          {newestFirst.map((event) => (
            <li key={event.id} className="flex min-w-0 flex-col gap-0.5 text-sm">
              <p className="wrap-anywhere">{event.summary}</p>
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-muted-foreground text-xs">
                <span>{resolve(ACTOR_LABEL[event.actor])}</span>
                <time dateTime={event.at}>
                  {formatRelativeTimeLabel(event.at, undefined, resolve)}
                </time>
                {event.refs.length > 0 ? (
                  <ChatMarkdown
                    text={event.refs.map(eventRefMarkdown).join(" · ")}
                    cwd={undefined}
                    environmentId={props.environmentId}
                    threadRef={props.threadRef ?? undefined}
                    className="text-xs"
                  />
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function HeaderAction(props: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={props.label}
            disabled={props.disabled}
            onClick={props.onClick}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup>{props.label}</TooltipPopup>
    </Tooltip>
  );
}

/** One work item: its open questions, the shared plan and its log, all editable in place. */
export function TrackerV2Inspector(props: {
  environmentId: EnvironmentId;
  workId: string;
  /** The conversation this sits beside, which needs no link to itself. */
  besideThread?: ScopedThreadRef;
  actions?: ReactNode;
  onClose?: () => void;
}) {
  const { environmentId, workId } = props;
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const detail = useTrackerV2Work(environmentId, workId);
  const domains = useTrackerV2Domains(environmentId);
  const update = useTrackerV2Write(
    environmentId,
    trackerV2Environment.workUpdate,
    gt`Could not change the status`,
  );
  const unlink = useTrackerV2Write(
    environmentId,
    trackerV2Environment.workUpdate,
    gt`Could not unlink the conversation`,
  );
  const archive = useTrackerV2Write(
    environmentId,
    trackerV2Environment.workUpdate,
    gt`Could not archive the work`,
  );
  const work = detail.data?.work ?? null;
  const sessionThread = useSessionThreadRef(work?.session ?? null);
  const domain = domains.data?.domains.find((entry) => entry.id === work?.domainId);
  const openAsks = detail.data?.asks.filter((ask) => ask.state === "open") ?? [];
  const confirmArchive = async (title: string) => {
    const approved = await requestConfirmDialog(
      gt`Archive “${{ title }}”? It leaves the work list and becomes Done. Show Done lists it again.`,
    );
    if (approved === true) await archive.run({ id: workId, status: "done", actor: "eric" });
  };
  const isBesideItsThread =
    props.besideThread !== undefined && props.besideThread.threadId === work?.session?.id;

  return (
    <div className="scrollbar-gutter-both h-full min-h-0 min-w-0 overflow-y-auto">
      <div className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-6 p-4">
        {detail.error ? <TrackerV2Notice error={detail.error} stale={work !== null} /> : null}
        {work === null ? (
          detail.error ? null : (
            <Skeleton className="h-64 w-full" />
          )
        ) : (
          <>
            <header className="flex flex-col gap-2">
              <div className="flex items-start gap-2">
                <h2 className="min-w-0 flex-1 font-semibold text-base leading-snug wrap-anywhere">
                  {work.title}
                </h2>
                {props.actions}
                {work.session === null ? null : (
                  <HeaderAction
                    label={gt`Unlink Conversation`}
                    disabled={unlink.disabled}
                    onClick={() => void unlink.run({ id: work.id, session: null, actor: "eric" })}
                  >
                    <UnlinkIcon aria-hidden />
                  </HeaderAction>
                )}
                {work.status === "done" ? null : (
                  <HeaderAction
                    label={gt`Archive Work`}
                    disabled={archive.disabled}
                    onClick={() => void confirmArchive(work.title)}
                  >
                    <ArchiveIcon aria-hidden />
                  </HeaderAction>
                )}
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
              {work.summary ? (
                <p className="text-muted-foreground text-sm wrap-anywhere">{work.summary}</p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground text-xs">
                  {domain?.label ?? work.domainId}
                </span>
                <div>
                  <Select
                    value={work.status}
                    disabled={update.disabled}
                    onValueChange={(status) => {
                      if (status !== null && status !== work.status) {
                        void update.run({ id: work.id, status, actor: "eric" });
                      }
                    }}
                  >
                    <SelectTrigger size="xs" variant="ghost" aria-label={gt`Status`}>
                      <SelectValue>{resolve(WORK_STATUS_LABEL[work.status])}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {WORK_STATUSES.map((status) => (
                        <SelectItem key={status} value={status}>
                          {resolve(WORK_STATUS_LABEL[status])}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
                <TagEditor
                  environmentId={environmentId}
                  work={work}
                  tags={domainTags(domain?.tags ?? [], [work])}
                />
                {isBesideItsThread || work.session === null ? null : sessionThread === null ? (
                  <span className="text-muted-foreground text-xs">
                    <T>
                      Conversation on <Var>{work.session.host}</Var>, not loaded here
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
            {openAsks.length > 0 ? (
              <ul className="flex flex-col gap-3" aria-label={gt`Open questions`}>
                {openAsks.map((ask) => (
                  <li key={ask.id}>
                    <AskCard environmentId={environmentId} ask={ask} />
                  </li>
                ))}
              </ul>
            ) : null}
            <WorkPlan environmentId={environmentId} work={work} threadRef={sessionThread} />
            <ActivityLog
              environmentId={environmentId}
              events={detail.data?.events ?? []}
              threadRef={sessionThread}
            />
          </>
        )}
      </div>
    </div>
  );
}
