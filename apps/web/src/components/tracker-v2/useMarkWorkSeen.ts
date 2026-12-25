import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { type RefObject, useEffect, useRef } from "react";

import { trackerV2Environment } from "~/state/trackerV2";
import { useAtomCommand } from "~/state/use-atom-command";

const LOOKED_AT_MS = 1_000;

/**
 * Tells the hub that everything up to `eventId` was on screen, once the element has been in view
 * for a second. Every opening counts as a look, so the hub's time is when Eric last looked.
 */
export function useMarkWorkSeen(
  environmentId: EnvironmentId,
  workId: string,
  eventId: number,
): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  const { workSeen } = trackerV2Environment;
  const markSeen = useAtomCommand(workSeen, { reportFailure: false });
  const allowed = useAtomValue(workSeen.permissionAtom(environmentId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches real visibility through the browser's observers and reports it to the hub
  useEffect(() => {
    const element = ref.current;
    if (element === null || !allowed) return;
    // A pop-out draws into another window, whose document has its own visibility.
    const page = element.ownerDocument;
    let inView = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      if (!inView || page.visibilityState !== "visible") return;
      timer = setTimeout(() => {
        stop();
        void markSeen({ environmentId, input: { id: workId, eventId } });
      }, LOOKED_AT_MS);
    };
    const observer = new IntersectionObserver((entries) => {
      inView = entries.at(-1)?.isIntersecting === true;
      check();
    });
    const stop = () => {
      clearTimeout(timer);
      observer.disconnect();
      page.removeEventListener("visibilitychange", check);
    };
    observer.observe(element);
    page.addEventListener("visibilitychange", check);
    return stop;
  }, [allowed, environmentId, eventId, markSeen, workId]);
  return ref;
}
