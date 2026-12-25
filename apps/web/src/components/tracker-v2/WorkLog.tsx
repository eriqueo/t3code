import type { EnvironmentId, ScopedThreadRef, TrackerV2Event } from "@t3tools/contracts";
import { T, useMessages } from "gt-react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { RelativeTime } from "~/components/RelativeTime";

import { Skeleton } from "../ui/skeleton";
import { ACTOR_LABEL, eventRefMarkdown } from "./trackerV2.logic";

/** Every raw event, for agents and debugging. */
export function WorkLog(props: {
  environmentId: EnvironmentId;
  /** Null until the log has loaded. */
  events: readonly TrackerV2Event[] | null;
  threadRef: ScopedThreadRef | null;
}) {
  const resolve = useMessages();
  if (props.events === null) return <Skeleton className="h-40 w-full" />;
  if (props.events.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        <T>Nothing logged yet.</T>
      </p>
    );
  }
  const newestFirst = props.events.toSorted((left, right) => right.id - left.id);
  return (
    <ol className="flex flex-col gap-3">
      {newestFirst.map((event) => (
        <li key={event.id} className="flex min-w-0 flex-col gap-0.5 text-sm">
          <p className="wrap-anywhere">{event.summary}</p>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-muted-foreground text-xs">
            <span>{resolve(ACTOR_LABEL[event.actor])}</span>
            <time dateTime={event.at}>
              <RelativeTime timestamp={event.at} />
            </time>
            {event.refs.length > 0 ? (
              <ChatMarkdown
                text={event.refs.map(eventRefMarkdown).join(" · ")}
                cwd={undefined}
                environmentId={props.environmentId}
                threadRef={props.threadRef ?? undefined}
                className="text-xs"
              />
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
