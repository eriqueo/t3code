import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { inAppThread } from "./trackerThreadLink";

/**
 * A link from Tracker data. A T3 thread opens here, in the app; anything else opens in a
 * new browser tab. Without this, a thread URL handed to the browser lands on `/pair`.
 */
export function TrackerLink(props: {
  readonly href: string;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const thread = inAppThread(
    props.href,
    typeof window === "undefined" ? undefined : window.location.host,
  );
  if (thread === null) {
    return (
      <a href={props.href} target="_blank" rel="noreferrer" className={props.className}>
        {props.children}
      </a>
    );
  }
  return (
    <a
      href={`/${encodeURIComponent(thread.environmentId)}/${encodeURIComponent(thread.threadId)}`}
      data-tracker-thread-link="true"
      className={props.className}
      onClick={(event) => {
        event.preventDefault();
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: thread.environmentId, threadId: thread.threadId },
        });
      }}
    >
      {props.children}
    </a>
  );
}
