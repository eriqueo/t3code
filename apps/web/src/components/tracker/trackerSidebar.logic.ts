import {
  threadSearchMatchKey,
  threadSearchSubject,
  type ThreadSearchShell,
} from "@t3tools/client-runtime/state/thread-search";
import type {
  EnvironmentId,
  ThreadId,
  TrackerPortfolio,
  TrackerWorkSummary,
} from "@t3tools/contracts";
import { foldSearchQuery, rankSearchItems, scoreThreadSearch } from "@t3tools/shared/paletteSearch";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";
import { orderItemsByPreferredIds } from "../Sidebar.logic";

/** The tracker record a sidebar thread owns, as the boring sidebar groups and labels it. */
export interface SidebarTrackerRecord {
  /** Null for a placement: a conversation filed with no record of its own. */
  readonly workId?: string | null;
  readonly domain: string;
  readonly domainLabel: string;
  readonly subdomain: string | null;
}

// Eric's five tracker domains lead in this order; older domains follow by label.
const TRACKER_DOMAIN_ORDER = ["datax", "heartwood", "home", "infra", "personal"];

/**
 * Boring sidebar headings by tracker domain. Domains with no thread get no heading.
 * Threads keep their input order, and threads that own no record go last, under
 * "Not tracked" (`domain: null`).
 */
export function groupSidebarThreadsByDomain<TThread>(
  threads: readonly TThread[],
  recordOf: (thread: TThread) => Pick<SidebarTrackerRecord, "domain" | "domainLabel"> | null,
  resolve: MessageResolver = m,
): Array<{ domain: string | null; label: string; threads: TThread[] }> {
  const byDomain = new Map<string, { domain: string; label: string; threads: TThread[] }>();
  const untracked: TThread[] = [];
  for (const thread of threads) {
    const record = recordOf(thread);
    if (record === null) {
      untracked.push(thread);
      continue;
    }
    const group = byDomain.get(record.domain) ?? {
      domain: record.domain,
      label: record.domainLabel,
      threads: [],
    };
    group.threads.push(thread);
    byDomain.set(record.domain, group);
  }
  const rank = (domain: string) => {
    const index = TRACKER_DOMAIN_ORDER.indexOf(domain);
    return index === -1 ? TRACKER_DOMAIN_ORDER.length : index;
  };
  const groups: Array<{ domain: string | null; label: string; threads: TThread[] }> = [
    ...byDomain.values(),
  ].toSorted(
    (left, right) =>
      rank(left.domain) - rank(right.domain) || left.label.localeCompare(right.label),
  );
  if (untracked.length > 0) {
    groups.push({ domain: null, label: resolve(msg("Not tracked")), threads: untracked });
  }
  return groups;
}

export interface TrackerSidebarBranch<T> {
  domain: string | null;
  label: string;
  subdomain: string | null;
  /** Set on an orchestrated domain's root branch (`subdomain: null`). */
  orchestratorWorkId?: string | null;
  threads: T[];
  works: TrackerWorkSummary[];
}

export function trackerSidebarBranches<T>(
  threads: readonly T[],
  recordOf: (thread: T) => SidebarTrackerRecord | null,
  portfolio:
    | (Pick<TrackerPortfolio, "domains" | "works"> & {
        readonly catalogue?: TrackerPortfolio["catalogue"];
      })
    | null,
  preferredOrder: readonly string[],
  needsYou: boolean,
  resolve: MessageResolver = m,
  threadHasPendingDigest: (thread: T) => boolean = () => false,
) {
  const hubDomainOrder: string[] = [];
  const seenHubDomains = new Set<string>();
  const domainLabels = new Map<string, string>();
  const subdomainLabels = new Map<string, Map<string, string>>();
  const subdomainOrder = new Map<string, string[]>();

  const registerSubdomain = (domainId: string, subId: string, subLabel: string) => {
    let labels = subdomainLabels.get(domainId);
    if (!labels) {
      labels = new Map();
      subdomainLabels.set(domainId, labels);
    }
    if (!labels.has(subId) && subLabel !== "") labels.set(subId, subLabel);
    let order = subdomainOrder.get(domainId);
    if (!order) {
      order = [];
      subdomainOrder.set(domainId, order);
    }
    if (!order.includes(subId)) order.push(subId);
  };

  for (const domain of portfolio?.catalogue ?? []) {
    if (!seenHubDomains.has(domain.id)) {
      seenHubDomains.add(domain.id);
      hubDomainOrder.push(domain.id);
    }
    if (!domainLabels.has(domain.id) && domain.label !== "") {
      domainLabels.set(domain.id, domain.label);
    }
    for (const sub of domain.subdomains) {
      registerSubdomain(domain.id, sub.id, sub.label);
    }
  }
  for (const domain of portfolio?.domains ?? []) {
    if (!seenHubDomains.has(domain.id)) {
      seenHubDomains.add(domain.id);
      hubDomainOrder.push(domain.id);
    }
    if (!domainLabels.has(domain.id) && domain.label !== "") {
      domainLabels.set(domain.id, domain.label);
    }
    for (const sub of domain.subdomains ?? []) {
      if (sub.id !== null) registerSubdomain(domain.id, sub.id, sub.label);
    }
  }

  const groups = new Map<string | null, Map<string | null, TrackerSidebarBranch<T>>>();
  const ensure = (
    domain: string | null,
    domainLabel: string,
    sub: string | null,
    subLabel: string,
  ) => {
    let branches = groups.get(domain);
    if (!branches) {
      branches = new Map();
      groups.set(domain, branches);
      branches.set(null, { domain, label: domainLabel, subdomain: null, threads: [], works: [] });
    }
    let branch = branches.get(sub);
    if (!branch) {
      branch = { domain, label: subLabel, subdomain: sub, threads: [], works: [] };
      branches.set(sub, branch);
    }
    return branch;
  };
  const byWork = new Map(
    threads.flatMap((thread) => {
      const id = recordOf(thread)?.workId;
      return id ? [[id, thread] as const] : [];
    }),
  );
  const placed = new Set<T>();
  const works = new Map(portfolio?.works.map((work) => [work.id, work]));
  for (const domain of portfolio?.domains ?? []) {
    const classified = new Set<string>();
    const place = (id: string, sub: string | null, label: string) => {
      if (classified.has(id)) return;
      classified.add(id);
      const work = works.get(id);
      if (!work || work.status === "parked") return;
      const thread = byWork.get(id);
      if (thread !== undefined) placed.add(thread);
      const hasOpenDigest = thread !== undefined && threadHasPendingDigest(thread);
      if (needsYou && !work.waitingOnYou && !hasOpenDigest) return;
      const branch = ensure(domain.id, domain.label, sub, label);
      if (thread === undefined || (needsYou && !hasOpenDigest)) branch.works.push(work);
      else branch.threads.push(thread);
    };
    const orchestratorId =
      (domain.orchestration === undefined || domain.orchestration === "orchestrated") &&
      domain.orchestratorRecord
        ? domain.orchestratorRecord
        : null;
    if (orchestratorId !== null && domain.workIds.includes(orchestratorId)) {
      place(orchestratorId, null, "");
      const rootBranch = groups.get(domain.id)?.get(null);
      if (rootBranch) rootBranch.orchestratorWorkId = orchestratorId;
    }
    for (const sub of domain.subdomains ?? []) {
      for (const id of sub.workIds) place(id, sub.id, sub.label);
    }
    for (const id of domain.workIds) {
      const thread = byWork.get(id);
      const sub = thread === undefined ? null : (recordOf(thread)?.subdomain ?? null);
      const subLabel = sub === null ? "" : (subdomainLabels.get(domain.id)?.get(sub) ?? sub);
      place(id, sub, subLabel);
    }
  }
  if (!needsYou) {
    for (const group of groupSidebarThreadsByDomain(
      threads.filter((t) => !placed.has(t)),
      recordOf,
      resolve,
    )) {
      const domainLabel =
        group.domain === null ? group.label : (domainLabels.get(group.domain) ?? group.label);
      for (const thread of group.threads) {
        const sub = recordOf(thread)?.subdomain ?? null;
        const subLabel =
          sub === null
            ? ""
            : ((group.domain === null ? null : subdomainLabels.get(group.domain)?.get(sub)) ?? sub);
        ensure(group.domain, domainLabel, sub, subLabel).threads.push(thread);
      }
    }
  }
  const trackedGroups = [...groups.entries()]
    .filter(([domain]) => domain !== null)
    .map(([, branches]) => branches);
  const untrackedBranches = groups.get(null);
  const domainOrder = [...preferredOrder, ...hubDomainOrder];
  const orderedTracked = orderItemsByPreferredIds({
    items: trackedGroups,
    preferredIds: domainOrder,
    getId: (branches) => branches.get(null)!.domain!,
  });
  const orderedDomains = untrackedBranches
    ? [...orderedTracked, untrackedBranches]
    : orderedTracked;
  return orderedDomains.flatMap((branches) => {
    const root = branches.get(null);
    const domainId = root?.domain ?? null;
    const subOrder = domainId === null ? undefined : subdomainOrder.get(domainId);
    const subs = [...branches.values()].filter((branch) => branch.subdomain !== null);
    const orderedSubs =
      subOrder && subOrder.length > 0
        ? orderItemsByPreferredIds({
            items: subs,
            preferredIds: subOrder,
            getId: (branch) => branch.subdomain!,
          })
        : subs;
    return root ? [root, ...orderedSubs] : orderedSubs;
  });
}

/** A pinned row sits under no heading, so it names its domain and subdomain itself. */
export function pinnedTrackerRowLabel(
  record: Pick<SidebarTrackerRecord, "domain" | "subdomain"> | null,
): string | null {
  if (record === null) return null;
  return record.subdomain === null ? record.domain : `${record.domain}·${record.subdomain}`;
}

const EMPTY_CONTENT_MATCH_KEYS: ReadonlySet<string> = new Set<string>();

/** Rank the visible name as the title, keeping the stored ID searchable as context. */
export function sidebarSearchSubject(thread: ThreadSearchShell, displayTitle?: string) {
  const subject = threadSearchSubject(thread, null);
  return displayTitle ? { ...subject, title: displayTitle, projectTitle: thread.title } : subject;
}

/**
 * Sidebar search results: title, branch, and pull request matches ranked as
 * the command palette ranks them, then threads listed only because their
 * messages match, in `contentMatchKeys` order.
 */
export function searchSidebarThreads<
  T extends ThreadSearchShell & {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
  },
>(
  threads: readonly T[],
  query: string,
  contentMatchKeys: ReadonlySet<string> = EMPTY_CONTENT_MATCH_KEYS,
  now = Date.now(),
  projectTitle?: (thread: T) => string | undefined,
): { readonly titleMatches: T[]; readonly contentMatches: T[] } {
  const normalizedQuery = foldSearchQuery(query);
  if (normalizedQuery.length === 0) return { titleMatches: [], contentMatches: [] };
  const titleMatches = rankSearchItems(threads, (thread, options) =>
    scoreThreadSearch(normalizedQuery, sidebarSearchSubject(thread, projectTitle?.(thread)), now, {
      ...options,
      picks: false,
    }),
  ).map(({ item }) => item);
  const listed = new Set(titleMatches);
  // In the order the server ranked their messages, as the palette lists them.
  const threadByKey = new Map(
    threads.map((thread) => [
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
      thread,
    ]),
  );
  const contentMatches = [...contentMatchKeys].flatMap((key) => {
    const thread = threadByKey.get(key);
    return thread && !listed.has(thread) ? [thread] : [];
  });
  return { titleMatches, contentMatches };
}
