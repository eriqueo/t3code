import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ScopedThreadRef, TrackerWorkSummary } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import {
  useSidebarPortfolio,
  useTrackerEnvironmentId,
  useTrackerThreadRecords,
} from "../../state/tracker";
import { resolveProjectExpanded, useUiStateStore } from "../../uiStateStore";
import type { SidebarSection } from "../Sidebar.logic";
import {
  SidebarDomainFolderHeader,
  sidebarDomainRowId,
} from "../sidebar/SidebarProjectFolderHeader";
import { TopStatusIcon } from "../sidebar/SidebarThreadRow";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import {
  pinnedTrackerRowLabel,
  trackerSidebarBranches,
  type TrackerSidebarBranch,
} from "./trackerSidebar.logic";

/** A tracker domain or subdomain heading over active threads and work that has no thread. */
export interface TrackerSidebarFolder extends TrackerSidebarBranch<EnvironmentThreadShell> {
  readonly rowId: string;
  readonly parentRow: string | null;
  readonly expansionKeys: readonly string[];
  readonly collapsed: boolean;
  readonly hiddenThreads: readonly EnvironmentThreadShell[];
  readonly hiddenWorks: readonly TrackerWorkSummary[];
  readonly hiddenNeedsAttention: boolean;
}

const threadShellKey = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

// Kept with the project folders' open state, under keys no project key can take.
function domainExpansionKey(domain: string | null): string {
  return `tracker-domain:${domain ?? ""}`;
}

/**
 * The folder sidebar's tracker domains. `folders` stays null, and the project folders show,
 * until a hub has answered.
 */
export function useTrackerSidebar(input: {
  readonly environmentIds: readonly EnvironmentId[];
  /** The sidebar is in folder mode. */
  readonly enabled: boolean;
  /** Filtered to some projects, so work without a thread stays out. */
  readonly scoped: boolean;
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly routeThreadKey: string | null;
}) {
  const { enabled, scoped, activeThreads, routeThreadKey } = input;
  const messages = useMessages();
  const records = useTrackerThreadRecords(input.environmentIds);
  const grouped = enabled && records !== null;
  const hub = useTrackerEnvironmentId();
  const portfolio = useSidebarPortfolio(grouped && !scoped ? hub : null);
  const preferredOrder = useClientSettings((settings) => settings.sidebarDomainOrder);
  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const setProjectExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const [needsYouChosen, setNeedsYou] = useState(false);
  const canFilter = grouped && portfolio !== null;
  const needsYou = canFilter && needsYouChosen;
  const recordOf = (thread: EnvironmentThreadShell) => records?.get(threadShellKey(thread)) ?? null;
  const workById = new Map((portfolio?.works ?? []).map((work) => [work.id, work] as const));
  // For display and search only; a custom title (a support case, say) stays.
  const titleFor = (thread: EnvironmentThreadShell) => {
    const record = recordOf(thread);
    if (!record?.workId || thread.title !== record.workId) return undefined;
    return record.workTitle ?? workById.get(record.workId)?.title;
  };
  const branches = grouped
    ? trackerSidebarBranches(
        activeThreads,
        recordOf,
        portfolio,
        preferredOrder,
        needsYou,
        messages,
        (thread) => (thread.pendingDecisionCount ?? 0) > 0,
      )
    : [];
  const domainIds = branches.flatMap((branch) =>
    branch.subdomain === null && branch.domain !== null ? [branch.domain] : [],
  );
  const isCollapsed = (keys: readonly string[]) =>
    !resolveProjectExpanded(projectExpandedById, keys);

  const folders = !grouped
    ? null
    : branches
        .filter((branch) => !branch.subdomain || !isCollapsed([domainExpansionKey(branch.domain)]))
        .map((branch): TrackerSidebarFolder => {
          const root = sidebarDomainRowId(branch.domain);
          const expansionKeys = [
            domainExpansionKey(branch.domain) + (branch.subdomain ? `/${branch.subdomain}` : ""),
          ];
          const collapsed = isCollapsed(expansionKeys);
          // A closed domain stands for its subdomains too.
          const covered =
            collapsed && branch.subdomain === null
              ? branches.filter((child) => child.domain === branch.domain)
              : [branch];
          const threads = covered.flatMap((child) => child.threads);
          const works = covered.flatMap((child) => child.works);
          const isRoute = (thread: EnvironmentThreadShell) =>
            threadShellKey(thread) === routeThreadKey;
          const hiddenThreads = collapsed ? threads.filter((thread) => !isRoute(thread)) : [];
          const hiddenWorks = collapsed ? works : [];
          return {
            ...branch,
            rowId: branch.subdomain ? `${root}/${branch.subdomain}` : root,
            parentRow: branch.subdomain ? root : null,
            expansionKeys,
            collapsed,
            // A closed folder still shows the open thread, and hints at the rest.
            threads: collapsed ? threads.filter(isRoute) : threads,
            works,
            hiddenThreads,
            hiddenWorks,
            hiddenNeedsAttention:
              hiddenWorks.some((work) => work.waitingOnYou) ||
              hiddenThreads.some((thread) => {
                if ((thread.pendingDecisionCount ?? 0) > 0) return true;
                const workId = recordOf(thread)?.workId;
                return workId ? workById.get(workId)?.waitingOnYou === true : false;
              }),
          };
        });

  return {
    folders,
    domainIds,
    needsYou,
    setNeedsYou,
    canFilter,
    /** The list has something to show even with no threads in it. */
    hasRows: canFilter || (folders !== null && folders.length > 0),
    layoutKey:
      folders?.map((folder) => `${folder.rowId}:${folder.threads.length}`).join("\n") ?? "",
    threadKeyByWorkId: new Map(
      Array.from(records ?? [], ([key, record]) => [record.workId, key] as const),
    ),
    toggleFolder: (folder: TrackerSidebarFolder) =>
      setProjectExpanded(folder.expansionKeys, isCollapsed(folder.expansionKeys)),
    moveDomain: (domain: string, direction: number) => {
      const neighbor = domainIds[domainIds.indexOf(domain) + direction];
      if (!neighbor) return;
      const order = [...new Set([...preferredOrder, ...domainIds])];
      const index = order.indexOf(domain);
      const other = order.indexOf(neighbor);
      [order[index], order[other]] = [neighbor, domain];
      void updateClientSettings({ sidebarDomainOrder: order });
    },
    titleFor,
    /** What a thread row shows about its record; `folder` is the heading it sits under. */
    rowProps: (
      thread: EnvironmentThreadShell,
      section: SidebarSection,
      folder: TrackerSidebarFolder | undefined,
    ) => {
      const record = recordOf(thread);
      const workId = record?.workId ?? null;
      const pinned = grouped && section === "pinned";
      const trackerGrouped = pinned || folder !== undefined;
      const trackerRoot =
        folder !== undefined &&
        folder.subdomain === null &&
        folder.orchestratorWorkId != null &&
        workId === folder.orchestratorWorkId;
      return {
        trackerGrouped,
        trackerTitle: titleFor(thread),
        trackerLabel: pinned
          ? pinnedTrackerRowLabel(record)
          : trackerRoot
            ? messages(msg({ context: "tracker domain role" })`Orchestrator`)
            : null,
        trackerRoot,
        trackerNeedsYou:
          trackerGrouped && workId !== null && workById.get(workId)?.waitingOnYou === true,
      };
    },
  };
}

type TrackerSidebar = ReturnType<typeof useTrackerSidebar>;

/** The list items of the tracker's domains, or none while the project folders show. */
export function trackerFolderItems(
  tracker: TrackerSidebar,
  navigateToThread: (threadRef: ScopedThreadRef) => unknown,
  renderThread: (thread: EnvironmentThreadShell, folder: TrackerSidebarFolder) => ReactNode,
): ReactNode[] {
  if (tracker.folders === null) return [];
  const { domainIds, moveDomain, needsYou, setNeedsYou, threadKeyByWorkId, toggleFolder } = tracker;
  const mover = (folder: TrackerSidebarFolder, direction: -1 | 1) => {
    const { domain } = folder;
    if (!domain || folder.subdomain) return undefined;
    return domainIds[domainIds.indexOf(domain) + direction] === undefined
      ? undefined
      : () => moveDomain(domain, direction);
  };
  const items: ReactNode[] = [];
  if (tracker.canFilter) {
    items.push(
      <li key="filter-tracker">
        <button
          type="button"
          aria-pressed={needsYou}
          className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-sidebar-row-hover aria-pressed:bg-accent"
          onClick={() => setNeedsYou(!needsYou)}
        >
          <T>Needs you</T>
        </button>
      </li>,
    );
  }
  for (const folder of tracker.folders) {
    items.push(
      <SidebarDomainFolderHeader
        key={folder.rowId}
        domain={folder.domain}
        label={folder.label}
        collapsed={folder.collapsed}
        hiddenThreads={folder.hiddenThreads}
        hiddenWorksCount={folder.hiddenWorks.length}
        hiddenNeedsAttention={folder.hiddenNeedsAttention}
        subdomain={folder.subdomain}
        parentRow={folder.parentRow}
        rowId={folder.rowId}
        moveUp={mover(folder, -1)}
        moveDown={mover(folder, 1)}
        onToggle={() => toggleFolder(folder)}
      />,
    );
    if (!folder.collapsed) {
      for (const work of folder.works) {
        const threadKey = threadKeyByWorkId.get(work.id);
        const threadRef = threadKey && !needsYou ? parseScopedThreadKey(threadKey) : null;
        items.push(
          <TrackerWorkRow
            key={`work:${work.id}`}
            work={work}
            parentRow={folder.rowId}
            isOrchestrator={folder.subdomain === null && folder.orchestratorWorkId === work.id}
            onOpenThread={threadRef ? () => void navigateToThread(threadRef) : undefined}
          />,
        );
      }
    }
    for (const thread of folder.threads) items.push(renderThread(thread, folder));
  }
  return items;
}

/** Work with no active row of its own: it opens its conversation, or its Tracker page. */
function TrackerWorkRow(props: {
  work: TrackerWorkSummary;
  parentRow: string;
  isOrchestrator: boolean;
  onOpenThread: (() => void) | undefined;
}) {
  const { work, isOrchestrator } = props;
  const gt = useGT();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const workName = work.title && work.title !== work.id ? `${work.title}, ${work.id}` : work.id;
  // A row without a thread has no run state of its own, only the hub's.
  const workingLabel =
    work.pulseState === "running" ? gt({ context: "thread status" })`Working` : null;
  const showWork = () => {
    if (isMobile) setOpenMobile(false);
    void router.navigate({ to: "/tracker", search: { work: work.id } });
  };
  return (
    <li className={cn("flex items-center", isOrchestrator ? "ps-3" : "ps-5")}>
      <SharedTooltipTrigger
        label={`${work.title} · ${work.id}`}
        disabled={!work.title || work.title === work.id}
        render={
          <button
            type="button"
            data-sidebar-row={`work:${work.id}`}
            data-sidebar-parent={props.parentRow}
            aria-label={workingLabel ? `${workName}, ${workingLabel}` : workName}
            className="flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-(--control-radius) px-2.5 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={props.onOpenThread ?? showWork}
          />
        }
      >
        <span className="min-w-0 line-clamp-2 leading-4">{work.title || work.id}</span>
        {isOrchestrator ? (
          <span className="shrink-0 text-2xs text-sidebar-muted-foreground">
            <T context="tracker domain role">Orchestrator</T>
          </span>
        ) : null}
        {workingLabel ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-info-foreground">
            <TopStatusIcon icon="working" className="size-3" />
            {workingLabel}
          </span>
        ) : null}
      </SharedTooltipTrigger>
      {work.waitingOnYou && (
        <button
          type="button"
          className="shrink-0 cursor-pointer pe-2 text-xs text-warning-foreground hover:underline"
          onClick={showWork}
        >
          <T>Needs you</T>
        </button>
      )}
    </li>
  );
}
