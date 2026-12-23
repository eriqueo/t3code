import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, EllipsisIcon } from "lucide-react";
import { type ComponentProps, useState } from "react";

import { useThreadTrackerV2Work } from "~/state/trackerV2";

import { TrackerPanel } from "../tracker/TrackerPanel";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Skeleton } from "../ui/skeleton";
import { TrackerV2Inspector } from "./TrackerV2Inspector";

/**
 * A conversation's Tracker tab: its Tracker v2 work item, or the v1 panel when no v2 item names
 * this conversation or the v2 hub is out. V1 stays one press away while both hubs run.
 */
export function ThreadTrackerPanel(props: {
  threadRef: ScopedThreadRef;
  onSendToConversation: ComponentProps<typeof TrackerPanel>["onSendToConversation"];
}) {
  const { threadRef } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const { workId, pending } = useThreadTrackerV2Work(threadRef);
  const [showV1, setShowV1] = useState(false);

  if (pending) return <Skeleton className="m-4 h-64" />;
  if (workId === null) return <TrackerPanel {...props} />;
  if (showV1) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="px-4 pt-3">
          <Button size="sm" variant="ghost" onClick={() => setShowV1(false)}>
            <ArrowLeftIcon aria-hidden />
            <T>Back to Work Item</T>
          </Button>
        </div>
        <div className="min-h-0 flex-1">
          <TrackerPanel {...props} />
        </div>
      </div>
    );
  }
  return (
    <TrackerV2Inspector
      key={workId}
      environmentId={threadRef.environmentId}
      workId={workId}
      besideThread={threadRef}
      actions={
        <Menu>
          <MenuTrigger
            render={
              <Button size="icon-xs" variant="ghost-muted" aria-label={gt`Work item actions`} />
            }
          >
            <EllipsisIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem
              onClick={() => void navigate({ to: "/tracker-v2", search: { work: workId } })}
            >
              <T>Open in Work</T>
            </MenuItem>
            <MenuItem onClick={() => setShowV1(true)}>
              <T>Show Old Tracker</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      }
    />
  );
}
