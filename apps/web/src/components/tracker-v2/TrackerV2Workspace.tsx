import type { EnvironmentId, TrackerV2Domain, TrackerV2WorkSummary } from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import * as Schema from "effect/Schema";
import {
  InboxIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import {
  trackerV2Environment,
  useTrackerV2Domains,
  useTrackerV2WorkList,
  useTrackerV2Write,
} from "~/state/trackerV2";

import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { NewWorkForm } from "./NewWorkForm";
import { TagEditor } from "./TagEditor";
import { TrackerV2Inbox } from "./TrackerV2Inbox";
import { TrackerV2Inspector } from "./TrackerV2Inspector";
import { TrackerV2Notice } from "./TrackerV2Notice";
import { domainTags, WORK_STATUS_LABEL, workSections } from "./trackerV2.logic";

const DOMAINS_COLLAPSED_KEY = "t3code:tracker:domains-collapsed:v1";

function NavRow(props: { selected: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-current={props.selected ? "page" : undefined}
      className={cn(
        "flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:min-h-8",
        props.selected && "bg-accent font-medium",
      )}
      onClick={props.onSelect}
    >
      {props.children}
    </button>
  );
}

function OpenAskCount(props: { count: number }) {
  const gt = useGT();
  if (props.count === 0) return null;
  return (
    <span
      className="ml-auto shrink-0 text-warning-foreground text-xs tabular-nums"
      aria-label={gt`Open questions: ${{ count: props.count }}`}
    >
      {props.count}
    </span>
  );
}

function DomainRow(props: {
  environmentId: EnvironmentId;
  domain: TrackerV2Domain;
  selected: boolean;
  onSelect: () => void;
}) {
  const { domain } = props;
  const gt = useGT();
  const update = useTrackerV2Write(
    props.environmentId,
    trackerV2Environment.updateDomain,
    gt`Could not change ${{ domain: domain.label }}`,
  );
  return (
    <li className="group/domain flex shrink-0 items-center gap-0.5">
      <NavRow selected={props.selected} onSelect={props.onSelect}>
        <span
          role="img"
          aria-label={domain.paused ? gt`Paused` : gt`Live`}
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            domain.paused ? "bg-muted-foreground/40" : "bg-success",
          )}
        />
        <span className="truncate">{domain.label}</span>
        <OpenAskCount count={domain.openAskCount} />
      </NavRow>
      <div className="transition-opacity group-focus-within/domain:opacity-100 group-hover/domain:opacity-100 pointer-fine:opacity-0">
        <Button
          size="icon-xs"
          variant="ghost-muted"
          disabled={update.disabled}
          aria-label={
            domain.paused
              ? gt`Resume ${{ domain: domain.label }}`
              : gt`Pause ${{ domain: domain.label }}`
          }
          onClick={() =>
            void update.run({ id: domain.id, paused: !domain.paused, pauseReason: null })
          }
        >
          {domain.paused ? <PlayIcon aria-hidden /> : <PauseIcon aria-hidden />}
        </Button>
      </div>
    </li>
  );
}

function WorkRow(props: {
  environmentId: EnvironmentId;
  work: TrackerV2WorkSummary;
  tags: readonly string[];
  selected: boolean;
  onOpen: () => void;
}) {
  const { work } = props;
  const resolve = useMessages();
  return (
    <li
      className={cn(
        "flex items-center gap-2 rounded-md pr-2 transition-colors hover:bg-accent/60",
        props.selected && "bg-accent",
      )}
    >
      <button
        type="button"
        aria-current={props.selected ? "true" : undefined}
        className="flex min-h-11 min-w-0 flex-1 items-baseline gap-3 rounded-md px-2.5 py-2 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset max-sm:flex-col max-sm:gap-0.5 sm:min-h-9"
        onClick={props.onOpen}
      >
        <span className="max-w-full shrink-0 truncate font-medium sm:max-w-[60%]">
          {work.title}
        </span>
        <span className="min-w-0 max-w-full flex-1 truncate text-muted-foreground">
          {work.summary}
        </span>
        {work.status === "active" ? null : (
          <span
            className={cn(
              "shrink-0 text-xs",
              work.status === "waiting" || work.status === "blocked"
                ? "text-warning-foreground"
                : "text-muted-foreground",
            )}
          >
            {resolve(WORK_STATUS_LABEL[work.status])}
          </span>
        )}
      </button>
      <OpenAskCount count={work.openAskCount} />
      <TagEditor environmentId={props.environmentId} work={work} tags={props.tags} />
    </li>
  );
}

function DomainWork(props: {
  environmentId: EnvironmentId;
  domain: TrackerV2Domain;
  tag: string | null;
  grouped: boolean;
  showDone: boolean;
  openWorkId: string | null;
  onTag: (tag: string | null) => void;
  onGrouped: (grouped: boolean) => void;
  onShowDone: (showDone: boolean) => void;
  onOpenWork: (workId: string) => void;
  onNewWork: () => void;
}) {
  const { domain, tag, grouped, showDone } = props;
  const gt = useGT();
  const list = useTrackerV2WorkList(props.environmentId, {
    domain: domain.id,
    ...(showDone ? { status: "all" } : {}),
  });
  const items = list.data?.items ?? [];
  const tags = domainTags(domain.tags, items);
  const sections = workSections(items, { tag, grouped, tags });
  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="font-semibold text-xl">{domain.label}</h1>
          {domain.paused ? (
            <p className="text-muted-foreground text-sm">
              {domain.pauseReason ? gt`Paused: ${{ reason: domain.pauseReason }}` : gt`Paused`}
            </p>
          ) : null}
          <div className="ml-auto">
            <Button size="sm" variant="outline" onClick={props.onNewWork}>
              <PlusIcon aria-hidden />
              <T>New Work</T>
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <div
            role="group"
            aria-label={gt`Filter by tag`}
            className="flex flex-1 flex-wrap items-center gap-1 max-sm:basis-full"
          >
            {[null, ...tags].map((entry) => (
              <Button
                key={entry ?? ""}
                size="xs-pill"
                variant={tag === entry ? "outline" : "ghost-muted"}
                aria-pressed={tag === entry}
                onClick={() => props.onTag(entry)}
              >
                {entry ?? <T context="filter: every tag">All</T>}
              </Button>
            ))}
          </div>
          <Button
            size="xs"
            variant={grouped ? "outline" : "ghost-muted"}
            aria-pressed={grouped}
            onClick={() => props.onGrouped(!grouped)}
          >
            <T>Group by Tag</T>
          </Button>
          <Button
            size="xs"
            variant={showDone ? "outline" : "ghost-muted"}
            aria-pressed={showDone}
            onClick={() => props.onShowDone(!showDone)}
          >
            <T>Show Done</T>
          </Button>
        </div>
      </header>
      {list.error ? <TrackerV2Notice error={list.error} stale={list.data !== null} /> : null}
      {list.data === null ? (
        list.error ? null : (
          <Skeleton className="h-64 w-full" />
        )
      ) : sections.length === 0 ? (
        <p className="px-2.5 text-muted-foreground text-sm">
          <T>No work here.</T>
        </p>
      ) : (
        sections.map((section) => (
          <section key={section.tag ?? ""} className="flex flex-col gap-1">
            {section.tag === null ? null : (
              <h2 className="px-2.5 font-medium text-muted-foreground text-xs">{section.tag}</h2>
            )}
            <ul className="flex flex-col">
              {section.items.map((work) => (
                <WorkRow
                  key={work.id}
                  environmentId={props.environmentId}
                  work={work}
                  tags={tags}
                  selected={work.id === props.openWorkId}
                  onOpen={() => props.onOpenWork(work.id)}
                />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

/** `/tracker`: domains on the left, one work list, and the open item beside it. */
export function TrackerV2Workspace(props: { environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const gt = useGT();
  const navigate = useNavigate({ from: "/tracker" });
  const search = useSearch({ from: "/_chat/tracker" });
  const domains = useTrackerV2Domains(environmentId);
  const list = domains.data?.domains ?? [];
  const showsInbox = search.tab === "inbox";
  const domain = showsInbox
    ? null
    : (list.find((entry) => entry.id === search.domain) ?? list[0] ?? null);
  const [collapsed, setCollapsed] = useLocalStorage(DOMAINS_COLLAPSED_KEY, false, Schema.Boolean);
  const [creating, setCreating] = useState(false);
  const openWork = (work: string) => void navigate({ search: (current) => ({ ...current, work }) });
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex h-full min-h-0 max-md:flex-col">
        <nav
          aria-label={gt`Work domains`}
          className={cn(
            "flex shrink-0 gap-1 border-border pt-12 max-md:overflow-x-auto max-md:border-b max-md:px-2 max-md:pb-2 md:flex-col md:overflow-y-auto md:border-r md:p-3 md:pt-12",
            !collapsed && "md:w-56",
          )}
        >
          <div className="shrink-0 max-md:self-center">
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-expanded={!collapsed}
              aria-label={collapsed ? gt`Show Domains` : gt`Hide Domains`}
              onClick={() => setCollapsed(!collapsed)}
            >
              {collapsed ? <PanelLeftOpenIcon aria-hidden /> : <PanelLeftCloseIcon aria-hidden />}
            </Button>
          </div>
          <ul className={cn("flex gap-0.5 md:flex-col", collapsed && "hidden")}>
            <li className="flex shrink-0 md:pb-3">
              <NavRow
                selected={showsInbox}
                onSelect={() => void navigate({ search: { tab: "inbox" } })}
              >
                <InboxIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span>
                  <T context="page title: questions waiting on the user">Inbox</T>
                </span>
                <OpenAskCount count={list.reduce((sum, entry) => sum + entry.openAskCount, 0)} />
              </NavRow>
            </li>
            {list.map((entry) => (
              <DomainRow
                key={entry.id}
                environmentId={environmentId}
                domain={entry}
                selected={entry.id === domain?.id}
                onSelect={() => void navigate({ search: { domain: entry.id } })}
              />
            ))}
          </ul>
        </nav>
        <main
          className={cn(
            "scrollbar-gutter-both min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 md:pt-12",
            search.work !== undefined && "max-lg:hidden",
          )}
        >
          {domains.error ? (
            <div className="pb-4">
              <TrackerV2Notice error={domains.error} stale={domains.data !== null} />
            </div>
          ) : null}
          {showsInbox ? (
            <TrackerV2Inbox environmentId={environmentId} onOpenWork={openWork} />
          ) : domain !== null ? (
            <DomainWork
              key={domain.id}
              environmentId={environmentId}
              domain={domain}
              tag={search.tag ?? null}
              grouped={search.grouped === true}
              showDone={search.done === true}
              openWorkId={search.work ?? null}
              onTag={(tag) =>
                void navigate({
                  search: ({ tag: _tag, ...rest }) => (tag === null ? rest : { ...rest, tag }),
                })
              }
              onGrouped={(on) =>
                void navigate({
                  search: ({ grouped: _grouped, ...rest }) =>
                    on ? { ...rest, grouped: true } : rest,
                })
              }
              onShowDone={(on) =>
                void navigate({
                  search: ({ done: _done, ...rest }) => (on ? { ...rest, done: true } : rest),
                })
              }
              onOpenWork={openWork}
              onNewWork={() => setCreating(true)}
            />
          ) : domains.data === null && !domains.error ? (
            <Skeleton className="h-64 w-full" />
          ) : null}
        </main>
        {search.work === undefined ? null : (
          <aside
            aria-label={gt`Work item`}
            className="min-h-0 min-w-0 border-border max-lg:flex-1 md:pt-9 lg:w-[28rem] lg:shrink-0 lg:border-l"
          >
            <TrackerV2Inspector
              key={search.work}
              environmentId={environmentId}
              workId={search.work}
              onOpenWork={openWork}
              onClose={() => void navigate({ search: ({ work: _work, ...rest }) => rest })}
            />
          </aside>
        )}
      </div>
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>New Work</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <NewWorkForm
              environmentId={environmentId}
              domains={list}
              initialDomainId={domain?.id}
              onCreated={(work) => {
                setCreating(false);
                void navigate({ search: { domain: work.domainId, work: work.id } });
              }}
              onCancel={() => setCreating(false)}
            />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </SidebarInset>
  );
}
