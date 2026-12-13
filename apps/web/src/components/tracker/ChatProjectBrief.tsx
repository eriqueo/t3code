import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useTrackerThreadProject, useTrackerWork } from "~/state/tracker";
import {
  currentPhase,
  doneDecidingText,
  projectStatus,
  projectUpdate,
  trackerSummary,
} from "./tracker.logic";

/** Read the linked record in this thread's environment. Never insert a message into history. */
export function ChatProjectBrief(props: { threadRef: ScopedThreadRef; panelOpen: boolean }) {
  const { environmentId, threadId } = props.threadRef;
  const project = useTrackerThreadProject(environmentId, threadId);
  const { value: work, error } = useTrackerWork(environmentId, project?.id ?? null);
  const resolve = useMessages();
  if (project && error && !props.panelOpen)
    return (
      <p role="status" className="px-4 py-2 text-sm">
        <T>Tracker hub not reachable</T>
      </p>
    );
  if (
    !work ||
    error ||
    work.id !== project?.id ||
    work.thread?.threadId !== threadId ||
    work.thread.host !== work.host ||
    work.status !== "active"
  )
    return null;
  const phase = currentPhase(work.phases);
  const status = projectStatus(work, resolve);
  const ask =
    work.cards.find((card) => card.status === "open")?.title ??
    (work.waitingOnYou ? phase?.wait : null);
  const update = work.handoff.waiting ? doneDecidingText(work, resolve) : projectUpdate(work).text;
  const focus = ask || update || phase?.title || trackerSummary(work);
  const more = [
    trackerSummary(work),
    work.goal,
    update,
    phase?.title,
    work.briefs.find((brief) => brief.fixed?.length)?.fixed?.[0]?.detail,
  ].filter((line, index, lines) => line && line !== focus && lines.indexOf(line) === index);
  const heading = (
    <>
      <span className="font-medium">{work.title}</span>
      <span className="text-xs text-muted-foreground">{status.label}</span>
      {work.progress.total > 0 ? (
        <span className="text-xs tabular-nums text-muted-foreground">
          {work.progress.done}/{work.progress.total}
        </span>
      ) : null}
    </>
  );
  return (
    <div
      data-chat-project={work.id}
      className="max-h-[30dvh] shrink-0 overflow-y-auto border-b border-border px-4 py-2 text-sm break-words sm:px-6"
    >
      {more.length ? (
        <details key={work.id} className="group/brief">
          <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-3">
            {heading}
            <ChevronRightIcon className="ml-auto size-3.5 self-center group-open/brief:rotate-90" />
            {focus ? <span className="w-full text-muted-foreground">{focus}</span> : null}
          </summary>
          {more.map((line) => (
            <p key={line} className="pt-2">
              {line}
            </p>
          ))}
        </details>
      ) : (
        <div className="flex flex-wrap items-baseline gap-x-3">
          {heading}
          {focus ? <p className="w-full">{focus}</p> : null}
        </div>
      )}
    </div>
  );
}
