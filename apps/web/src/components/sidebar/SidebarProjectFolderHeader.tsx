import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { ContextMenuSource } from "@t3tools/contracts";
import { ArrowUpIcon, ArrowDownIcon, PlusIcon, ChevronDownIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "project folder status, read after its name" })`, needs you`,
  failed: msg({ context: "project folder status, read after its name" })`, failed`,
  unread: msg({ context: "project folder status, read after its name" })`, done`,
  working: msg({ context: "project folder status, read after its name" })`, working`,
} as const;

/** The folder's sidebar tree row; its thread rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

/** The tracker domain heading's sidebar tree row; "Not tracked" has no domain. */
export function sidebarDomainRowId(domain: string | null) {
  return domain === null ? "domain-untracked" : `domain:${domain}`;
}

/** The status dot a closed heading shows for the most urgent thread it hides. */
function useHiddenThreadsDot(collapsed: boolean, hiddenThreads: readonly EnvironmentThreadShell[]) {
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  return collapsed
    ? resolveSidebarFolderDot(
        hiddenThreads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        })),
      )
    : null;
}

/**
 * A tracker domain heading in the boring sidebar. It folds like a project folder and,
 * while closed, shows the hidden count and status dot; it has no icon and no new-thread
 * button, since a domain is not a place on disk.
 */
export const SidebarDomainFolderHeader = memo(function SidebarDomainFolderHeader(props: {
  domain: string | null;
  label: string;
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  hiddenWorksCount?: number | undefined;
  hiddenNeedsAttention?: boolean | undefined;
  rowId: string;
  parentRow: string | null;
  subdomain: string | null;
  moveUp?: (() => void) | undefined;
  moveDown?: (() => void) | undefined;
  onToggle: () => void;
}) {
  const { collapsed, hiddenThreads } = props;
  const gt = useGT();
  const resolve = useMessages();
  const threadDot = useHiddenThreadsDot(collapsed, hiddenThreads);
  const dot = collapsed && props.hiddenNeedsAttention ? "attention" : threadDot;
  const hiddenCount = hiddenThreads.length + (props.hiddenWorksCount ?? 0);
  return (
    <li
      data-testid={props.subdomain ? "sidebar-subdomain-folder" : "sidebar-domain-folder"}
      className={cn(
        "group/domain relative flex list-none items-center",
        props.subdomain ? "ms-2 border-s border-sidebar-border" : "mt-2 first:mt-0",
      )}
    >
      <button
        type="button"
        data-sidebar-row={props.rowId}
        data-sidebar-parent={props.parentRow ?? undefined}
        aria-expanded={!collapsed}
        onClick={props.onToggle}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.subdomain ? "h-6 pointer-coarse:min-h-11" : "h-8",
        )}
      >
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            props.subdomain
              ? "text-2xs font-normal text-sidebar-muted-foreground"
              : "text-sm font-semibold tracking-wide text-sidebar-foreground uppercase",
          )}
        >
          {props.label}
        </span>
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{resolve(FOLDER_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        {collapsed && hiddenCount > 0 ? (
          <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground">
            {hiddenCount}
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      {(props.moveUp || props.moveDown) && (
        <span className="flex opacity-60 sm:opacity-0 sm:group-hover/domain:opacity-100 sm:group-focus-within/domain:opacity-100">
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={!props.moveUp}
            onClick={props.moveUp}
            aria-label={gt`Move ${{ domain: props.label }} up`}
          >
            <ArrowUpIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={!props.moveDown}
            onClick={props.moveDown}
            aria-label={gt`Move ${{ domain: props.label }} down`}
          >
            <ArrowDownIcon />
          </Button>
        </span>
      )}
    </li>
  );
});

/**
 * A project folder in the boring sidebar. It reads like a shelf header: a trailing
 * count and chevron, with the count only while closed and a status dot whenever hidden
 * threads need you.
 */
export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  onToggle: (group: SidebarProjectSnapshot) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group, collapsed, hiddenThreads } = props;
  const rowId = sidebarFolderRowId(group.projectKey);
  const dot = useHiddenThreadsDot(collapsed, hiddenThreads);
  const hasCount = hiddenThreads.length > 0;
  return (
    <li
      data-testid="sidebar-project-folder"
      className="group/project-folder relative mt-2 list-none first:mt-0"
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        data-project-folder={group.projectKey}
        aria-expanded={!collapsed}
        onClick={() => props.onToggle(group)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            group,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-thread-move-over:bg-sidebar-row-hover data-thread-move-over:ring-1 data-thread-move-over:ring-inset data-thread-move-over:ring-primary/70"
      >
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="size-4 shrink-0"
        />
        <span
          className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90"
          dir={textDirection(group.displayName)}
        >
          {group.displayName}
        </span>
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        {/* Widens to the new-thread button while it shows; empty, it also gives back its flex gap. */}
        <span
          className={cn(
            "flex min-w-0 shrink-0 justify-end group-hover/project-folder:min-w-4 group-has-[[data-sidebar-action-for]:focus]/project-folder:min-w-4 pointer-coarse:min-w-4",
            !hasCount &&
              "-ml-2.5 group-hover/project-folder:ml-0 group-has-[[data-sidebar-action-for]:focus]/project-folder:ml-0 pointer-coarse:ml-0",
          )}
        >
          {hasCount ? (
            <span className="text-xs tabular-nums text-sidebar-muted-foreground group-hover/project-folder:invisible group-has-[[data-sidebar-action-for]:focus]/project-folder:invisible pointer-coarse:invisible">
              {hiddenThreads.length}
            </span>
          ) : null}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      {/* Sits over the count, which hides on hover or focus, and left of the chevron. */}
      <span className="absolute inset-y-0 right-6 flex items-center opacity-0 focus-within:opacity-100 group-hover/project-folder:opacity-100 pointer-coarse:opacity-100">
        <SharedTooltipTrigger
          render={
            <Button
              data-sidebar-action-for={rowId}
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`New thread in ${{ project: group.displayName }}`}
              onClick={() => props.onNewThread(group)}
            />
          }
          label={
            <>
              <T>
                New thread in <Var>{group.displayName}</Var>
              </T>
            </>
          }
        >
          <PlusIcon aria-hidden />
        </SharedTooltipTrigger>
      </span>
    </li>
  );
});
