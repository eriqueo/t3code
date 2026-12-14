import { useGT } from "gt-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { KanbanSquareIcon, MessageSquareIcon, RefreshCwIcon, SettingsIcon } from "lucide-react";
import { memo, useSyncExternalStore } from "react";

import { useHiddenNavigationEntries } from "../hooks/useHiddenNavigationEntries";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { cn } from "../lib/utils";
import { usePullRequestsSupported } from "../state/environments";
import { useTrackerEnvironmentId } from "../state/tracker";
import { PullRequestGlyph } from "./pullRequest/pullRequestIcons";
import { readPullRequestListPreferences } from "./pullRequest/pullRequestListPreferences";
import { isAppModalPage, useNavigateToMainApp } from "./sidebar/mainAppLocation";
import { useMobileSidebarSheetMounted, useSidebar } from "./ui/sidebar";

function subscribeToViewportHeight(onChange: () => void): () => void {
  const vv = window.visualViewport;
  if (!vv) return () => {};
  vv.addEventListener("resize", onChange);
  return () => vv.removeEventListener("resize", onChange);
}

function readSoftKeyboardOpen(): boolean {
  if (typeof window === "undefined" || !window.visualViewport) return false;
  return window.visualViewport.height < window.innerHeight * 0.78;
}

function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (window.navigator as { standalone?: boolean }).standalone === true
  );
}

export const MobileBottomNav = memo(function MobileBottomNav() {
  const gt = useGT();
  const isNarrow = useMediaQuery("(width < 48rem)");
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  const keyboardOpen = useSyncExternalStore(
    subscribeToViewportHeight,
    readSoftKeyboardOpen,
    () => false,
  );
  const { setOpenMobile } = useSidebar();
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const pathname = useLocation({ select: (location) => location.pathname });
  const trackerEnvironmentId = useTrackerEnvironmentId();
  const pullRequestsSupported = usePullRequestsSupported();
  const [hiddenEntries] = useHiddenNavigationEntries();

  if (!isNarrow || mobileSidebarSheetMounted || keyboardOpen || isAppModalPage(pathname)) {
    return null;
  }

  const onTracker = pathname === "/tracker" || pathname.startsWith("/tracker/");
  const onPullRequests = pathname === "/pull-requests" || pathname.startsWith("/pull-requests/");
  const onThreads = !onTracker && !onPullRequests && pathname !== "/issues";
  const standalone = isStandalonePwa();

  return (
    <nav
      aria-label={gt`Primary navigation`}
      data-mobile-bottom-nav=""
      className="flex shrink-0 items-stretch border-t border-border/80 bg-background/95 pb-safe backdrop-blur-md md:hidden"
    >
      <button
        type="button"
        aria-current={onThreads ? "page" : undefined}
        onClick={() => {
          if (onThreads) {
            setOpenMobile(true);
          } else {
            void navigateToMainApp();
          }
        }}
        className={cn(
          "flex min-h-13 flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-2xs font-medium transition-colors",
          onThreads ? "text-foreground" : "text-muted-foreground hover:text-foreground",
        )}
      >
        <MessageSquareIcon className="size-5 shrink-0" />
        <span className="truncate">{gt`Threads`}</span>
      </button>

      {trackerEnvironmentId !== null ? (
        <button
          type="button"
          aria-current={onTracker ? "page" : undefined}
          onClick={() => void navigate({ to: "/tracker" })}
          className={cn(
            "flex min-h-13 flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-2xs font-medium transition-colors",
            onTracker ? "text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <KanbanSquareIcon className="size-5 shrink-0" />
          <span className="truncate">
            {gt({ context: "sidebar link to the project tracker" })`Tracker`}
          </span>
        </button>
      ) : null}

      {pullRequestsSupported && !hiddenEntries.includes("pullRequests") ? (
        <button
          type="button"
          aria-current={onPullRequests ? "page" : undefined}
          onClick={() =>
            void navigate({
              to: "/pull-requests",
              search: readPullRequestListPreferences(),
            })
          }
          className={cn(
            "flex min-h-13 flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-2xs font-medium transition-colors",
            onPullRequests ? "text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <span className="flex size-5 items-center justify-center">
            <PullRequestGlyph.pullRequest />
          </span>
          <span className="truncate">{gt`PRs`}</span>
        </button>
      ) : null}

      <button
        type="button"
        onClick={() => void navigate({ to: "/settings" })}
        className="flex min-h-13 flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <SettingsIcon className="size-5 shrink-0" />
        <span className="truncate">{gt`Settings`}</span>
      </button>

      {standalone ? (
        <button
          type="button"
          aria-label={gt`Refresh`}
          onClick={() => window.location.reload()}
          className="flex min-h-13 flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <RefreshCwIcon className="size-5 shrink-0" />
          <span className="truncate">{gt`Refresh`}</span>
        </button>
      ) : null}
    </nav>
  );
});
