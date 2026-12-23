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

/**
 * A conversation's Tracker tab: its work item, or the older panel when no item names this
 * conversation or the hub is out.
 */
export function ThreadTrackerPanel(props: {
  threadRef: ScopedThreadRef;
  onSendToConversation: ComponentProps<typeof TrackerPanel>["onSendToConversation"];
}) {
  const { threadRef } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const { workId, pending } = useThreadTrackerV2Work(threadRef);

  if (pending) return <Skeleton className="m-4 h-64" />;
  if (workId === null) return <TrackerPanel {...props} />;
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
