import { createFileRoute } from "@tanstack/react-router";

import { TrackerV2Workspace } from "../components/tracker-v2/TrackerV2Workspace";
import { TrackerV2Notice } from "../components/tracker-v2/TrackerV2Notice";
import { SidebarInset } from "../components/ui/sidebar";
import { Skeleton } from "../components/ui/skeleton";
import { useTrackerV2Checking, useTrackerV2EnvironmentId } from "../state/trackerV2";

export interface TrackerSearch {
  /** Shows the inbox in place of a domain's work. */
  tab?: "inbox";
  domain?: string;
  /** Only this tag's work; absent shows all. */
  tag?: string;
  /** Splits the list into one section per tag. */
  grouped?: true;
  /** Adds finished work to the list. */
  done?: true;
  /** The open work item. */
  work?: string;
}

const text = (value: unknown, max: number) =>
  typeof value === "string" && value !== "" ? value.slice(0, max) : undefined;

function TrackerRoute() {
  const environmentId = useTrackerV2EnvironmentId();
  const checking = useTrackerV2Checking();
  if (environmentId !== null) {
    return <TrackerV2Workspace key={environmentId} environmentId={environmentId} />;
  }
  if (checking) {
    return (
      <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <Skeleton className="mx-6 mt-12 h-64" />
      </SidebarInset>
    );
  }
  return (
    <SidebarInset>
      <div className="p-4">
        <TrackerV2Notice stale={false} />
      </div>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/tracker")({
  validateSearch: (raw: Record<string, unknown>): TrackerSearch => {
    const domain = text(raw.domain, 128);
    const tag = text(raw.tag, 128);
    const work = text(raw.work, 256);
    return {
      ...(raw.tab === "inbox" ? { tab: "inbox" as const } : {}),
      ...(domain === undefined ? {} : { domain }),
      ...(tag === undefined ? {} : { tag }),
      ...(raw.grouped === true ? { grouped: true as const } : {}),
      ...(raw.done === true ? { done: true as const } : {}),
      ...(work === undefined ? {} : { work }),
    };
  },
  component: TrackerRoute,
});
