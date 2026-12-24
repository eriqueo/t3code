import {
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type IssueDetail,
  type OrchestrationProjectShell,
  type ThreadIssueLink,
  SourceControlProviderKind,
  TrackerV2Error,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import {
  IssueTrackerError,
  type StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/ai";

import * as IssueService from "../../../issue/IssueService.ts";
import * as IssueTrackerRegistry from "../../../issue/IssueTrackerRegistry.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "../../../orchestration-v2/ThreadIssueService.ts";
import { v2PullRequestThread } from "../../../orchestration-v2/testkit/pullRequestFixtures.ts";
import * as IssueTrackerBindings from "../../../persistence/IssueTrackerBindings.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../project/RepositoryIdentityResolver.ts";
import * as TrackerV2Hub from "../../../tracker/TrackerV2Hub.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as IssuesHandlers from "./handlers.ts";
import { IssuesToolkit } from "./tools.ts";

const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const GITHUB = IssueTrackerKind.make("github");

const invocation = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(capabilities),
  issuedAt: 1,
});

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  repositoryIdentity: {
    canonicalKey: "github.com/t3tools/t3code",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:T3Tools/T3Code.git",
    },
    provider: SourceControlProviderKind.make("github"),
    displayName: "T3Tools/T3Code",
    owner: "T3Tools",
    name: "T3Code",
  },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

function makeThread(issues: ReadonlyArray<ThreadIssueLink>) {
  return {
    ...v2PullRequestThread({
      id: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Thread",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      pullRequests: [],
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-20T00:00:00.000Z",
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      latestUserMessageAt: "2026-08-20T00:00:00.000Z",
    }),
    issues,
  };
}

const detail: IssueDetail = {
  tracker: GITHUB,
  host: "github.com",
  scope: "t3tools/t3code",
  key: "7",
  displayKey: "#7",
  title: "Seven",
  url: "https://github.com/T3Tools/T3Code/issues/7",
  author: null,
  state: { category: "open", name: "open" },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-02T00:00:00.000Z",
  closedAt: null,
  assignees: [],
  labels: [],
  commentCount: 0,
  projectId: PROJECT_ID,
  projectTitle: "Project",
  writable: true,
  capabilities: {
    create: true,
    edit: true,
    comment: true,
    labels: true,
    assignees: true,
    reactions: false,
    templates: false,
    linkedPullRequests: true,
    events: true,
    search: true,
  },
  states: [],
  viewerPermissions: { setState: true, comment: true, edit: true, labels: true, assignees: true },
  viewer: null,
  body: "",
  comments: [],
  commentsCursor: null,
  events: [],
  linkedPullRequests: [],
};

const projectLayer = Layer.mock(ProjectService.ProjectService)({
  getShell: (id) => Effect.succeed(id === PROJECT_ID ? Option.some(project) : Option.none()),
  listShells: () => Effect.succeed([project]),
});

/** What the Tracker hub answers: its tickets, the domains the test thread works in, or nothing. */
interface HubFixture {
  readonly tickets?: Readonly<Record<string, { id: string; title: string; domain: string }>>;
  readonly domains?: ReadonlyArray<string>;
  readonly unreachable?: boolean;
}

const hubLayer = (hub: HubFixture) => {
  const down = () =>
    Effect.fail(
      new TrackerV2Error({ reason: "unreachable", status: null, detail: "The hub is down." }),
    );
  const work = (id: string, domainId: string, title: string) => ({
    id,
    domainId,
    title,
    session: { surface: "t3", id: THREAD_ID, host: "hwc-work" },
    tag: "ticket",
    status: "active" as const,
    summary: "",
    parentId: null,
    openAskCount: 0,
    hasPlan: false,
    createdAt: "",
    updatedAt: "",
    plan: "",
  });
  return Layer.mock(TrackerV2Hub.TrackerV2Hub)({
    workDetail: ({ id }) => {
      if (hub.unreachable) return down();
      const ticket = hub.tickets?.[id];
      if (!ticket)
        return Effect.fail(
          new TrackerV2Error({ reason: "notFound", status: 404, detail: "Not found." }),
        );
      return Effect.succeed({
        schemaVersion: 2,
        work: work(id, ticket.domain, ticket.title),
        asks: [],
        events: [],
      });
    },
    workList: ({ sessionId }) =>
      Effect.succeed({
        schemaVersion: 2,
        items:
          sessionId === THREAD_ID
            ? (hub.domains ?? []).map((domain) => work(domain, domain, domain))
            : [],
      }),
  });
};

const makeHarness = Effect.fn("makeIssuesToolkitHarness")(function* (
  issues: ReadonlyArray<ThreadIssueLink> = [],
  issueLayer?: Layer.Layer<IssueService.IssueService>,
  hub: HubFixture = {},
) {
  const links = yield* Ref.make<ReadonlyArray<ThreadIssueService.LinkThreadIssueInput>>([]);
  const unlinks = yield* Ref.make<ReadonlyArray<ThreadIssueService.UnlinkThreadIssueInput>>([]);
  const layerDependencies = Layer.mergeAll(
    projectLayer,
    Layer.mock(Orchestrator.OrchestratorV2)({
      getThreadShell: (id) => Effect.succeed(id === THREAD_ID ? makeThread(issues) : null),
    }),
    issueLayer ??
      Layer.mock(IssueService.IssueService)({
        detail: () => Effect.succeed(detail),
        linkMetadata: () => Effect.succeed(detail),
        projectScope: (projectId) =>
          Effect.succeed({
            projectId,
            tracker: GITHUB,
            host: "github.com",
            scope: "t3tools/t3code",
          }),
        resolveUrl: (url) =>
          Effect.succeed({
            projectId: PROJECT_ID,
            tracker: GITHUB,
            host: "github.com",
            scope: "t3tools/t3code",
            key: url.split("/").at(-1)!,
            writable: true,
          }),
      }),
    Layer.mock(ThreadIssueService.ThreadIssueService)({
      link: (input) =>
        Ref.update(links, (recorded) => [...recorded, input]).pipe(
          Effect.as({ alreadyLinked: false }),
        ),
      unlink: (input) =>
        Ref.update(unlinks, (recorded) => [...recorded, input]).pipe(
          Effect.as({ wasLinked: true }),
        ),
    }),
    hubLayer(hub),
    McpToolAccessTestkit.liveThreadsLayer,
  );
  const toolkit = yield* IssuesToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(IssuesHandlers.layer).pipe(
        Layer.provide(layerDependencies),
      ),
    ),
  );
  const call = <Name extends keyof typeof IssuesToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = ["issues"],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof IssuesToolkit.tools)[Name]>,
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation(capabilities)),
      Effect.provide(layerDependencies),
    );
  return { links, unlinks, call };
});

describe("issue toolkit handlers", () => {
  it.effect("returns a Linear issue by URL with one issue read left before the rate limit", () =>
    Effect.gen(function* () {
      const tracker = IssueTrackerKind.make("linear");
      const host = "linear.app";
      const url = "https://linear.app/acme/issue/ENG-7/seven";
      const readsLeft = yield* Ref.make(1);
      const linear: StandaloneIssueTrackerApi = {
        kind: tracker,
        capabilities: detail.capabilities,
        standalone: {
          tracker,
          displayName: "Linear",
          host,
          scopeNoun: "team",
          credential: { label: "Personal API key", helpUrl: null },
        },
        parseIssueUrl: (link) =>
          link.href === url ? { host, workspace: "acme", scope: "ENG", key: "ENG-7" } : null,
        probeCredential: () => Effect.succeed({ account: "user", scopes: [] }),
        getViewer: () => Effect.succeed("user"),
        listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
        getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
        getIssue: ({ key }) =>
          Ref.getAndUpdate(readsLeft, (left) => left - 1).pipe(
            Effect.flatMap((left) =>
              left > 0
                ? Effect.succeed({
                    ...detail,
                    reactions: [],
                    key,
                    url,
                    displayKey: key,
                    body: "Repro steps",
                  })
                : Effect.fail(
                    new IssueTrackerError({
                      tracker,
                      operation: "getIssue",
                      reason: "rate-limited",
                      detail: "Linear's rate limit was reached.",
                    }),
                  ),
            ),
          ),
      };
      const issueLayer = IssueService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            projectLayer,
            Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
            Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
              list: () => Effect.succeed(new Map([[PROJECT_ID, { tracker, scope: "ENG" }]])),
            }),
            Layer.succeed(
              IssueTrackerRegistry.IssueTrackerRegistry,
              IssueTrackerRegistry.fromTrackers([linear]),
            ),
          ),
        ),
      );
      const harness = yield* makeHarness([], issueLayer);
      const result = yield* harness.call("read_issue", { url }).pipe(Effect.result);
      expect(result).toMatchObject({
        _tag: "Success",
        success: { url, displayKey: "ENG-7", title: "Seven", body: "Repro steps" },
      });
    }),
  );

  it.effect("files an issue in the bound Linear team an agent names", () =>
    Effect.gen(function* () {
      const tracker = IssueTrackerKind.make("linear");
      const host = "linear.app";
      const filedIn = yield* Ref.make<ReadonlyArray<string>>([]);
      const linear: StandaloneIssueTrackerApi = {
        kind: tracker,
        capabilities: detail.capabilities,
        standalone: {
          tracker,
          displayName: "Linear",
          host,
          scopeNoun: "team",
          credential: { label: "Personal API key", helpUrl: null },
        },
        parseIssueUrl: () => null,
        probeCredential: () => Effect.succeed({ account: "user", scopes: [] }),
        getViewer: () => Effect.succeed("user"),
        listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
        getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
        getIssue: () => Effect.die("unused"),
        create: ({ scope }) =>
          Ref.update(filedIn, (teams) => [...teams, scope]).pipe(
            Effect.as({
              key: `${scope}-1`,
              url: `https://linear.app/acme/issue/${scope}-1`,
              displayKey: `${scope}-1`,
            }),
          ),
      };
      const issueLayer = IssueService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            projectLayer,
            Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
            Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
              list: () =>
                Effect.succeed(
                  new Map([[PROJECT_ID, { tracker, scope: "ENG", additionalScopes: ["OPS"] }]]),
                ),
            }),
            Layer.succeed(
              IssueTrackerRegistry.IssueTrackerRegistry,
              IssueTrackerRegistry.fromTrackers([linear]),
            ),
          ),
        ),
      );
      const harness = yield* makeHarness([], issueLayer);

      expect(
        yield* harness.call("create_issue", { title: "Backup ran twice", scope: "ops" }),
      ).toMatchObject({ tracker, scope: "OPS", key: "OPS-1" });
      expect(yield* harness.call("create_issue", { title: "Label typo" })).toMatchObject({
        scope: "ENG",
        key: "ENG-1",
      });
      const unbound = yield* harness
        .call("create_issue", { title: "Flaky test", scope: "QA" })
        .pipe(Effect.flip);
      expect(unbound).toMatchObject({ _tag: "IssueOperationError", reason: "not-found" });
      expect(unbound.message).toContain("Use one of: ENG, OPS.");
      expect(yield* Ref.get(filedIn)).toEqual(["OPS", "ENG"]);
    }),
  );

  it.effect("refuses a credential without the issues capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* harness
        .call("list_thread_issues", {}, ["pull-requests"])
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "McpCapabilityUnavailableError", capability: "issues" });
      // Naming the project or the issue outright must not skip the check.
      const refused = { _tag: "McpCapabilityUnavailableError", capability: "issues" };
      expect(
        yield* harness
          .call("list_issues", { projectId: PROJECT_ID }, ["pull-requests"])
          .pipe(Effect.flip),
      ).toMatchObject(refused);
      expect(
        yield* harness
          .call("read_issue", { projectId: PROJECT_ID, key: "7" }, ["pull-requests"])
          .pipe(Effect.flip),
      ).toMatchObject(refused);
      expect(
        yield* harness
          .call("read_issue", { projectId: PROJECT_ID, url: detail.url }, ["pull-requests"])
          .pipe(Effect.flip),
      ).toMatchObject(refused);
    }),
  );

  it.effect("links by URL with source agent on the token's thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("link_issue", {
        url: "https://github.com/T3Tools/T3Code/issues/7",
      });
      expect(result).toEqual({
        projectId: PROJECT_ID,
        tracker: "github",
        host: "github.com",
        scope: "t3tools/t3code",
        key: "7",
        url: "https://github.com/T3Tools/T3Code/issues/7",
        alreadyLinked: false,
      });
      expect(yield* Ref.get(harness.links)).toEqual([
        {
          threadId: THREAD_ID,
          ref: {
            projectId: PROJECT_ID,
            tracker: "github",
            host: "github.com",
            scope: "t3tools/t3code",
            key: "7",
          },
          url: "https://github.com/T3Tools/T3Code/issues/7",
          displayKey: detail.displayKey,
          title: detail.title,
          source: "agent",
        },
      ]);
    }),
  );

  it.effect("reads but refuses to link an issue another project only lends its tracker for", () =>
    Effect.gen(function* () {
      const lent = { ...detail, projectId: ProjectId.make("other"), writable: false };
      const harness = yield* makeHarness(
        [],
        Layer.mock(IssueService.IssueService)({
          detail: () => Effect.succeed(lent),
          linkMetadata: () => Effect.succeed(lent),
          resolveUrl: (url) =>
            Effect.succeed({
              projectId: ProjectId.make("other"),
              tracker: GITHUB,
              host: "github.com",
              scope: "acme/api",
              key: url.split("/").at(-1)!,
              writable: false,
            }),
        }),
      );
      const url = "https://github.com/acme/api/issues/5";
      expect(yield* harness.call("read_issue", { url })).toMatchObject({ key: "5" });
      for (const params of [{ url }, { url, projectId: PROJECT_ID }]) {
        expect(yield* harness.call("link_issue", params).pipe(Effect.flip)).toMatchObject({
          _tag: "IssueOperationError",
          operation: "link",
        });
      }
      expect(yield* Ref.get(harness.links)).toEqual([]);
    }),
  );

  it.effect("lists linked issues from the thread shell as they were named when linked", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness([
        {
          tracker: GITHUB,
          host: "github.com",
          scope: "t3tools/t3code",
          key: "7",
          projectId: PROJECT_ID,
          url: detail.url,
          source: "manual",
          linkedAt: "2026-08-10T00:00:00.000Z",
          displayKey: "#7",
          title: "Seven",
        },
      ]);
      const result = yield* harness.call("list_thread_issues", {});
      expect(result.issues).toMatchObject([{ key: "7", title: "Seven", displayKey: "#7" }]);
      const unlinked = yield* harness.call("unlink_issue", { url: detail.url });
      expect(unlinked.wasLinked).toBe(true);
    }),
  );

  describe("Tracker tickets (infra-269)", () => {
    const datax35 = {
      id: "datax-35",
      title: "Restore SR provenance",
      domain: "datax",
      status: "open",
    };
    const infra269 = {
      id: "infra-269",
      title: "Native ticket links",
      domain: "infra",
      status: "owned",
    };
    const tickets = { "datax-35": datax35, "infra-269": infra269 };
    const ticketUrl = "https://projects.hwc.iheartwoodcraft.com/t/datax-35";

    it.effect("links a ticket from the thread's own domain, read-only, to its hub page", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness([], undefined, { tickets, domains: ["datax"] });
        const result = yield* harness.call("link_issue", { key: "datax-35" });
        const ref = {
          projectId: PROJECT_ID,
          tracker: "tracker",
          host: "projects.hwc.iheartwoodcraft.com",
          scope: "datax",
          key: "datax-35",
        };
        expect(result).toEqual({ ...ref, url: ticketUrl, alreadyLinked: false });
        expect(yield* Ref.get(harness.links)).toEqual([
          {
            threadId: THREAD_ID,
            ref,
            url: ticketUrl,
            displayKey: "datax-35",
            title: datax35.title,
            source: "agent",
          },
        ]);
        // The hub page URL names the same ticket.
        const byUrl = yield* harness.call("link_issue", { url: ticketUrl });
        expect(byUrl.key).toBe("datax-35");
      }),
    );

    it.effect("refuses another domain's ticket and links nothing", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness([], undefined, { tickets, domains: ["datax"] });
        const error = yield* harness.call("link_issue", { key: "infra-269" }).pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "NativeTicketLinkRefusedError",
          reason: "other-domain",
        });
        expect(error.message).toBe(
          "infra-269 is a infra ticket, and this thread works in datax. Link only tickets from your own domain.",
        );
        expect(yield* Ref.get(harness.links)).toEqual([]);
      }),
    );

    it.effect(
      "refuses a thread with no Tracker work, an unknown ticket and an unreachable hub",
      () =>
        Effect.gen(function* () {
          const unlinked = yield* makeHarness([], undefined, { tickets, domains: [] });
          expect(
            yield* unlinked.call("link_issue", { key: "datax-35" }).pipe(Effect.flip),
          ).toMatchObject({ reason: "no-tracker-work" });
          const linked = yield* makeHarness([], undefined, { tickets, domains: ["datax"] });
          expect(
            yield* linked.call("link_issue", { key: "datax-999" }).pipe(Effect.flip),
          ).toMatchObject({ reason: "not-found", message: "Tracker has no ticket datax-999." });
          const down = yield* makeHarness([], undefined, { unreachable: true });
          expect(
            yield* down.call("link_issue", { key: "datax-35" }).pipe(Effect.flip),
          ).toMatchObject({ reason: "hub-unavailable" });
          for (const harness of [unlinked, linked, down]) {
            expect(yield* Ref.get(harness.links)).toEqual([]);
          }
        }),
    );

    it.effect(
      "leaves a key to the project's tracker when one of its scopes is spelled like it",
      () =>
        Effect.gen(function* () {
          const issueLayer = Layer.mock(IssueService.IssueService)({
            linkMetadata: () => Effect.succeed(detail),
            projectScope: (projectId) =>
              Effect.succeed({ projectId, tracker: GITHUB, host: "github.com", scope: "datax" }),
          });
          const harness = yield* makeHarness([], issueLayer, { tickets, domains: ["datax"] });
          const result = yield* harness.call("link_issue", { key: "datax-35" });
          expect(result).toMatchObject({ tracker: "github", scope: "datax", key: "datax-35" });
        }),
    );

    it.effect("unlinks a linked ticket by id without asking the hub", () =>
      Effect.gen(function* () {
        const link: ThreadIssueLink = {
          tracker: IssueTrackerKind.make("tracker"),
          host: "projects.hwc.iheartwoodcraft.com",
          scope: "datax",
          key: "datax-35",
          projectId: PROJECT_ID,
          url: ticketUrl,
          source: "agent",
          linkedAt: "2026-12-10T00:00:00.000Z",
          displayKey: "datax-35",
          title: datax35.title,
        };
        const harness = yield* makeHarness([link], undefined, { unreachable: true });
        const result = yield* harness.call("unlink_issue", { key: "datax-35" });
        expect(result).toEqual({
          projectId: PROJECT_ID,
          tracker: "tracker",
          host: "projects.hwc.iheartwoodcraft.com",
          scope: "datax",
          key: "datax-35",
          url: ticketUrl,
          wasLinked: true,
        });
        expect((yield* Ref.get(harness.unlinks))[0]?.key).toEqual(link);
      }),
    );
  });
});
