import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import {
  EnvironmentId,
  ThreadId,
  type TrackerPortfolio,
  type TrackerWorkSummary,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  groupSidebarThreadsByDomain,
  pinnedTrackerRowLabel,
  searchSidebarThreads,
  trackerSidebarBranches,
  type SidebarTrackerRecord,
} from "./trackerSidebar.logic";

const localEnvironmentId = EnvironmentId.make("environment-local");

describe("searchSidebarThreads", () => {
  const searchThread = (id: string, title: string, latestUserMessageAt: string) => ({
    environmentId: localEnvironmentId,
    id: ThreadId.make(id),
    title,
    branch: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: latestUserMessageAt,
    latestUserMessageAt,
    opens: null,
  });
  const threads = [
    searchThread("thread-1", "Fix workspace search", "2026-10-20T00:00:00.000Z"),
    searchThread("thread-2", "Review providers", "2026-10-22T00:00:00.000Z"),
    searchThread("thread-3", "WORKTREE cleanup", "2026-09-01T00:00:00.000Z"),
    searchThread("thread-4", "Homework notes", "2026-10-22T00:00:00.000Z"),
  ];
  const now = Date.parse("2026-10-23T00:00:00.000Z");
  const contentKeys = (...ids: ReadonlyArray<string>) =>
    new Set(
      ids.map((id) =>
        threadSearchMatchKey({ environmentId: localEnvironmentId, threadId: ThreadId.make(id) }),
      ),
    );

  it("finds a tracked row by its sidebar title and internal ID", () => {
    const tv = searchThread("tv", "fix-infra-361-tv-selfcheck", "2026-10-20T00:00:00.000Z");
    const other = searchThread(
      "other",
      "Notes on how to restore the nightly TV playback check",
      "2026-10-22T00:00:00.000Z",
    );
    const label = (thread: typeof tv) =>
      thread === tv ? "Restore the nightly TV playback check" : undefined;
    expect(
      searchSidebarThreads(
        [other, tv],
        "Restore the nightly TV playback check",
        contentKeys(),
        now,
        label,
      ).titleMatches[0],
    ).toBe(tv);
    for (const query of ["TV playback", "infra-361"]) {
      expect(searchSidebarThreads([tv], query, contentKeys(), now, label).titleMatches).toEqual([
        tv,
      ]);
    }
  });

  it("ranks word matches by recent use, then lists message matches once", () => {
    expect(searchSidebarThreads(threads, "work", contentKeys("thread-1", "thread-2"), now)).toEqual(
      {
        titleMatches: [threads[0], threads[2], threads[3]],
        contentMatches: [threads[1]],
      },
    );
  });
});

describe("groupSidebarThreadsByDomain", () => {
  it("heads the five tracker domains in order, then older domains, then untracked threads", () => {
    const record = (domain: string, domainLabel: string, subdomain: string | null = null) => ({
      domain,
      domainLabel,
      subdomain,
    });
    const records = new Map([
      ["refinery-1", record("refinery", "Refinery")],
      ["infra-1", record("infra", "Infra", "agents")],
      ["hwc-1", record("hwc", "HWC")],
      ["datax-1", record("datax", "DataX", "integrations")],
      ["infra-2", record("infra", "Infra")],
      ["home-1", record("home", "Home")],
    ]);
    const threads = [
      "untracked-1",
      "refinery-1",
      "infra-1",
      "hwc-1",
      "datax-1",
      "infra-2",
      "untracked-2",
      "home-1",
    ];

    const groups = groupSidebarThreadsByDomain(threads, (id) => records.get(id) ?? null).map(
      (group) => [group.domain, group.label, group.threads],
    );

    // Heartwood and Personal have no threads, so they get no heading.
    expect(groups).toEqual([
      ["datax", "DataX", ["datax-1"]],
      ["home", "Home", ["home-1"]],
      ["infra", "Infra", ["infra-1", "infra-2"]],
      ["hwc", "HWC", ["hwc-1"]],
      ["refinery", "Refinery", ["refinery-1"]],
      [null, "Not tracked", ["untracked-1", "untracked-2"]],
    ]);
    expect(groupSidebarThreadsByDomain(["untracked-1"], () => null)).toEqual([
      { domain: null, label: "Not tracked", threads: ["untracked-1"] },
    ]);
    expect(groupSidebarThreadsByDomain([], () => null)).toEqual([]);
  });

  it("labels a pinned row by domain and subdomain", () => {
    expect(pinnedTrackerRowLabel({ domain: "infra", subdomain: "agents" })).toBe("infra·agents");
    expect(pinnedTrackerRowLabel({ domain: "infra", subdomain: null })).toBe("infra");
    expect(pinnedTrackerRowLabel(null)).toBeNull();
  });
});

describe("trackerSidebarBranches", () => {
  const work = (id: string, patch: Partial<TrackerWorkSummary> = {}): TrackerWorkSummary => ({
    id,
    title: id,
    goal: "",
    domain: "infra",
    status: "active",
    state: "ok",
    openCards: 0,
    waitingOnYou: false,
    overdue: false,
    lastWork: null,
    progress: { done: 0, total: 0 },
    ...patch,
  });

  it("pins active and agentless orchestrators at the domain root without duplicating them in subdomains", () => {
    const records = new Map([
      [
        "t-datax-orch",
        {
          workId: "datax-orchestrator",
          domain: "datax",
          domainLabel: "DataX",
          subdomain: "maintenance",
        },
      ],
      [
        "t-v3",
        {
          workId: "v3-repairs",
          domain: "datax",
          domainLabel: "DataX",
          subdomain: "maintenance",
        },
      ],
    ]);
    const portfolio: Pick<TrackerPortfolio, "domains" | "works"> = {
      domains: [
        {
          id: "datax",
          label: "DataX",
          colour: null,
          orchestration: "orchestrated",
          orchestratorRecord: "datax-orchestrator",
          count: 2,
          needYou: 0,
          workIds: ["v3-repairs", "datax-orchestrator"],
          subdomains: [
            {
              id: "maintenance",
              label: "Maintenance",
              workIds: ["v3-repairs", "datax-orchestrator"],
            },
          ],
        },
        {
          id: "infra",
          label: "Infra",
          colour: null,
          orchestration: "orchestrated",
          orchestratorRecord: "infra-orchestrator",
          count: 2,
          needYou: 0,
          workIds: ["agent-layout", "infra-orchestrator"],
          subdomains: [
            { id: "agents", label: "Agents", workIds: ["infra-orchestrator"] },
            { id: "apps", label: "apps", workIds: ["agent-layout"] },
          ],
        },
      ],
      works: [
        work("datax-orchestrator", { domain: "datax", standing: true }),
        work("v3-repairs", { domain: "datax" }),
        work("infra-orchestrator", { domain: "infra", standing: true }),
        work("agent-layout", { domain: "infra" }),
      ],
    };

    const branches = trackerSidebarBranches(
      ["t-datax-orch", "t-v3"],
      (id) => records.get(id) ?? null,
      portfolio,
      [],
      false,
    );

    expect(
      branches.map((branch) => ({
        domain: branch.domain,
        sub: branch.subdomain,
        orchestratorWorkId: branch.orchestratorWorkId ?? null,
        threads: branch.threads,
        works: branch.works.map((entry) => entry.id),
      })),
    ).toEqual([
      {
        domain: "datax",
        sub: null,
        orchestratorWorkId: "datax-orchestrator",
        threads: ["t-datax-orch"],
        works: [],
      },
      {
        domain: "datax",
        sub: "maintenance",
        orchestratorWorkId: null,
        threads: ["t-v3"],
        works: [],
      },
      {
        domain: "infra",
        sub: null,
        orchestratorWorkId: "infra-orchestrator",
        threads: [],
        works: ["infra-orchestrator"],
      },
      // Agents held only infra-orchestrator, so it is omitted completely.
      {
        domain: "infra",
        sub: "apps",
        orchestratorWorkId: null,
        threads: [],
        works: ["agent-layout"],
      },
    ]);
  });

  it("keeps bots subdomains normal and resolves placed labels/ordering from hub catalogue with Not tracked last", () => {
    const records = new Map([
      ["t-servers", { workId: null, domain: "infra", domainLabel: "Infra", subdomain: "servers" }],
      ["t-bots", { workId: null, domain: "bots", domainLabel: "Bots", subdomain: "scheduled" }],
    ]);
    const portfolio: Pick<TrackerPortfolio, "domains" | "works" | "catalogue"> = {
      catalogue: [
        { id: "bots", label: "Bots", subdomains: [{ id: "scheduled", label: "Scheduled" }] },
        {
          id: "infra",
          label: "Infra",
          subdomains: [
            { id: "agents", label: "Agents" },
            { id: "servers", label: "Servers" },
            { id: "apps", label: "Apps" },
          ],
        },
        { id: "mail", label: "Mail", subdomains: [{ id: "daily", label: "Daily" }] },
      ],
      domains: [
        {
          id: "infra",
          label: "Infra",
          colour: null,
          orchestration: "orchestrated",
          orchestratorRecord: "infra-orchestrator",
          count: 2,
          needYou: 0,
          workIds: ["infra-orchestrator", "scout-api"],
          subdomains: [{ id: "apps", label: "Apps", workIds: ["scout-api"] }],
        },
        {
          id: "mail",
          label: "Mail",
          colour: null,
          orchestration: "manual",
          orchestratorRecord: null,
          count: 1,
          needYou: 0,
          workIds: ["mail-commitments"],
          subdomains: [{ id: "daily", label: "Daily", workIds: ["mail-commitments"] }],
        },
      ],
      works: [
        work("infra-orchestrator", { domain: "infra", standing: true }),
        work("scout-api", { domain: "infra" }),
        work("mail-commitments", { domain: "mail", standing: true }),
      ],
    };

    const branches = trackerSidebarBranches(
      ["t-loose", "t-servers", "t-bots"],
      (id) => records.get(id) ?? null,
      portfolio,
      ["", "mail"],
      false,
    );

    expect(
      branches.map((branch) => ({
        domain: branch.domain,
        sub: branch.subdomain,
        label: branch.label,
        threads: branch.threads,
        works: branch.works.map((entry) => entry.id),
      })),
    ).toEqual([
      { domain: "mail", sub: null, label: "Mail", threads: [], works: [] },
      { domain: "mail", sub: "daily", label: "Daily", threads: [], works: ["mail-commitments"] },
      { domain: "bots", sub: null, label: "Bots", threads: [], works: [] },
      { domain: "bots", sub: "scheduled", label: "Scheduled", threads: ["t-bots"], works: [] },
      { domain: "infra", sub: null, label: "Infra", threads: [], works: ["infra-orchestrator"] },
      // Placed infra/servers thread takes hub label "Servers" and sits before "Apps" per catalogue.
      { domain: "infra", sub: "servers", label: "Servers", threads: ["t-servers"], works: [] },
      { domain: "infra", sub: "apps", label: "Apps", threads: [], works: ["scout-api"] },
      { domain: null, sub: null, label: "Not tracked", threads: ["t-loose"], works: [] },
    ]);
  });

  it("applies needsYou filtering to orchestrators without leaking quiet ones", () => {
    const portfolio: Pick<TrackerPortfolio, "domains" | "works"> = {
      domains: [
        {
          id: "datax",
          label: "DataX",
          colour: null,
          orchestration: "orchestrated",
          orchestratorRecord: "datax-orchestrator",
          count: 1,
          needYou: 0,
          workIds: ["datax-orchestrator"],
          subdomains: [
            { id: "maintenance", label: "Maintenance", workIds: ["datax-orchestrator"] },
          ],
        },
        {
          id: "infra",
          label: "Infra",
          colour: null,
          orchestration: "orchestrated",
          orchestratorRecord: "infra-orchestrator",
          count: 1,
          needYou: 1,
          workIds: ["infra-orchestrator"],
          subdomains: [{ id: "agents", label: "Agents", workIds: ["infra-orchestrator"] }],
        },
      ],
      works: [
        work("datax-orchestrator", { domain: "datax", waitingOnYou: false, standing: true }),
        work("infra-orchestrator", { domain: "infra", waitingOnYou: true, standing: true }),
      ],
    };

    const branches = trackerSidebarBranches([], () => null, portfolio, [], true);

    expect(
      branches.map((branch) => ({
        domain: branch.domain,
        sub: branch.subdomain,
        orchestratorWorkId: branch.orchestratorWorkId ?? null,
        works: branch.works.map((entry) => entry.id),
      })),
    ).toEqual([
      {
        domain: "infra",
        sub: null,
        orchestratorWorkId: "infra-orchestrator",
        works: ["infra-orchestrator"],
      },
    ]);
  });

  it("includes orchestrator threads with open T3 decision digests in needsYou", () => {
    const portfolio: Pick<TrackerPortfolio, "domains" | "works"> = {
      domains: [
        {
          id: "datax",
          label: "DataX",
          colour: null,
          orchestration: "orchestrated",
          orchestratorRecord: "datax-orchestrator",
          count: 1,
          needYou: 0,
          workIds: ["datax-orchestrator"],
          subdomains: [],
        },
        {
          id: "infra",
          label: "Infra",
          colour: null,
          orchestration: "orchestrated",
          orchestratorRecord: "infra-orchestrator",
          count: 1,
          needYou: 0,
          workIds: ["infra-orchestrator"],
          subdomains: [],
        },
      ],
      works: [
        work("datax-orchestrator", { domain: "datax", waitingOnYou: false, standing: true }),
        work("infra-orchestrator", { domain: "infra", waitingOnYou: false, standing: true }),
      ],
    };
    const records = new Map<string, SidebarTrackerRecord>([
      [
        "t-datax",
        { domain: "datax", domainLabel: "DataX", subdomain: null, workId: "datax-orchestrator" },
      ],
      [
        "t-infra",
        { domain: "infra", domainLabel: "Infra", subdomain: null, workId: "infra-orchestrator" },
      ],
    ]);

    const branches = trackerSidebarBranches(
      ["t-datax", "t-infra"],
      (id) => records.get(id) ?? null,
      portfolio,
      [],
      true,
      undefined,
      (id) => id === "t-datax",
    );

    expect(
      branches.map((branch) => ({
        domain: branch.domain,
        sub: branch.subdomain,
        orchestratorWorkId: branch.orchestratorWorkId ?? null,
        threads: branch.threads,
        works: branch.works.map((entry) => entry.id),
      })),
    ).toEqual([
      {
        domain: "datax",
        sub: null,
        orchestratorWorkId: "datax-orchestrator",
        threads: ["t-datax"],
        works: [],
      },
    ]);
  });
});
