import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import type { KeyboardEvent } from "react";

import { usePendingPermissionGrants, useTrackerV2Inbox } from "~/state/trackerV2";

import { grantCardSubject, PermissionGrantCard } from "./PermissionGrantCard";
import { Kbd } from "../ui/kbd";
import { Skeleton } from "../ui/skeleton";
import { AskCard } from "./AskCard";
import { TrackerV2Notice } from "./TrackerV2Notice";

/** J, K and the arrows walk the questions; typing in a note is left alone. */
function moveBetweenAsks(event: KeyboardEvent<HTMLElement>) {
  const target = event.target as HTMLElement;
  if (target.closest("input, textarea, [role=menu]") || event.metaKey || event.ctrlKey) return;
  const step = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 }[event.key];
  if (step === undefined) return;
  const cards = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-ask]")];
  const current = cards.findIndex((card) => card.contains(target));
  const next = cards[current + step];
  if (next === undefined) return;
  event.preventDefault();
  next.focus();
}

/** Everything waiting on Eric: permission grants first, then open questions from every domain. */
export function TrackerV2Inbox(props: {
  environmentId: EnvironmentId;
  onOpenWork: (workId: string) => void;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const pending = usePendingPermissionGrants(environmentId);
  const grants = pending.data?.grants.filter((grant) => grant.status === "pending") ?? [];
  const inbox = useTrackerV2Inbox(environmentId);
  const asks = inbox.data?.asks ?? null;

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="flex-1 font-semibold text-xl">
          <T context="page title: questions waiting on the user">Inbox</T>
        </h1>
        {asks !== null && asks.length > 0 ? (
          <p className="text-muted-foreground text-xs max-sm:hidden">
            <T>
              <Kbd>J</Kbd> <Kbd>K</Kbd> to move, <Kbd>1</Kbd>–<Kbd>9</Kbd> to answer
            </T>
          </p>
        ) : null}
      </header>
      {pending.error ? (
        <TrackerV2Notice error={pending.error} stale={pending.data !== null} />
      ) : null}
      {inbox.error ? <TrackerV2Notice error={inbox.error} stale={asks !== null} /> : null}
      {grants.length > 0 ? (
        <ul className="flex flex-col gap-3" aria-label={gt`Permission requests`}>
          {grants.map((grant) => (
            <li key={grant.grantId}>
              <PermissionGrantCard
                environmentId={environmentId}
                grant={grantCardSubject(grant)}
                pollOnMount={false}
                onSettled={pending.refresh}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {asks === null ? (
        inbox.error ? null : (
          <Skeleton className="h-40 w-full" />
        )
      ) : asks.length === 0 ? (
        grants.length > 0 || pending.data === null || pending.error ? null : (
          <p className="text-muted-foreground text-sm">
            <T>Nothing needs you.</T>
          </p>
        )
      ) : (
        <ul
          className="flex flex-col gap-3"
          aria-label={gt`Open questions`}
          onKeyDown={moveBetweenAsks}
        >
          {asks.map((ask) => (
            <li key={ask.id}>
              <AskCard
                environmentId={environmentId}
                ask={ask}
                context={
                  <button
                    type="button"
                    className="w-fit max-w-full truncate rounded-sm text-left text-muted-foreground text-xs hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    onClick={() => props.onOpenWork(ask.workId)}
                  >
                    {ask.workTitle}
                  </button>
                }
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
