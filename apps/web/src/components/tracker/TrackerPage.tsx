import type { EnvironmentId, TrackerPortfolio } from "@t3tools/contracts";
import { useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";

import { useTrackerEnvironmentId, useTrackerPortfolio, useTrackerWork } from "~/state/tracker";

import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import {
  domainRunState,
  domainRunStatus,
  domainSections,
  formatAutomationSummary,
  workMatchesQuery,
  workStatus,
  type TrackerDomainSection,
} from "./tracker.logic";
import { domainOf, TrackerHubNotice } from "./TrackerPanel";
import { TrackerProgressBar, TrackerStatusText, TrackerWorkView } from "./TrackerWorkView";

function useTrackerNavigation() {
  const navigate = useNavigate();
  const search = useSearch({ from: "/_chat/tracker" });
  return {
    search,
    openWork: (work: string) => void navigate({ to: "/tracker", search: { ...search, work } }),
    closeWork: () =>
      void navigate({
        to: "/tracker",
        search: search.domain === undefined ? {} : { domain: search.domain },
      }),
    setDomain: (domain: string | null) =>
      void navigate({ to: "/tracker", search: domain === null ? {} : { domain } }),
  };
}

function WaitingOnYou(props: { portfolio: TrackerPortfolio; onOpen: (workId: string) => void }) {
  const items = props.portfolio.attention;
  return (
    <section className="rounded-2xl border border-border bg-card p-4 shadow-sm">
      <h2 className="border-border border-b pb-1 font-serif text-lg">
        <T>Waiting on You</T>
      </h2>
      {items.length === 0 ? (
        <p className="pt-3 text-muted-foreground text-sm">
          <T>Nothing needs your decision.</T>
        </p>
      ) : (
        <ul className="flex flex-col pt-1">
          {items.map((item) => (
            <li
              key={item.key}
              className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm sm:min-h-9"
            >
              <span className="min-w-0 flex-1 basis-full sm:basis-0">
                {item.title}
                <span className="text-muted-foreground"> · {item.workTitle}</span>
              </span>
              {item.due ? (
                <span
                  className={
                    item.expired
                      ? "font-mono text-destructive-foreground text-xs tabular-nums"
                      : "font-mono text-muted-foreground text-xs tabular-nums"
                  }
                >
                  {item.expired ? (
                    <T>
                      Expired <Var>{item.due}</Var>
                    </T>
                  ) : (
                    <T>
                      Due <Var>{item.due}</Var>
                    </T>
                  )}
                </span>
              ) : null}
              <Button size="xs" variant="outline" onClick={() => props.onOpen(item.workId)}>
                <T context="verb: open the work item">Open</T>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DomainFilter(props: {
  portfolio: TrackerPortfolio;
  active: string | null;
  onChange: (domain: string | null) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const sections = domainSections(props.portfolio, null, resolve);
  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      role="group"
      aria-label={gt`Filter by domain`}
    >
      <Button
        size="xs"
        variant={props.active === null ? "secondary" : "ghost"}
        aria-pressed={props.active === null}
        onClick={() => props.onChange(null)}
      >
        <T context="filter: every domain">All</T>
      </Button>
      {sections.map((section) => (
        <Button
          key={section.id}
          size="xs"
          variant={props.active === section.id ? "secondary" : "ghost"}
          aria-pressed={props.active === section.id}
          onClick={() => props.onChange(section.id)}
        >
          <span
            aria-hidden
            className="size-2 rounded-full bg-muted-foreground"
            style={section.colour ? { backgroundColor: section.colour } : undefined}
          />
          {section.label}
          <span className="font-mono text-muted-foreground tabular-nums">
            {section.works.length}
          </span>
        </Button>
      ))}
    </div>
  );
}

function DomainSection(props: {
  section: TrackerDomainSection;
  automationEnabled: boolean | null | undefined;
  onOpen: (workId: string) => void;
}) {
  const { section } = props;
  const gt = useGT();
  const resolve = useMessages();
  const runStatus =
    section.id !== "unfiled"
      ? domainRunStatus(domainRunState(section, props.automationEnabled), resolve)
      : null;
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-border border-b pb-1">
        <h2
          className="font-serif text-lg"
          style={section.colour ? { color: section.colour } : undefined}
        >
          {section.label}
        </h2>
        {runStatus ? <TrackerStatusText label={runStatus.label} tone={runStatus.tone} /> : null}
        <span className="text-muted-foreground text-xs">
          {section.needYou > 0
            ? gt`${{ live: section.works.length }} live · ${{ waiting: section.needYou }} waiting on you`
            : gt`${{ live: section.works.length }} live`}
        </span>
      </div>
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {section.works.map((work) => (
          <li key={work.id}>
            <button
              type="button"

              className="grid w-full min-w-0 gap-2 rounded-xl px-4 py-3 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:grid-cols-[minmax(0,1fr)_10rem] sm:items-center sm:gap-6"
              onClick={() => props.onOpen(work.id)}
            >
              <span className="min-w-0 wrap-anywhere">
                <span className="block text-base font-medium leading-snug">{work.title}</span>
                {work.title !== work.id ? (
                  <span className="block text-xs text-muted-foreground break-all">{work.id}</span>
                ) : null}
                {(work.goal.trim() || work.tagline?.trim()) &&
                (work.goal.trim() || work.tagline?.trim()) !== work.title.trim() ? (
                  <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">
                    {work.goal.trim() || work.tagline?.trim()}
                  </span>
                ) : null}
              </span>
              <span className="flex flex-wrap items-center justify-between gap-2 sm:grid sm:justify-stretch">
                <TrackerStatusText {...workStatus(work, resolve)} />
                <TrackerProgressBar progress={work.progress} colour={section.colour} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function WorkDetail(props: {
  environmentId: EnvironmentId;
  workId: string;
  portfolio: TrackerPortfolio | null;
  onBack: () => void;
}) {
  const work = useTrackerWork(props.environmentId, props.workId);
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button size="sm" variant="ghost" onClick={props.onBack}>
          <ArrowLeftIcon />
          <T>All Work</T>
        </Button>
      </div>
      {work.error ? <TrackerHubNotice error={work.error} stale={work.value !== null} /> : null}
      {work.value && work.value.id === props.workId ? (
        <TrackerWorkView
          environmentId={props.environmentId}
          work={work.value}
          density="page"
          onDecisionSaved={work.refresh}
          {...domainOf(props.portfolio, work.value.domain)}
        />
      ) : work.loading ? (
        <Skeleton className="h-80 w-full" />
      ) : null}
    </div>
  );
}

export function TrackerPage() {
  const environmentId = useTrackerEnvironmentId();
  const portfolio = useTrackerPortfolio(environmentId);
  const [query, setQuery] = useState("");
  const { search, openWork, closeWork, setDomain } = useTrackerNavigation();
  const gt = useGT();
  const resolve = useMessages();

  if (environmentId === null) {
    return (
      <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            <EmptyTitle>
              <T>Tracker is not available here</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>
                This environment's server does not serve the tracker. Update it, then reopen this
                page.
              </T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </SidebarInset>
    );
  }

  const sections = portfolio.value
    ? domainSections(portfolio.value, search.domain ?? null, resolve)
        .map((section) => {
          const works = section.works.filter((work) => workMatchesQuery(work, query));
          return { ...section, works, needYou: works.filter((work) => work.waitingOnYou).length };
        })
        .filter((section) => section.works.length > 0)
    : [];

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 pt-12 pb-10 sm:px-8">
          {search.work === undefined ? (
            <>
              <header className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <h1 className="font-serif text-3xl">
                  <T context="page title: the project tracker">Tracker</T>
                </h1>
                {portfolio.value ? (
                  <span className="text-muted-foreground text-sm">
                    {gt`${{ live: portfolio.value.works.filter((work) => work.status === "active").length }} live`}
                  </span>
                ) : null}
                {portfolio.value?.automation ? (
                  <TrackerStatusText
                    {...formatAutomationSummary(portfolio.value.automation, resolve)}
                  />
                ) : null}
              </header>
              {portfolio.error ? (
                <TrackerHubNotice error={portfolio.error} stale={portfolio.value !== null} />
              ) : null}
              {portfolio.value ? (
                <>
                  <WaitingOnYou portfolio={portfolio.value} onOpen={openWork} />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    className="w-full rounded-lg border border-input bg-background px-3 py-2 text-base focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:text-sm"
                    aria-label={gt`Search projects`}
                    placeholder={gt`Find a project by name, goal or ID`}
                  />
                  <DomainFilter
                    portfolio={portfolio.value}
                    active={search.domain ?? null}
                    onChange={setDomain}
                  />
                  {sections.map((section) => (
                    <DomainSection
                      key={section.id}
                      section={section}
                      automationEnabled={portfolio.value?.automation?.enabled}
                      onOpen={openWork}
                    />
                  ))}
                  {sections.length === 0 ? (
                    <p className="text-muted-foreground text-sm">
                      {query.trim() ? (
                        <T>No active work matches.</T>
                      ) : (
                        <T>No live work in this domain.</T>
                      )}
                    </p>
                  ) : null}
                </>
              ) : portfolio.loading ? (
                <Skeleton className="h-96 w-full" />
              ) : null}
            </>
          ) : (
            <WorkDetail
              environmentId={environmentId}
              workId={search.work}
              portfolio={portfolio.value}
              onBack={closeWork}
            />
          )}
        </div>
      </div>
    </SidebarInset>
  );
}
