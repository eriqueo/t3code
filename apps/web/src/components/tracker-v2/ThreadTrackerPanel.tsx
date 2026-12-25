import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PanelTopOpenIcon } from "lucide-react";

import { useThreadTrackerV2Work } from "~/state/trackerV2";

import { Button } from "../ui/button";
import { TrackerV2Inspector, WorkPanelSkeleton } from "./TrackerV2Inspector";
import { TrackerV2Notice } from "./TrackerV2Notice";
import { UnlinkedThreadPanel } from "./UnlinkedThreadPanel";

export function ThreadTrackerPanel(props: { threadRef: ScopedThreadRef }) {
  const { threadRef } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const work = useThreadTrackerV2Work(threadRef);

  const openWork = (id: string) => void navigate({ to: "/tracker", search: { work: id } });

  if (work.status === "checking") {
    return (
      <div className="p-4">
        <WorkPanelSkeleton />
      </div>
    );
  }
  if (work.status === "unavailable" || work.status === "failed") {
    return (
      <div className="p-4">
        <TrackerV2Notice error={work.status === "failed" ? work.error : undefined} stale={false} />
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
      onOpenWork={openWork}
      actions={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Open Tracker`}
          onClick={() => openWork(workId)}
        >
          <PanelTopOpenIcon aria-hidden />
        </Button>
      }
    />
  );
}
