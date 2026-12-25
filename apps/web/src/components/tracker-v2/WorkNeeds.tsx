import type { EnvironmentId, TrackerV2WorkPanelResult } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { AskCard } from "./AskCard";
import { needCount } from "./trackerV2.logic";
import { grantCardSubject, PermissionGrantCard } from "./PermissionGrantCard";

const FIRST_WAITING = 5;

/** What waits on Eric here: permission requests, questions, the item's own words, then other work. */
export function WorkNeeds(props: {
  environmentId: EnvironmentId;
  panel: Pick<TrackerV2WorkPanelResult, "needs" | "needsNote" | "grants" | "asks" | "waiting">;
  onOpenWork: (workId: string) => void;
  onGrantSettled: () => void;
}) {
  const { environmentId } = props;
  const { needs, grants, asks, waiting } = props.panel;
  const gt = useGT();
  const [allWaiting, setAllWaiting] = useState(false);
  const count = needCount(props.panel);
  if (count === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        <T>Nothing needs you.</T> {props.panel.needsNote}
      </p>
    );
  }
  const shownWaiting = allWaiting ? waiting : waiting.slice(0, FIRST_WAITING);
  const hidden = waiting.length - shownWaiting.length;
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="font-medium text-sm text-warning-foreground">
        {gt`Needs you (${{ count }})`}
      </h3>
      {grants.length > 0 ? (
        <ul className="flex flex-col gap-3" aria-label={gt`Permission requests`}>
          {grants.map((grant) => (
            <li key={grant.grantId}>
              <PermissionGrantCard
                environmentId={environmentId}
                grant={grantCardSubject(grant)}
                pollOnMount={false}
                onSettled={props.onGrantSettled}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {asks.length > 0 ? (
        <ul className="flex flex-col gap-3" aria-label={gt`Open questions`}>
          {asks.map((ask) => (
            <li key={ask.id}>
              <AskCard environmentId={environmentId} ask={ask} />
            </li>
          ))}
        </ul>
      ) : null}
      {needs === null ? null : (
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm wrap-anywhere">{needs}</p>
          <p className="text-muted-foreground text-xs">
            <T>Answer in its conversation.</T>
          </p>
        </div>
      )}
      {waiting.length > 0 ? (
        <ul className="@container flex min-w-0 flex-col" aria-label={gt`Questions on other work`}>
          {shownWaiting.map((item) => (
            <li key={`${item.workId}\n${item.createdAt}\n${item.ask}`} className="min-w-0">
              <button
                type="button"
                className="group/waiting flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
                onClick={() => props.onOpenWork(item.workId)}
              >
                <span className="min-w-0 flex-1 truncate underline-offset-2 group-hover/waiting:underline">
                  {item.ask}
                </span>
                <span className="hidden max-w-[40%] shrink-0 truncate text-muted-foreground text-xs @sm:block">
                  {item.title}
                </span>
                <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {hidden > 0 ? (
        <div className="-ms-2">
          <Button size="xs" variant="ghost-muted" onClick={() => setAllWaiting(true)}>
            {gt`Show ${{ count: hidden }} more`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
