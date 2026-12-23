import type { ScopedThreadRef, TrackerV2WorkSummary } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { InboxIcon, PanelTopOpenIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import {
  trackerV2Environment,
  useThreadSession,
  useTrackerV2Domains,
  useTrackerV2WorkList,
  useTrackerV2Write,
} from "~/state/trackerV2";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { NewWorkForm } from "./NewWorkForm";
import { TrackerV2Notice } from "./TrackerV2Notice";
import { searchWork } from "./trackerV2.logic";

/** A conversation's Tracker tab before it has a work item: pick one, or make one. */
export function UnlinkedThreadPanel(props: { threadRef: ScopedThreadRef }) {
  const { environmentId } = props.threadRef;
  const gt = useGT();
  const navigate = useNavigate();
  const session = useThreadSession(props.threadRef);
  const list = useTrackerV2WorkList(environmentId, {});
  const domainsQuery = useTrackerV2Domains(environmentId);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const link = useTrackerV2Write(
    environmentId,
    trackerV2Environment.workUpdate,
    gt`Could not link the conversation`,
  );
  const domains = domainsQuery.data?.domains ?? [];
  const openAsks = domains.reduce((sum, domain) => sum + domain.openAskCount, 0);
  const found = searchWork(list.data?.items ?? [], query);
  const error = list.error ?? domainsQuery.error;

  const linkTo = async (work: TrackerV2WorkSummary) => {
    if (work.session !== null) {
      const approved = await requestConfirmDialog(
        gt`“${{ title: work.title }}” is linked to another conversation. Link it to this one instead?`,
      );
      if (approved !== true) return;
    }
    await link.run({ id: work.id, session, actor: "eric" });
  };

  return (
    <div className="scrollbar-gutter-both h-full min-h-0 min-w-0 overflow-y-auto">
      <div className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-5 p-4">
        <header className="flex flex-col gap-1">
          <h2 className="font-semibold text-base">
            <T>No work linked</T>
          </h2>
          <p className="text-muted-foreground text-sm">
            <T>Link this conversation to see its plan here and get your answers sent to it.</T>
          </p>
        </header>
        {error ? <TrackerV2Notice error={error} stale={list.data !== null} /> : null}
        {creating ? (
          <NewWorkForm
            environmentId={environmentId}
            domains={domains}
            session={session}
            onCreated={() => setCreating(false)}
            onCancel={() => setCreating(false)}
          />
        ) : (
          <>
            <div>
              <Button
                size="sm"
                variant="outline"
                disabled={domains.length === 0}
                onClick={() => setCreating(true)}
              >
                <PlusIcon aria-hidden />
                <T>Create Work for This Conversation</T>
              </Button>
            </div>
            <section className="flex min-w-0 flex-col gap-2">
              <Input
                type="search"
                size="sm"
                value={query}
                aria-label={gt`Link to existing work`}
                placeholder={gt`Link to existing work…`}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
              {list.data === null ? (
                list.error ? null : (
                  <Skeleton className="h-40 w-full" />
                )
              ) : found.length === 0 ? (
                <p className="px-2.5 text-muted-foreground text-sm">
                  <T>No matching work.</T>
                </p>
              ) : (
                <ul className="flex max-h-96 flex-col overflow-y-auto">
                  {found.map((work) => (
                    <li key={work.id}>
                      <button
                        type="button"
                        disabled={link.disabled}
                        className="flex min-h-11 w-full min-w-0 items-baseline gap-3 rounded-md px-2.5 py-2 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-64 sm:min-h-9"
                        onClick={() => void linkTo(work)}
                      >
                        <span className="min-w-0 flex-1 truncate">{work.title}</span>
                        <span className="shrink-0 text-muted-foreground text-xs">
                          {domains.find((domain) => domain.id === work.domainId)?.label ??
                            work.domainId}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
        <footer className="flex flex-wrap gap-1 border-border border-t pt-3">
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => void navigate({ to: "/tracker", search: {} })}
          >
            <PanelTopOpenIcon aria-hidden />
            <T>Open Tracker</T>
          </Button>
          {openAsks > 0 ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => void navigate({ to: "/tracker", search: { tab: "inbox" } })}
            >
              <InboxIcon aria-hidden />
              {gt`Open questions: ${{ count: openAsks }}`}
            </Button>
          ) : null}
        </footer>
      </div>
    </div>
  );
}
