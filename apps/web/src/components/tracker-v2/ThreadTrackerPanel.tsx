import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PanelTopOpenIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { useThreadTrackerV2Work } from "~/state/trackerV2";

import { TrackerPanel } from "../tracker/TrackerPanel";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { TrackerV2Inspector } from "./TrackerV2Inspector";
import { TrackerV2Notice } from "./TrackerV2Notice";
import { UnlinkedThreadPanel } from "./UnlinkedThreadPanel";

/**
 * A conversation's Tracker tab: its work item, or a way to link one. The older panel shows only
 * while the hub is out of reach.
 */
export function ThreadTrackerPanel(props: {
  threadRef: ScopedThreadRef;
  onSendToConversation: ComponentProps<typeof TrackerPanel>["onSendToConversation"];
}) {
  const { threadRef } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const work = useThreadTrackerV2Work(threadRef);

  if (work.status === "checking") return <Skeleton className="m-4 h-64" />;
  if (work.status === "unavailable") return <TrackerPanel {...props} />;
  if (work.status === "failed") {
    return (
      <div className="p-4">
        <TrackerV2Notice error={work.error} stale={false} />
      </div>
    );
  }
  if (work.status === "unlinked") return <UnlinkedThreadPanel threadRef={threadRef} />;
  const { workId } = work;
  return (
    <TrackerV2Inspector
      key={workId}
      environmentId={threadRef.environmentId}
      workId={workId}
      besideThread={threadRef}
      actions={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Open Tracker`}
          onClick={() => void navigate({ to: "/tracker", search: { work: workId } })}
        >
          <PanelTopOpenIcon aria-hidden />
        </Button>
      }
    />
  );
}
