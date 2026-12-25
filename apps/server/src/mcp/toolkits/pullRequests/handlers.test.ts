import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ServerCommand as OrchestrationCommand,
  PullRequestOperationError,
  type OrchestrationProjectShell,
  type PullRequestActionInput,
  type PullRequestDiffResult,
  type PullRequestSubmitReviewInput,
  type PullRequestActivity,
  type PullRequestListInput,
  type PullRequestDetail,
  type PullRequestRef,
  type PullRequestReviewGuideResult,
  type ThreadPullRequestLink,
  type RuntimeMode,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { McpSchema, type Tool } from "effect/ai";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";

import * as GitManager from "../../../git/GitManager.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import {
  type PullRequestTestThread,
  v2PullRequestThread,
} from "../../../orchestration-v2/testkit/pullRequestFixtures.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../project/RepositoryIdentityResolver.ts";
import * as PullRequestFilesViewed from "../../../persistence/PullRequestFilesViewed.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as PullRequestProviderRegistry from "../../../pullRequest/PullRequestProviderRegistry.ts";
import * as PullRequestReadCache from "../../../pullRequest/PullRequestReadCache.ts";
import * as PullRequestWatchService from "../../../pullRequest/PullRequestWatchService.ts";
import * as PullRequestReviewGuideService from "../../../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestService from "../../../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as SourceControlProviderRegistry from "../../../sourceControl/SourceControlProviderRegistry.ts";
import * as WorkspaceFolders from "../../../workspace/WorkspaceFolders.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as PullRequestsHandlers from "./handlers.ts";
import { PullRequestsToolkit } from "./tools.ts";

const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");

const testCrypto = SecureRandom.make((size) => new Uint8Array(size).fill(7));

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

function makeProject(
  repositoryIdentity: OrchestrationProjectShell["repositoryIdentity"] = {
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
): OrchestrationProjectShell {
  return {
    id: PROJECT_ID,
    title: "Project",
    workspaceRoot: "/workspace/project",
    defaultModelSelection: null,
    scripts: [],
    repositoryIdentity,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
  };
}

function makeThread(pullRequests: ReadonlyArray<ThreadPullRequestLink>): PullRequestTestThread {
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-20T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    latestUserMessageAt: "2026-08-20T00:00:00.000Z",
  };
}

function makeLink(
  number: number,
  overrides: Partial<ThreadPullRequestLink> & {
    readonly headBranch?: string;
    readonly baseBranch?: string;
  } = {},
): ThreadPullRequestLink {
  const { headBranch, baseBranch, ...rest } = overrides;
  return {
    host: "github.com",
    repository: "t3tools/t3code",
    number,
    url: `https://github.com/t3tools/t3code/pull/${number}`,
    source: "manual",
    linkedAt: "2026-08-10T00:00:00.000Z",
    snapshot:
      headBranch === undefined
        ? null
        : {
            state: "open",
            title: `PR ${number}`,
            headBranch,
            baseBranch: baseBranch ?? "main",
            isDraft: false,
            updatedAt: null,
            syncedAt: "2026-08-27T00:00:00.000Z",
          },
    stack: null,
    ...rest,
  };
}

interface HarnessOptions {
  readonly thread?: PullRequestTestThread | null;
  readonly project?: OrchestrationProjectShell | null;
  readonly reject?: (command: OrchestrationCommand) => string | null;
  readonly projects?: ReadonlyArray<OrchestrationProjectShell>;
  readonly generate?: (
    input: PullRequestRef,
  ) => Effect.Effect<
    PullRequestReviewGuideResult & { started: boolean },
    PullRequestOperationError
  >;
  readonly pullRequests?: Partial<PullRequestService.PullRequestService["Service"]>;
  readonly git?: Partial<GitManager.GitManager["Service"]>;
  readonly managedPolicy?: Parameters<typeof ServerSettings.layerTest>[1];
  /** What each checkout's remotes resolve to, by its path. */
  readonly checkouts?: Readonly<Record<string, OrchestrationProjectShell["repositoryIdentity"]>>;
  readonly localOnlyCheckouts?: ReadonlyArray<string>;
  /** Older lookups still cached, which only a refresh replaces with `checkouts`. */
  readonly cachedCheckouts?: HarnessOptions["checkouts"];
}

const NO_GUIDE: PullRequestReviewGuideResult = { guide: null, run: null, currentHeadSha: "head-1" };

const makeHarness = Effect.fn("makePullRequestsToolkitHarness")(function* (
  options: HarnessOptions = {},
) {
  const commands = yield* Ref.make<ReadonlyArray<OrchestrationCommand>>([]);
  const guideRequests = yield* Ref.make<ReadonlyArray<PullRequestRef>>([]);
  const thread = options.thread === undefined ? makeThread([]) : options.thread;
  const project = options.project === undefined ? makeProject() : options.project;
  const dispatch: Orchestrator.OrchestratorV2Shape["dispatch"] = (command) =>
    Effect.gen(function* () {
      const rejection = options.reject?.(command) ?? null;
      if (rejection !== null)
        return yield* new Orchestrator.OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: rejection,
        });
      yield* Ref.update(commands, (recorded) => [...recorded, command]);
      return { sequence: 1, storedEvents: [] };
    });
  const cached = new Map(Object.entries(options.cachedCheckouts ?? {}));
  const layerDependencies = Layer.mergeAll(
    Layer.mock(PullRequestWatchService.PullRequestWatchService)({}),
    Layer.mock(ProjectService.ProjectService)({
      getShell: () => Effect.succeed(Option.fromNullishOr(project)),
      listShells: () => Effect.succeed(options.projects ?? (project ? [project] : [])),
    }),
    Layer.mock(PullRequestReviewGuideService.PullRequestReviewGuideService)({
      get: () => Effect.succeed(NO_GUIDE),
      generate: (input) =>
        Ref.update(guideRequests, (recorded) => [...recorded, input]).pipe(
          Effect.andThen(
            options.generate?.(input) ??
              Effect.succeed({
                ...NO_GUIDE,
                run: {
                  _tag: "Running" as const,
                  headSha: "head-1",
                  startedAt: "2026-10-11T00:00:00.000Z",
                },
                started: true,
              }),
          ),
        ),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      getThreadShell: (id) =>
        Effect.succeed(id === thread?.id ? v2PullRequestThread(thread) : null),
      dispatch,
    }),
    Layer.mock(PullRequestService.PullRequestService)({
      addressedProject: () => Effect.succeed(project ?? undefined),
      ...options.pullRequests,
    }),
    Layer.mock(GitManager.GitManager)({
      pullRequestDetail: ({ reference }) =>
        options.pullRequests?.detail?.({ ...reference, allowStale: false }) ??
        Effect.die("pullRequests.detail is not mocked"),
      ...options.git,
    }),
    Layer.mock(WorkspaceFolders.WorkspaceFolders)({
      forThread: () =>
        Effect.succeed({
          folders: (project?.trackedFolders ?? []).map((folder) => ({
            name: folder.name,
            path: folder.path,
            isGitRepository: true,
          })),
          extraRoots: [],
        }),
    }),
    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
      resolve: (cwd, lookup) =>
        Effect.sync(() => {
          if (lookup?.refresh || !cached.has(cwd))
            cached.set(cwd, options.checkouts?.[cwd] ?? null);
          return cached.get(cwd) ?? null;
        }),
      hasOnlyLocalRemotes: (cwd) =>
        Effect.succeed(options.localOnlyCheckouts?.includes(cwd) ?? false),
    }),
    Layer.succeed(SecureRandom.SecureRandom, testCrypto),
    NodeServices.layer,
    ServerSettings.layerTest({}, options.managedPolicy),
    McpToolAccessTestkit.liveThreadsLayer,
  );
  const toolkit = yield* PullRequestsToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(PullRequestsHandlers.layer).pipe(
        Layer.provide(layerDependencies),
      ),
    ),
  );
  const call = <Name extends keyof typeof PullRequestsToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = ["pull-requests"],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof PullRequestsToolkit.tools)[Name]>,
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation(capabilities)),
      Effect.provide(layerDependencies),
    );
  return { commands, guideRequests, call };
});

/** A fake forge that records the pull request each write reaches. */
function recordingForge() {
  const writes: Array<PullRequestRef & { readonly write: string }> = [];
  const record =
    (write: string) =>
    ({ projectId, host, repository, number }: PullRequestRef) =>
      Effect.sync(() => void writes.push({ write, projectId, host, repository, number }));
  const pullRequests: HarnessOptions["pullRequests"] = {
    update: record("update"),
    comment: record("respond"),
    submitReview: record("review"),
    runAction: record("merge"),
    rerunChecks: (ref) => record("rerun")(ref).pipe(Effect.as([])),
    summary: () => Effect.succeed({ state: "merged" } as never),
  };
  return { writes, pullRequests };
}

type Harness = Effect.Success<ReturnType<typeof makeHarness>>;
type WriteTarget = { readonly repository?: string; readonly number?: number };

const WRITES = [
  {
    write: "update",
    call: (harness: Harness, target: WriteTarget) =>
      harness.call("pull_request_update", { ...target, body: "Edited." }),
  },
  {
    write: "respond",
    call: (harness: Harness, target: WriteTarget) =>
      harness.call("pull_request_respond", { ...target, body: "Done." }),
  },
  {
    write: "review",
    call: (harness: Harness, target: WriteTarget) =>
      harness.call("pull_request_review", { ...target, verdict: "comment", body: "Read." }),
  },
  {
    write: "merge",
    call: (harness: Harness, target: WriteTarget) =>
      harness.call("pull_request_merge", { ...target, expectedHeadSha: "c0ffee1" }),
  },
];

/** Each write reached the forge once, on the pull request named. */
const writtenTo = (host: string, repository: string, number: number) =>
  WRITES.map(({ write }) => ({ write, projectId: PROJECT_ID, host, repository, number }));

/**
 * The real PullRequestService over fake GitHub and GitLab transports, which record each write
 * they receive. Each forge serves a PR at the URL `urlOf` gives it.
 */
const realForges = Effect.fn("realForges")(function* (options: {
  readonly project: OrchestrationProjectShell;
  readonly checkouts: Readonly<Record<string, OrchestrationProjectShell["repositoryIdentity"]>>;
  readonly urlOf: (ref: { host: string; repository: string; number: number }) => string;
}) {
  const writes: Array<{ write: string; host: string; repository: string; number: number }> = [];
  const forge = (kind: string) => {
    const record =
      (write: string) =>
      ({ host, repository, number }: { host: string; repository: string; number: number }) =>
        Effect.sync(() => void writes.push({ write, host, repository, number }));
    return fakePullRequestProvider(kind, {
      getChangeRequest: (ref) =>
        Effect.succeed({
          number: ref.number,
          title: `PR ${ref.number}`,
          url: options.urlOf(ref),
          author: { login: "octocat", name: null, avatarUrl: null },
          headBranch: "topic",
          headSha: "c0ffee1",
          baseBranch: "main",
          state: "open",
          isDraft: false,
          mergeability: "mergeable",
          additions: 1,
          deletions: 0,
          createdAt: "2026-08-01T00:00:00.000Z",
          updatedAt: "2026-08-02T00:00:00.000Z",
          reviewRequestLogins: [],
          labels: [],
          body: "Body",
          changedFiles: 1,
          mergedAt: null,
          closedAt: null,
          reviewers: [],
          // A rerun is told only its checks, so this one carries the PR it belongs to.
          checks: [
            {
              name: "test",
              status: "failure",
              description: null,
              url: null,
              nativeId: String(ref.number),
            },
          ],
          mergeCapabilities: { merge: true, squash: true, rebase: true },
          viewerPermissions: {
            actions: ["merge"],
            comment: true,
            resolve: true,
            verdicts: ["comment", "approve", "request-changes"],
            requestReviewers: true,
          },
        }),
      updateChangeRequest: record("update"),
      comment: record("respond"),
      submitReview: record("review"),
      runAction: record("merge"),
      rerunChecks: ({ host, repository, checks }) =>
        record("rerun")({ host, repository, number: Number(checks[0]!.nativeId) }).pipe(
          Effect.as(checks.map(({ name }) => ({ name, rerun: true, detail: null }))),
        ),
    });
  };
  const context = yield* Layer.build(
    Layer.mergeAll(
      NodeCrypto.layer,
      ServerSettings.layerTest({}),
      Layer.succeed(
        PullRequestProviderRegistry.PullRequestProviderRegistry,
        PullRequestProviderRegistry.fromProviders([forge("github"), forge("gitlab")]),
      ),
      Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
        resolveLink: () => Effect.undefined,
        get: () => Effect.succeed({} as never),
      }),
      Layer.mock(ProjectService.ProjectService)({
        listShells: () => Effect.succeed([options.project]),
        getShell: () => Effect.succeedSome(options.project),
        topologyRevision: Effect.succeed(0),
      }),
      Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
        resolve: (cwd) => Effect.succeed(options.checkouts[cwd] ?? null),
      }),
      SourceControlRateLimit.layer,
      PullRequestFilesViewed.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
      Layer.effect(PullRequestReadCache.PullRequestReadCache, PullRequestReadCache.make).pipe(
        Layer.provide(KeyValueStore.layerMemory),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );
  const service = yield* Effect.provideContext(PullRequestService.make, context);
  return { service, writes };
});

describe("pull request toolkit handlers", () => {
  it.effect("refuses a credential without the pull-requests capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* harness
        .call("list_thread_pull_requests", {}, ["preview"])
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "McpCapabilityUnavailableError",
        capability: "pull-requests",
        threadId: THREAD_ID,
      });
      expect(yield* Ref.get(harness.commands)).toEqual([]);
    }),
  );

  it.effect("links by URL with source agent on the token's thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("link_pull_request", {
        url: "https://github.com/T3Tools/T3Code/pull/123/files",
      });
      expect(result).toEqual({
        host: "github.com",
        repository: "t3tools/t3code",
        number: 123,
        url: "https://github.com/T3Tools/T3Code/pull/123/files",
        alreadyLinked: false,
      });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        {
          type: "thread.pull-request.link",
          threadId: THREAD_ID,
          host: "github.com",
          repository: "t3tools/t3code",
          number: 123,
          source: "agent",
        },
      ]);
    }),
  );

  it.effect.each([
    {
      url: "https://VCS.example.com/review/123456?view=files#comments",
      host: "vcs.example.com",
    },
    { url: "http://VCS.example.com:8080/review/123456", host: "vcs.example.com:8080" },
  ])("preserves an unrecognised URL $url with an explicit repository and number", ({ url, host }) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ project: makeProject(null) });
      const result = yield* harness.call("link_pull_request", {
        url,
        repository: "Team/Project",
        number: 123456,
        host: "ignored.example.com",
      });
      expect(result).toEqual({
        host,
        repository: "team/project",
        number: 123456,
        url,
        alreadyLinked: false,
      });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.link", host, repository: "team/project", url },
      ]);
    }),
  );

  it.effect("keeps recognised URL fields authoritative over explicit target fields", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("link_pull_request", {
        url: "https://github.com/T3Tools/T3Code/pull/123",
        host: "vcs.example.com",
        repository: "team/project",
        number: 456,
      });
      expect(result).toMatchObject({
        host: "github.com",
        repository: "t3tools/t3code",
        number: 123,
      });
    }),
  );

  it.effect("deduplicates and unlinks an unrecognised URL by its explicit key", () =>
    Effect.gen(function* () {
      const url = "https://vcs.example.com/review/123456";
      const harness = yield* makeHarness({
        thread: makeThread([
          makeLink(123456, { host: "vcs.example.com", repository: "team/project", url }),
        ]),
      });
      const input = { url, repository: "Team/Project", number: 123456 };
      expect(yield* harness.call("link_pull_request", input)).toMatchObject({
        alreadyLinked: true,
      });
      expect(yield* Ref.get(harness.commands)).toEqual([]);
      expect(yield* harness.call("unlink_pull_request", input)).toMatchObject({
        host: "vcs.example.com",
        repository: "team/project",
        number: 123456,
        wasLinked: true,
      });
    }),
  );

  it.effect.each([
    { url: "https://vcs.example.com/review/123456", repository: "team/project" },
    { url: "https://vcs.example.com/review/123456", number: 123456 },
    { url: "file:///review/123456", repository: "team/project", number: 123456 },
    { url: "https://github.com/team/project/issues/5", repository: "team/project", number: 5 },
    {
      url: "https://gitlab.acme.com/team/project/-/issues/5",
      repository: "team/project",
      number: 5,
    },
  ])("rejects an invalid or incomplete URL target %j", (input) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* harness.call("link_pull_request", input).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "PullRequestUrlInvalidError" });
      expect(yield* Ref.get(harness.commands)).toEqual([]);
    }),
  );

  it.effect("rejects a non-PR URL on the project's own self-hosted forge", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        project: makeProject({
          canonicalKey: "code.acme.com/team/project",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "git@code.acme.com:team/project.git",
          },
          provider: SourceControlProviderKind.make("gitlab"),
          displayName: "team/project",
        }),
      });
      const error = yield* harness
        .call("link_pull_request", {
          url: "https://code.acme.com/team/project/-/issues/5",
          repository: "team/project",
          number: 5,
        })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "PullRequestUrlInvalidError" });
    }),
  );

  it.effect("builds the URL in the project host's own shape", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        project: makeProject({
          canonicalKey: "gitlab.com/group/sub/project",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "git@gitlab.com:group/sub/project.git",
          },
          provider: SourceControlProviderKind.make("gitlab"),
          displayName: "group/sub/project",
        }),
      });
      const result = yield* harness.call("link_pull_request", {
        repository: "group/sub/project",
        number: 42,
      });
      expect(result.url).toBe("https://gitlab.com/group/sub/project/-/merge_requests/42");
      expect(result.host).toBe("gitlab.com");
      const other = yield* harness.call("link_pull_request", {
        host: "gitlab.example.test",
        repository: "team/repo",
        number: 7,
      });
      expect(other.url).toBe("https://gitlab.example.test/team/repo/-/merge_requests/7");
      const onGitHub = yield* harness.call("link_pull_request", {
        host: "github.com",
        repository: "acme/web",
        number: 9,
      });
      expect(onGitHub.url).toBe("https://github.com/acme/web/pull/9");
    }),
  );

  it.effect("treats a duplicate link as alreadyLinked rather than an error", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: makeThread([makeLink(123)]),
        reject: (command) =>
          command.type === "thread.pull-request.link" ? "already linked" : null,
      });
      const result = yield* harness.call("link_pull_request", {
        url: "https://github.com/t3tools/t3code/pull/123",
      });
      expect(result.alreadyLinked).toBe(true);
    }),
  );

  it.effect("unlinks a linked pull request and reports a missing one as wasLinked=false", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: makeThread([makeLink(5)]),
        reject: (command) =>
          command.type === "thread.pull-request.unlink" && command.number !== 5
            ? "not linked"
            : null,
      });
      const linked = yield* harness.call("unlink_pull_request", {
        repository: "t3tools/t3code",
        number: 5,
      });
      expect(linked).toEqual({
        host: "github.com",
        repository: "t3tools/t3code",
        number: 5,
        wasLinked: true,
      });
      const missing = yield* harness.call("unlink_pull_request", {
        url: "https://github.com/t3tools/t3code/pull/9",
      });
      expect(missing.wasLinked).toBe(false);
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.unlink", number: 5 },
      ]);
    }),
  );

  it.effect("links several pull requests in one call", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: makeThread([makeLink(1), { ...makeLink(2), source: "stack-dismissed" }]),
      });
      const url = (number: number) => `https://github.com/t3tools/t3code/pull/${number}`;
      const result = yield* harness.call("link_pull_requests", {
        urls: [url(1), url(2), url(3), url(3), "https://example.com/not-a-pr"],
      });
      expect(result).toEqual({
        linked: [{ host: "github.com", repository: "t3tools/t3code", numbers: [2, 3] }],
        alreadyLinked: [{ host: "github.com", repository: "t3tools/t3code", numbers: [1] }],
        linkedCount: 3,
        invalidUrls: ["https://example.com/not-a-pr"],
      });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.link", number: 2, source: "agent" },
        { type: "thread.pull-request.link", number: 3, source: "agent" },
      ]);
    }),
  );

  it.effect("unlinks every visible pull request in the given states in one call", () =>
    Effect.gen(function* () {
      const withState = (number: number, state: "open" | "closed" | "merged") => {
        const link = makeLink(number, { headBranch: `branch-${number}` });
        return { ...link, snapshot: { ...link.snapshot!, state } };
      };
      const harness = yield* makeHarness({
        thread: makeThread([
          withState(1, "merged"),
          withState(2, "open"),
          withState(3, "closed"),
          makeLink(4),
          { ...withState(5, "merged"), source: "stack-dismissed" },
        ]),
      });
      const result = yield* harness.call("unlink_pull_requests", {
        states: ["closed", "merged"],
      });
      expect(result).toEqual({
        unlinked: [
          { host: "github.com", repository: "t3tools/t3code", state: "merged", numbers: [1] },
          { host: "github.com", repository: "t3tools/t3code", state: "closed", numbers: [3] },
        ],
        unlinkedCount: 2,
        remaining: 2,
      });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.unlink", number: 1 },
        { type: "thread.pull-request.unlink", number: 3 },
      ]);
    }),
  );

  it.effect("lists visible links with host state and derived chain order", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        thread: makeThread([
          makeLink(3, { headBranch: "feat-c", baseBranch: "feat-b", source: "agent" }),
          makeLink(1, { headBranch: "feat-a", baseBranch: "main", source: "created" }),
          makeLink(2, { headBranch: "feat-b", baseBranch: "feat-a", source: "agent" }),
          makeLink(9, { source: "stack-dismissed" }),
          makeLink(10),
        ]),
      });
      const result = yield* harness.call("list_thread_pull_requests", {});
      expect(result.pullRequests.map((entry) => entry.number)).toEqual([1, 2, 3, 10]);
      expect(result.pullRequests[2]).toEqual({
        host: "github.com",
        repository: "t3tools/t3code",
        number: 3,
        url: "https://github.com/t3tools/t3code/pull/3",
        source: "agent",
        watching: false,
        state: "open",
        title: "PR 3",
        headBranch: "feat-c",
        baseBranch: "feat-b",
        isDraft: false,
        stack: { kind: "derived", position: 3, size: 3 },
      });
      expect(result.pullRequests[3]).toMatchObject({
        number: 10,
        state: null,
        title: null,
        headBranch: null,
        stack: null,
      });
      expect(result.chains).toEqual([
        { kind: "derived", numbers: [1, 2, 3] },
        { kind: "derived", numbers: [10] },
      ]);
    }),
  );
});

describe("pull request guide tools", () => {
  it.effect(
    "writes guides through the project whose checkout is each pull request's repository",
    () =>
      Effect.gen(function* () {
        const other = {
          ...makeProject({
            canonicalKey: "github.com/acme/web",
            locator: {
              source: "git-remote",
              remoteName: "origin",
              remoteUrl: "git@github.com:acme/web.git",
            },
            provider: SourceControlProviderKind.make("github"),
            displayName: "acme/web",
            owner: "acme",
            name: "web",
          }),
          id: ProjectId.make("project-web"),
        };
        // A fork's canonical key follows its upstream; its own repository is `origin`.
        const fork = {
          ...makeProject({
            canonicalKey: "github.com/acme/web",
            locator: {
              source: "git-remote",
              remoteName: "upstream",
              remoteUrl: "https://github.com/acme/web.git",
            },
            origin: {
              canonicalKey: "github.com/someone/web",
              remoteUrl: "https://github.com/someone/web.git",
            },
            provider: SourceControlProviderKind.make("github"),
            displayName: "acme/web",
            owner: "acme",
            name: "web",
          }),
          id: ProjectId.make("project-fork"),
        };
        const harness = yield* makeHarness({ projects: [makeProject(), other, fork] });
        const result = yield* harness.call("write_pull_request_guides", {
          pullRequests: [
            { url: "https://github.com/acme/web/pull/7" },
            { repository: "t3tools/t3code", number: 12 },
            { url: "https://github.com/someone/else/pull/1" },
            { url: "https://github.com/someone/web/pull/3" },
          ],
        });
        expect(
          result.guides.map((guide) => [guide.repository, guide.number, guide.outcome]),
        ).toEqual([
          ["acme/web", 7, "started"],
          ["t3tools/t3code", 12, "started"],
          ["someone/else", 1, "failed"],
          ["someone/web", 3, "started"],
        ]);
        expect(result.guides[2]?.detail).toContain("No project in this environment");
        expect(
          (yield* Ref.get(harness.guideRequests)).map((ref) => [ref.projectId, ref.number]),
        ).toEqual([
          ["project-web", 7],
          [PROJECT_ID, 12],
          ["project-fork", 3],
        ]);
      }),
  );
});

describe("source control tools", () => {
  const branchThread = {
    ...makeThread([]),
    worktreePath: "/workspace/worktree",
    branchPullRequest: {
      projectId: PROJECT_ID,
      repository: "t3tools/t3code",
      number: 42,
      url: "https://github.com/t3tools/t3code/pull/42",
    },
  };
  const detail = {
    title: "Add tools",
    body: "Adds tools.",
    state: "open",
    isDraft: false,
    visibility: "private",
    author: null,
    headBranch: "tools",
    baseBranch: "main",
    headSha: "abc123",
    mergeability: "mergeable",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    labels: [],
    reviewers: [],
    checks: [
      { name: "CI", status: "success", description: null, url: null },
      { name: "Lint", status: "failure", description: null, url: null },
      { name: "E2E", status: "cancelled", description: null, url: null },
      { name: "Deploy", status: "pending", description: null, url: null },
      {
        name: "Approval",
        status: "action-required",
        description: null,
        url: null,
        placeholder: true,
      },
      { name: "Docs", status: "skipped", description: null, url: null },
    ],
  } as unknown as PullRequestDetail;
  const reviewThread = (id: string, isResolved: boolean) => ({
    id,
    path: "a.ts",
    line: 1,
    side: "right" as const,
    isResolved,
    isOutdated: false,
    comments: [],
  });
  const activity: PullRequestActivity = {
    comments: [],
    commentCount: 0,
    commentsTruncated: false,
    reviewThreads: [reviewThread("open-thread", false), reviewThread("done-thread", true)],
    commits: [],
  };

  it.effect("reads the thread's branch PR compactly, adding only the sections asked", () =>
    Effect.gen(function* () {
      const asked: Array<PullRequestRef> = [];
      let reviewThreadsTruncated = false;
      const harness = yield* makeHarness({
        thread: branchThread,
        pullRequests: {
          detail: (ref) => Effect.sync(() => asked.push(ref)).pipe(Effect.as(detail)),
          activity: () => Effect.sync(() => ({ ...activity, reviewThreadsTruncated })),
        },
      });
      const compact = yield* harness.call("pull_request_read", {});
      expect(compact).toMatchObject({
        visibility: "private",
        headSha: "abc123",
        checks: { passed: 2, pending: 1, failed: ["Lint", "E2E"], incomplete: true },
        unresolvedThreads: 1,
      });
      expect(compact.body).toBeUndefined();
      expect(compact.checkRuns).toBeUndefined();
      expect(compact.conversation).toBeUndefined();
      expect(compact.unresolvedThreadsTruncated).toBeUndefined();
      const result = yield* harness.call("pull_request_read", { include: ["body", "threads"] });
      expect(asked[1]).toEqual({
        projectId: PROJECT_ID,
        host: "github.com",
        repository: "t3tools/t3code",
        number: 42,
        allowStale: false,
      });
      expect(result.body).toBe("Adds tools.");
      expect(result.checkRuns).toBeUndefined();
      expect(result.conversation?.comments).toBeUndefined();
      expect(result.conversation?.reviewThreads?.map((thread) => thread.id)).toEqual([
        "open-thread",
      ]);
      // Unfetched threads may be unresolved, so the compact count says it is partial.
      reviewThreadsTruncated = true;
      expect(yield* harness.call("pull_request_read", {})).toMatchObject({
        unresolvedThreads: 1,
        unresolvedThreadsTruncated: true,
      });
      const commentsOnly = yield* harness.call("pull_request_read", { include: ["comments"] });
      expect(commentsOnly.conversation?.truncated).toBe(false);
      const threadsOnly = yield* harness.call("pull_request_read", { include: ["threads"] });
      expect(threadsOnly.conversation?.truncated).toBe(true);
    }),
  );

  it.effect("reads an Azure DevOps PR by number at its organization and project", () =>
    Effect.gen(function* () {
      const asked: Array<PullRequestRef> = [];
      const harness = yield* makeHarness({
        project: makeProject({
          canonicalKey: "dev.azure.com/contoso/project/_git/repo",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "https://contoso@dev.azure.com/contoso/project/_git/repo",
          },
          provider: SourceControlProviderKind.make("azure-devops"),
          displayName: "contoso/project/_git/repo",
          owner: "contoso",
          name: "repo",
        }),
        pullRequests: {
          detail: (ref) => Effect.sync(() => asked.push(ref)).pipe(Effect.as(detail)),
          activity: () => Effect.succeed(activity),
        },
      });
      const result = yield* harness.call("pull_request_read", { number: 123 });
      expect(result).toMatchObject({
        host: "dev.azure.com",
        repository: "contoso/project/_git/repo",
        number: 123,
        url: "https://dev.azure.com/contoso/project/_git/repo/pullrequest/123",
      });
      expect(asked).toMatchObject([
        { host: "dev.azure.com", repository: "contoso/project/_git/repo", number: 123 },
      ]);
    }),
  );

  it.effect("pages a long conversation and the PR list through the cursors they return", () =>
    Effect.gen(function* () {
      const comment = (body: string) =>
        ({ id: body.slice(0, 8), author: null, body, createdAt: "2026-11-01T00:00:00Z" }) as never;
      const long = (id: string) => ({
        ...reviewThread(id, false),
        comments: [comment("x".repeat(20_000))],
      });
      const listed: Array<PullRequestListInput> = [];
      let firstResolved = false;
      const harness = yield* makeHarness({
        thread: branchThread,
        pullRequests: {
          detail: () => Effect.succeed(detail),
          activity: () =>
            Effect.sync(() => ({
              ...activity,
              reviewThreads: [
                {
                  ...long("first"),
                  isResolved: firstResolved,
                  nextCommentsCursor: "later",
                },
                long("second"),
                reviewThread("done-thread", true),
              ],
            })),
          threadComments: (input) =>
            Effect.succeed(
              input.cursor === "later"
                ? { comments: [comment("reply")], nextCursor: null }
                : { comments: [], nextCursor: null },
            ),
          list: (input) =>
            Effect.sync(() => listed.push(input)).pipe(
              Effect.as({
                viewers: {},
                providers: [],
                entries: [],
                errors: [],
                truncated: input.cursors === undefined,
                nextCursors: input.cursors === undefined ? { "t3tools/t3code": "page-2" } : {},
              }),
            ),
        },
      });
      const first = yield* harness.call("pull_request_read", { include: ["threads"] });
      expect(first.conversation?.reviewThreads).toMatchObject([
        { id: "first", moreComments: false, comments: [{}, { body: "reply" }] },
      ]);
      const cursor = first.conversation?.nextCursor;
      expect(cursor).toEqual(expect.any(String));
      // The agent resolves what it read; the next page still starts at the next thread.
      firstResolved = true;
      const second = yield* harness.call("pull_request_read", { cursor: cursor! });
      expect(second.conversation?.comments).toBeUndefined();
      expect(second.conversation?.reviewThreads?.map((thread) => thread.id)).toEqual(["second"]);
      expect(second.conversation?.nextCursor).toBeNull();
      // A cursor past the current end finishes instead of repeating an empty page.
      const stale = Base64Url.encode(
        JSON.stringify({ threads: 99, comments: null, includeResolved: false }),
      );
      const past = yield* harness.call("pull_request_read", { cursor: stale });
      expect(past.conversation).toMatchObject({ reviewThreads: [], nextCursor: null });

      const page = yield* harness.call("pull_request_list", {});
      yield* harness.call("pull_request_list", { cursor: page.nextCursor! });
      expect(listed.map((input) => input.cursors)).toEqual([
        undefined,
        { "t3tools/t3code": "page-2" },
      ]);
      const invalid = yield* harness
        .call("pull_request_read", { cursor: "not-a-cursor" })
        .pipe(Effect.flip);
      expect(invalid._tag).toBe("PullRequestCursorInvalidError");
    }),
  );

  it.effect("reads the PR this thread opened before status sync reports it", () =>
    Effect.gen(function* () {
      const asked: Array<PullRequestRef> = [];
      const opened = (headBranch: string) =>
        makeHarness({
          thread: { ...makeThread([makeLink(43, { source: "created" })]), branch: "tools" },
          pullRequests: {
            summary: () => Effect.succeed({ state: "open", headBranch } as never),
            detail: (ref) => Effect.sync(() => asked.push(ref)).pipe(Effect.as(detail)),
            activity: () => Effect.succeed(activity),
          },
        });
      const harness = yield* opened("tools");
      yield* harness.call("pull_request_read", {});
      expect(asked).toMatchObject([{ number: 43 }]);

      // Before sync, the host says which branch it came from; another branch's is not this one.
      const moved = yield* opened("old");
      const unsynced = yield* moved.call("pull_request_read", {}).pipe(Effect.flip);
      expect(unsynced._tag).toBe("PullRequestBranchHasNoneError");

      // After a switch to another branch, the PR opened from the old one is not the branch's.
      const switched = yield* makeHarness({
        thread: {
          ...makeThread([makeLink(43, { source: "created", headBranch: "old" })]),
          branch: "new",
        },
      });
      const error = yield* switched
        .call("pull_request_update", { title: "New title" })
        .pipe(Effect.flip);
      expect(error._tag).toBe("PullRequestBranchHasNoneError");
    }),
  );

  it.effect("merges pinned to the head the agent checked", () =>
    Effect.gen(function* () {
      const actions: Array<PullRequestActionInput> = [];
      const harness = yield* makeHarness({
        thread: branchThread,
        pullRequests: {
          runAction: (input) => Effect.sync(() => void actions.push(input)),
          summary: () => Effect.succeed({ state: "open" } as never),
        },
      });
      const result = yield* harness.call("pull_request_merge", {
        expectedHeadSha: "abc123",
        method: "squash",
        auto: true,
      });
      expect(result).toMatchObject({ number: 42, state: "open" });
      expect(actions).toMatchObject([
        {
          number: 42,
          action: "enable-auto-merge",
          expectedHeadSha: "abc123",
          mergeMethod: "squash",
        },
      ]);
    }),
  );

  it.effect("a stack merge pins every open layer up to the PR", () =>
    Effect.gen(function* () {
      const actions: Array<PullRequestActionInput> = [];
      let lowerHead: string | undefined = "bbb";
      let targetHead = "stale";
      const layer = (number: number, state: "open" | "merged", headSha: string | undefined) => ({
        number,
        state,
        ...(headSha === undefined ? {} : { headSha }),
        headBranch: `layer-${number}`,
      });
      const harness = yield* makeHarness({
        thread: branchThread,
        pullRequests: {
          stack: (_input, options) =>
            options?.bypassCache !== true
              ? Effect.die("a merge must not pin heads from the cache")
              : Effect.succeed({
                  id: "stack-1",
                  number: 7,
                  url: "https://github.com/acme/app/stacks/7",
                  base: "main",
                  layers: [
                    layer(40, "merged", "aaa"),
                    layer(41, "open", lowerHead),
                    layer(42, "open", targetHead),
                    layer(43, "open", "ddd"),
                  ],
                }),
          runAction: (input) => Effect.sync(() => void actions.push(input)),
          summary: () => Effect.succeed({ state: "merged" } as never),
        },
      });
      yield* harness.call("pull_request_merge", { expectedHeadSha: "ccc", stack: true });
      expect(actions).toMatchObject([
        {
          number: 42,
          action: "merge",
          stackNumber: 7,
          expectedStackHeads: [
            { number: 41, headSha: "bbb" },
            { number: 42, headSha: "ccc" },
          ],
        },
      ]);
      const fullHead = "c0ffee1234567890abcdef1234567890abcdef12";
      targetHead = fullHead;
      yield* harness.call("pull_request_merge", { expectedHeadSha: "c0ffee1", stack: true });
      expect(actions[1]?.expectedStackHeads).toEqual([
        { number: 41, headSha: "bbb" },
        { number: 42, headSha: fullHead },
      ]);
      lowerHead = undefined;
      const unpinned = yield* harness
        .call("pull_request_merge", { expectedHeadSha: "ccc", stack: true })
        .pipe(Effect.flip);
      expect(unpinned._tag).toBe("PullRequestForgeError");
      expect(actions).toHaveLength(2);
    }),
  );

  it.effect("re-running checks reopens a watch that saw its checks finish", () =>
    Effect.gen(function* () {
      const watch = {
        startedAt: "2026-08-20T00:00:00.000Z",
        headSha: "abc123",
        failedChecks: ["test"],
        passed: false,
        passedChecks: [],
        remarksThrough: "2026-08-20T00:00:00.000Z",
        remarkIds: [],
        conflicting: false,
        wakes: 0,
      };
      const rerun = (checksPending: boolean | undefined, reran: boolean) =>
        Effect.gen(function* () {
          const harness = yield* makeHarness({
            thread: {
              ...branchThread,
              pullRequests: [
                makeLink(42, {
                  watch: checksPending === undefined ? watch : { ...watch, checksPending },
                }),
              ],
            },
            pullRequests: {
              rerunChecks: () => Effect.succeed([{ name: "test", rerun: reran, detail: null }]),
            },
          });
          yield* harness.call("ci_rerun", {});
          return yield* Ref.get(harness.commands);
        });
      expect(yield* rerun(false, true)).toMatchObject([
        { type: "thread.pull-request-watch.checks-reopen", threadId: THREAD_ID },
      ]);
      // Nothing re-ran, or the watch has no answer to clear.
      expect(yield* rerun(false, false)).toEqual([]);
      expect(yield* rerun(undefined, true)).toEqual([]);
    }),
  );

  it.effect("opens a PR from the thread's worktree and links it even if dismissed", () =>
    Effect.gen(function* () {
      const opened: Array<{
        readonly cwd: string;
        readonly draft: boolean | undefined;
        readonly private: boolean | undefined;
      }> = [];
      const harness = yield* makeHarness({
        thread: {
          ...makeThread([makeLink(43, { source: "stack-dismissed" })]),
          worktreePath: "/workspace/worktree",
        },
        git: {
          createPullRequest: (input) =>
            Effect.sync(() =>
              opened.push({ cwd: input.cwd, draft: input.draft, private: input.private }),
            ).pipe(
              Effect.as({
                status: "created" as const,
                url: "https://github.com/t3tools/t3code/pull/43",
                number: 43,
                baseBranch: "main",
                headBranch: "tools",
                title: input.title,
              }),
            ),
        },
      });
      const result = yield* harness.call("pull_request_create", {
        title: "Add tools",
        body: "Adds tools.",
        draft: true,
        private: true,
      });
      expect(result).toMatchObject({ number: 43, created: true });
      expect(opened).toEqual([{ cwd: "/workspace/worktree", draft: true, private: true }]);
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.pull-request.link", number: 43, source: "created" },
      ]);
    }),
  );

  it.effect("opens a PR from the one repository inside a project folder that is not one", () =>
    Effect.gen(function* () {
      const opened: Array<string> = [];
      const harness = yield* makeHarness({
        project: {
          ...makeProject(null),
          trackedFolders: [{ path: "/workspace/project/site", name: "site", discovered: true }],
        },
        git: {
          createPullRequest: (input) =>
            Effect.sync(() => opened.push(input.cwd)).pipe(
              Effect.as({
                status: "created" as const,
                url: "https://github.com/t3tools/t3code/pull/43",
                number: 43,
                baseBranch: "main",
                headBranch: "tools",
                title: input.title,
              }),
            ),
        },
      });
      yield* harness.call("pull_request_create", { title: "Add tools", body: "Adds tools." });
      expect(opened).toEqual(["/workspace/project/site"]);
    }),
  );

  it.effect("opens a PR from a project folder that is a repository without a remote", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-root-" });
      yield* fs.makeDirectory(`${root}/.git`);
      const opened: Array<string> = [];
      const harness = yield* makeHarness({
        project: {
          ...makeProject(null),
          workspaceRoot: root,
          trackedFolders: [{ path: `${root}/site`, name: "site", discovered: true }],
        },
        git: {
          createPullRequest: (input) =>
            Effect.sync(() => opened.push(input.cwd)).pipe(
              Effect.as({
                status: "created" as const,
                url: "https://github.com/t3tools/t3code/pull/43",
                number: 43,
                baseBranch: "main",
                headBranch: "tools",
                title: input.title,
              }),
            ),
        },
      });
      yield* harness.call("pull_request_create", { title: "Add tools", body: "Adds tools." });
      expect(opened).toEqual([root]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("names the repositories when a project folder that is not one holds several", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        project: {
          ...makeProject(null),
          trackedFolders: [
            { path: "/workspace/project/site", name: "site", discovered: true },
            { path: "/workspace/project/api", name: "api", discovered: true },
          ],
        },
        git: { createPullRequest: () => Effect.die("must not push") },
      });
      const error = yield* Effect.flip(
        harness.call("pull_request_create", { title: "Add tools", body: "Adds tools." }),
      );
      expect(error.message).toContain("(site, api)");
    }),
  );

  describe("a project folder holding several repositories, each a fork", () => {
    // As `git remote` reads a fork checkout: `upstream` takes the pull requests, `origin` is pushed.
    const forkCheckout = (name: string): OrchestrationProjectShell["repositoryIdentity"] => ({
      canonicalKey: `github.com/contractorcto/${name}`,
      locator: {
        source: "git-remote",
        remoteName: "upstream",
        remoteUrl: `https://github.com/ContractorCTO/${name}.git`,
      },
      provider: SourceControlProviderKind.make("github"),
      displayName: `ContractorCTO/${name}`,
      owner: "ContractorCTO",
      name,
      origin: {
        canonicalKey: `github.com/eriqueo/${name}`,
        remoteUrl: `https://github.com/eriqueo/${name}.git`,
      },
    });
    const several = (folders: ReadonlyArray<string>) => ({
      ...makeProject(null),
      trackedFolders: folders.map((name) => ({
        path: `/workspace/project/${name}`,
        name,
        discovered: true,
      })),
    });
    const checkouts = {
      "/workspace/project/datax": forkCheckout("datax"),
      "/workspace/project/dx-mcp": forkCheckout("dx-mcp"),
    };

    it.effect("opens a fork-to-upstream PR from the repository named", () =>
      Effect.gen(function* () {
        const opened: Array<Parameters<GitManager.GitManager["Service"]["createPullRequest"]>[0]> =
          [];
        const harness = yield* makeHarness({
          project: several(["datax", "dx-mcp", "local"]),
          checkouts,
          localOnlyCheckouts: ["/workspace/project/local"],
          git: {
            createPullRequest: (input) =>
              Effect.sync(() => opened.push(input)).pipe(
                Effect.as({
                  status: "created" as const,
                  url: "https://github.com/ContractorCTO/datax/pull/7",
                  number: 7,
                  baseBranch: "main",
                  headBranch: "fix",
                  title: input.title,
                }),
              ),
          },
        });
        const result = yield* harness.call("pull_request_create", {
          repository: "ContractorCTO/DataX",
          head: "fix",
          title: "Fix",
          body: "Fixes.",
        });
        expect(result).toMatchObject({ repository: "contractorcto/datax", number: 7 });
        expect(opened).toMatchObject([
          {
            cwd: "/workspace/project/datax",
            headBranch: "fix",
            repository: { host: "github.com", repository: "contractorcto/datax" },
          },
        ]);
        expect(yield* Ref.get(harness.commands)).toMatchObject([
          { type: "thread.pull-request.link", repository: "contractorcto/datax", number: 7 },
        ]);
      }),
    );

    it.effect.each([
      { case: "no checkout", repository: "ContractorCTO/other", folders: ["datax", "dx-mcp"] },
      // The PR would open upstream, not in the fork named.
      { case: "only a fork", repository: "eriqueo/datax", folders: ["datax", "dx-mcp"] },
      { case: "two checkouts", repository: "ContractorCTO/datax", folders: ["datax", "copy"] },
      {
        case: "an unidentified checkout",
        repository: "ContractorCTO/datax",
        folders: ["datax", "missing"],
      },
    ])("writes nothing when the repository named has $case", ({ repository, folders }) =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          project: several(folders),
          checkouts: { ...checkouts, "/workspace/project/copy": forkCheckout("datax") },
          git: { createPullRequest: () => Effect.die("must not push") },
        });
        const error = yield* harness
          .call("pull_request_create", { repository, title: "Fix", body: "Fixes." })
          .pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "PullRequestForgeError" });
        expect(error.message).toContain(
          folders.includes("missing") ? "/workspace/project/missing" : repository,
        );
        expect(yield* Ref.get(harness.commands)).toEqual([]);
      }),
    );

    it.effect.each([
      {
        input: { repository: "ContractorCTO/other", number: 7 },
        message: "No checkout of ContractorCTO/other",
      },
      { input: { number: 7 }, message: "Pass repository and number" },
    ])(
      "gives usable arguments when a read cannot identify a checkout ($message)",
      ({ input, message }) =>
        Effect.gen(function* () {
          const harness = yield* makeHarness({ project: several(["datax", "dx-mcp"]), checkouts });
          const error = yield* harness.call("pull_request_read", input).pipe(Effect.flip);
          expect(error.message).toContain(message);
        }),
    );

    it.effect("edits the PR named by repository and number, then reads it back", () =>
      Effect.gen(function* () {
        const updates: Array<
          Parameters<PullRequestService.PullRequestService["Service"]["update"]>[0]
        > = [];
        const harness = yield* makeHarness({
          project: several(["datax", "dx-mcp"]),
          checkouts,
          pullRequests: {
            update: (input) => Effect.sync(() => void updates.push(input)),
            activity: () => Effect.succeed(activity),
          },
          git: {
            pullRequestDetail: () =>
              Effect.sync(() => ({ ...detail, body: updates.at(-1)?.body ?? detail.body })),
          },
        });
        const target = { repository: "ContractorCTO/DataX", number: 7 };
        expect(
          yield* harness.call("pull_request_update", { ...target, body: "Edited." }),
        ).toMatchObject({
          host: "github.com",
          repository: "contractorcto/datax",
          number: 7,
          url: "https://github.com/contractorcto/datax/pull/7",
        });
        expect(updates).toEqual([
          {
            projectId: PROJECT_ID,
            host: "github.com",
            repository: "contractorcto/datax",
            number: 7,
            body: "Edited.",
          },
        ]);
        expect(
          yield* harness.call("pull_request_read", { ...target, include: ["body"] }),
        ).toMatchObject({ body: "Edited." });
      }),
    );

    it.effect("writes the PR named by repository and number, each once", () =>
      Effect.gen(function* () {
        const forge = recordingForge();
        const harness = yield* makeHarness({
          project: several(["datax", "dx-mcp"]),
          checkouts,
          pullRequests: forge.pullRequests,
        });
        for (const { call } of WRITES) {
          yield* call(harness, { repository: "ContractorCTO/DataX", number: 7 });
        }
        expect(forge.writes).toEqual(writtenTo("github.com", "contractorcto/datax", 7));
      }),
    );

    it.effect.each([
      { state: "its checkout present", folders: ["datax", "dx-mcp"] },
      { state: "its checkout gone", folders: ["dx-mcp"] },
    ])("writes the recorded branch PR with $state", ({ folders }) =>
      Effect.gen(function* () {
        const forge = recordingForge();
        const harness = yield* makeHarness({
          project: several(folders),
          checkouts,
          thread: {
            ...makeThread([]),
            branch: "topic",
            branchPullRequest: {
              ...makeLink(3, { repository: "contractorcto/datax" }),
              projectId: PROJECT_ID,
              url: "https://github.com/ContractorCTO/datax/pull/3",
            },
          },
          pullRequests: forge.pullRequests,
        });
        for (const { call } of WRITES) yield* call(harness, {});
        expect(forge.writes).toEqual(writtenTo("github.com", "contractorcto/datax", 3));
      }),
    );

    it.effect.each([
      { case: "no checkout", input: { repository: "ContractorCTO/other", number: 7 } },
      { case: "only a repository", input: { repository: "ContractorCTO/datax" } },
      { case: "only a number", input: { number: 7 } },
      {
        case: "two hosts",
        input: { repository: "ContractorCTO/datax", number: 7 },
        folders: ["datax", "mirror"],
      },
      {
        case: "an unidentified checkout",
        input: { repository: "ContractorCTO/datax", number: 7 },
        folders: ["datax", "missing"],
      },
    ])("writes nothing when the call has $case", ({ input, folders }) =>
      Effect.gen(function* () {
        const forge = recordingForge();
        const harness = yield* makeHarness({
          project: several(folders ?? ["datax", "dx-mcp"]),
          thread: {
            ...makeThread([]),
            branch: "topic",
            branchPullRequest: {
              ...makeLink(3, { repository: "contractorcto/datax" }),
              projectId: PROJECT_ID,
            },
          },
          checkouts: {
            ...checkouts,
            "/workspace/project/mirror": {
              canonicalKey: "gitlab.com/contractorcto/datax",
              displayName: "ContractorCTO/datax",
              locator: {
                source: "git-remote",
                remoteName: "origin",
                remoteUrl: "git@gitlab.com:ContractorCTO/datax.git",
              },
              provider: SourceControlProviderKind.make("gitlab"),
            },
          },
          pullRequests: forge.pullRequests,
        });
        for (const { call } of WRITES) {
          const error = yield* call(harness, input).pipe(Effect.flip);
          expect(error).toMatchObject({ _tag: "PullRequestForgeError" });
        }
        expect(forge.writes).toEqual([]);
      }),
    );

    it.effect.each([{ repository: "ContractorCTO/datax" }, { repository: "eriqueo/datax" }])(
      "reads a PR in $repository by number from that checkout",
      ({ repository }) =>
        Effect.gen(function* () {
          const asked: Array<{ readonly cwd: string; readonly reference: PullRequestRef }> = [];
          const harness = yield* makeHarness({
            project: several(["datax", "dx-mcp"]),
            checkouts,
            pullRequests: { activity: () => Effect.succeed(activity) },
            git: {
              pullRequestDetail: (input) =>
                Effect.sync(() => asked.push(input)).pipe(Effect.as(detail)),
            },
          });
          const result = yield* harness.call("pull_request_read", { repository, number: 7 });
          expect(result).toMatchObject({
            host: "github.com",
            repository: repository.toLowerCase(),
            url: `https://github.com/${repository.toLowerCase()}/pull/7`,
          });
          expect(asked).toMatchObject([
            {
              cwd: "/workspace/project/datax",
              reference: { projectId: PROJECT_ID, host: "github.com", number: 7 },
            },
          ]);
        }),
    );
  });

  it.effect(
    "routes an explicit read to the nested forge and keeps the default branch read at the root",
    () =>
      Effect.gen(function* () {
        const root = makeProject();
        const path = `${root.workspaceRoot}/api`;
        const asked: Array<{ readonly cwd: string; readonly reference: PullRequestRef }> = [];
        const harness = yield* makeHarness({
          project: { ...root, trackedFolders: [{ name: "api", path, discovered: true }] },
          thread: {
            ...makeThread([]),
            branch: "topic",
            branchPullRequest: { ...makeLink(3), projectId: PROJECT_ID },
          },
          checkouts: {
            [root.workspaceRoot]: root.repositoryIdentity,
            [path]: {
              canonicalKey: "gitlab.com/group/api",
              displayName: "group/api",
              locator: {
                source: "git-remote",
                remoteName: "origin",
                remoteUrl: "git@gitlab.com:group/api.git",
              },
              provider: SourceControlProviderKind.make("gitlab"),
            },
          },
          pullRequests: { activity: () => Effect.succeed(activity) },
          git: {
            pullRequestDetail: (input) =>
              Effect.sync(() => asked.push(input)).pipe(Effect.as(detail)),
          },
        });
        expect(
          yield* harness.call("pull_request_read", { repository: "group/api", number: 7 }),
        ).toMatchObject({
          host: "gitlab.com",
          url: "https://gitlab.com/group/api/-/merge_requests/7",
        });
        expect(yield* harness.call("pull_request_read", {})).toMatchObject({
          host: "github.com",
          number: 3,
        });
        expect(asked).toMatchObject([
          { cwd: path, reference: { host: "gitlab.com", repository: "group/api", number: 7 } },
          {
            cwd: root.workspaceRoot,
            reference: { host: "github.com", repository: "t3tools/t3code", number: 3 },
          },
        ]);
      }),
  );

  describe("a project with its own remote and a nested repository on another forge", () => {
    const root = makeProject();
    const checkout = (
      host: string,
      repository: string,
      provider: string,
    ): OrchestrationProjectShell["repositoryIdentity"] => ({
      canonicalKey: `${host}/${repository}`,
      displayName: repository,
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: `git@${host}:${repository}.git`,
      },
      provider: SourceControlProviderKind.make(provider),
    });
    const branchThread = {
      ...makeThread([]),
      branch: "topic",
      branchPullRequest: { ...makeLink(3), projectId: PROJECT_ID },
    };
    const nested = (folders: ReadonlyArray<string>) => ({
      project: {
        ...root,
        trackedFolders: folders.map((name) => ({
          name,
          path: `${root.workspaceRoot}/${name}`,
          discovered: true,
        })),
      },
      thread: branchThread,
      checkouts: {
        [root.workspaceRoot]: root.repositoryIdentity,
        [`${root.workspaceRoot}/api`]: checkout("gitlab.com", "group/api", "gitlab"),
        [`${root.workspaceRoot}/copy`]: checkout("github.com", "group/api", "github"),
        [`${root.workspaceRoot}/mirror`]: checkout("gitlab.com", "t3tools/t3code", "gitlab"),
        [`${root.workspaceRoot}/internal`]: checkout("code.acme.com", "group/internal", "unknown"),
      },
    });

    it.effect("writes to the forge pull_request_read shows", () =>
      Effect.gen(function* () {
        const forge = recordingForge();
        const harness = yield* makeHarness({
          ...nested(["api"]),
          pullRequests: { ...forge.pullRequests, activity: () => Effect.succeed(activity) },
          git: { pullRequestDetail: () => Effect.succeed(detail) },
        });
        const target = { repository: "group/api", number: 7 };
        expect(yield* harness.call("pull_request_read", target)).toMatchObject({
          host: "gitlab.com",
        });
        for (const { call } of WRITES) {
          expect(yield* call(harness, target)).toMatchObject({
            url: "https://gitlab.com/group/api/-/merge_requests/7",
          });
        }
        expect(forge.writes).toEqual(writtenTo("gitlab.com", "group/api", 7));
      }),
    );

    it.effect.each([
      { case: "the project's repository by name", target: { repository: "T3Tools/T3Code" } },
      { case: "a number alone", target: {} },
      // As pull_request_read shows it: no checkout says otherwise.
      { case: "a repository no checkout holds", target: { repository: "other/repo" } },
    ])("still writes $case on the project's own forge", ({ target }) =>
      Effect.gen(function* () {
        const forge = recordingForge();
        const harness = yield* makeHarness({
          ...nested(["api", "mirror"]),
          pullRequests: forge.pullRequests,
        });
        for (const { call } of WRITES) yield* call(harness, { ...target, number: 7 });
        const repository = target.repository === "other/repo" ? "other/repo" : "t3tools/t3code";
        expect(forge.writes).toEqual(writtenTo("github.com", repository, 7));
      }),
    );

    it.effect("still writes the branch's PR, and its own repository past an unread folder", () =>
      Effect.gen(function* () {
        const forge = recordingForge();
        const harness = yield* makeHarness({
          ...nested(["api", "missing"]),
          pullRequests: forge.pullRequests,
        });
        for (const { call } of WRITES) yield* call(harness, {});
        for (const { call } of WRITES) {
          yield* call(harness, { repository: "t3tools/t3code", number: 7 });
        }
        expect(forge.writes).toEqual([
          ...writtenTo("github.com", "t3tools/t3code", 3),
          ...writtenTo("github.com", "t3tools/t3code", 7),
        ]);
      }),
    );

    // A custom domain names no forge in a remote; the project's own has been identified.
    it.effect("writes a nested repository on the project's own self-hosted forge", () =>
      Effect.gen(function* () {
        const forge = recordingForge();
        const own = checkout("code.acme.com", "group/app", "gitlab");
        const options = nested(["internal"]);
        const harness = yield* makeHarness({
          ...options,
          project: { ...options.project, repositoryIdentity: own },
          checkouts: { ...options.checkouts, [root.workspaceRoot]: own },
          pullRequests: { ...forge.pullRequests, activity: () => Effect.succeed(activity) },
          git: { pullRequestDetail: () => Effect.succeed(detail) },
        });
        const target = { repository: "group/internal", number: 7 };
        const url = "https://code.acme.com/group/internal/-/merge_requests/7";
        expect(yield* harness.call("pull_request_read", target)).toMatchObject({ url });
        for (const { call } of WRITES) {
          expect(yield* call(harness, target)).toMatchObject({ url });
        }
        expect(forge.writes).toEqual(writtenTo("code.acme.com", "group/internal", 7));
      }),
    );

    // The project's repository, as the thread's own folder or worktree has it.
    const worktree = "/workspace/worktree";
    const inWorktree = { ...makeThread([]), worktreePath: worktree };
    const own = (host: string, provider: string) => checkout(host, "t3tools/t3code", provider);
    // Azure DevOps names a repository by its bare name, and its old host spells the key otherwise.
    const legacyAzure: OrchestrationProjectShell["repositoryIdentity"] = {
      canonicalKey: "contoso.visualstudio.com/project/_git/repo",
      displayName: "project/_git/repo",
      name: "repo",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://contoso.visualstudio.com/project/_git/repo",
      },
      provider: SourceControlProviderKind.make("azure-devops"),
    };

    it.effect.each([
      {
        folder: "its worktree on the project's forge",
        thread: inWorktree,
        cwd: worktree,
        identity: root.repositoryIdentity,
        url: "https://github.com/t3tools/t3code/pull/7",
      },
      {
        folder: "its worktree on another forge",
        thread: inWorktree,
        cwd: worktree,
        identity: own("gitlab.com", "gitlab"),
        url: "https://gitlab.com/t3tools/t3code/-/merge_requests/7",
      },
      {
        folder: "the project folder moved to another forge",
        thread: makeThread([]),
        cwd: root.workspaceRoot,
        identity: own("gitlab.com", "gitlab"),
        url: "https://gitlab.com/t3tools/t3code/-/merge_requests/7",
      },
      {
        folder: "a legacy Azure DevOps project folder",
        thread: makeThread([]),
        cwd: root.workspaceRoot,
        identity: legacyAzure,
        project: makeProject(legacyAzure),
        repository: "repo",
        written: "contoso/project/_git/repo",
        url: "https://dev.azure.com/contoso/project/_git/repo/pullrequest/7",
      },
    ])(
      "writes the project's repository where $folder reads it",
      ({ thread, cwd, identity, project, repository, written, url }) =>
        Effect.gen(function* () {
          const { harness, writes } = yield* readsAndWrites({
            thread,
            checkouts: { [cwd]: identity },
            ...(project === undefined ? {} : { project }),
          });
          const target = { repository: repository ?? "T3Tools/T3Code", number: 7 };
          expect(yield* harness.call("pull_request_read", target)).toMatchObject({ url });
          for (const { call } of WRITES) {
            expect(yield* call(harness, target)).toMatchObject({ url });
          }
          expect(writes).toEqual(writtenTo(new URL(url).host, written ?? "t3tools/t3code", 7));
        }),
    );

    it.effect.each([
      {
        case: "its worktree cannot be identified",
        thread: inWorktree,
        checkouts: {},
        local: "project-unreadable",
      },
      {
        case: "the PR it linked is on another forge than its worktree",
        thread: { ...makeThread([makeLink(7)]), worktreePath: worktree },
        checkouts: { [worktree]: own("gitlab.com", "gitlab") },
        local: "several-repositories",
      },
      {
        case: "its branch PR is on another forge than its worktree",
        thread: { ...branchThread, worktreePath: worktree },
        checkouts: { [worktree]: own("gitlab.com", "gitlab") },
        number: 3,
        local: "several-repositories",
      },
    ])("writes nothing when $case", ({ thread, checkouts, number, local }) =>
      Effect.gen(function* () {
        const forge = recordingForge();
        const harness = yield* makeHarness({ thread, checkouts, pullRequests: forge.pullRequests });
        const target = { repository: "t3tools/t3code", number: number ?? 7 };
        for (const { call } of [
          ...WRITES,
          { call: (on: Harness, at: WriteTarget) => on.call("ci_rerun", at) },
        ]) {
          const error = yield* call(harness, target).pipe(Effect.flip);
          expect(error).toMatchObject({ local });
        }
        expect(forge.writes).toEqual([]);
      }),
    );

    // The branch's PR as the thread recorded it: by status sync, or when the thread opened it.
    const recorded = {
      ...branchThread,
      branchPullRequest: {
        ...makeLink(9, {
          host: "gitlab.com",
          repository: "group/api",
          url: "https://gitlab.com/group/api/-/merge_requests/9",
        }),
        projectId: PROJECT_ID,
      },
    };
    const opened = {
      ...makeThread([
        makeLink(9, {
          host: "gitlab.com",
          repository: "group/api",
          url: "https://gitlab.com/group/api/-/merge_requests/9",
          source: "created",
          headBranch: "topic",
        }),
      ]),
      branch: "topic",
    };
    const readsAndWrites = (options: HarnessOptions) => {
      const forge = recordingForge();
      return makeHarness({
        ...options,
        pullRequests: { ...forge.pullRequests, activity: () => Effect.succeed(activity) },
        git: { pullRequestDetail: () => Effect.succeed(detail) },
      }).pipe(Effect.map((harness) => ({ harness, writes: forge.writes })));
    };

    it.effect.each([
      { state: "a recorded PR and its nested checkout", thread: recorded, folders: ["api"] },
      { state: "a recorded PR whose checkout is gone", thread: recorded, folders: [] },
      { state: "a PR the thread opened", thread: opened, folders: ["api"] },
    ])("reads and writes $state on the PR's own forge", ({ thread, folders }) =>
      Effect.gen(function* () {
        const { harness, writes } = yield* readsAndWrites({ ...nested(folders), thread });
        const url = "https://gitlab.com/group/api/-/merge_requests/9";
        expect(yield* harness.call("pull_request_read", {})).toMatchObject({ url });
        for (const { call } of WRITES) expect(yield* call(harness, {})).toMatchObject({ url });
        expect(writes).toEqual(writtenTo("gitlab.com", "group/api", 9));
      }),
    );

    it.effect("knows the recorded PR by name once its checkout is gone", () =>
      Effect.gen(function* () {
        const { harness, writes } = yield* readsAndWrites({ ...nested([]), thread: recorded });
        const target = { repository: "Group/API", number: 9 };
        expect(yield* harness.call("pull_request_read", target)).toMatchObject({
          host: "gitlab.com",
        });
        for (const { call } of WRITES) yield* call(harness, target);
        expect(writes).toEqual(writtenTo("gitlab.com", "group/api", 9));
        // Nothing says where another PR of that repository lives; the project's forge is a guess.
        for (const { call } of WRITES) {
          const error = yield* call(harness, { ...target, number: 7 }).pipe(Effect.flip);
          expect(error).toMatchObject({ local: "repository-unmatched" });
        }
        expect(writes).toHaveLength(WRITES.length);
      }),
    );

    it.effect("writes nothing when the recorded PR's address cannot be read", () =>
      Effect.gen(function* () {
        const { harness, writes } = yield* readsAndWrites({
          ...nested(["api"]),
          thread: {
            ...recorded,
            branchPullRequest: { ...recorded.branchPullRequest, url: "group/api!9" },
          },
        });
        for (const { call } of WRITES) {
          const error = yield* call(harness, {}).pipe(Effect.flip);
          expect(error).toMatchObject({ local: "repository-unmatched" });
        }
        expect(writes).toEqual([]);
      }),
    );

    // A remote can spell the web host another way, by SSH alias or port, on the same forge. The
    // server an SSH alias names confirms it by the address it gives the PR.
    it.effect.each([
      {
        host: "ssh.acme.com",
        kind: "github",
        remoteUrl: "git@ssh.acme.com:t3tools/t3code.git",
        url: "https://github.com/t3tools/t3code/pull/3",
      },
      {
        host: "code.acme.com:8443",
        kind: "gitlab",
        remoteUrl: "https://code.acme.com:8443/t3tools/t3code.git",
        url: "https://code.acme.com:8443/t3tools/t3code/-/merge_requests/3",
      },
    ])("keeps the branch's PR on the remote's $host", ({ host, kind, remoteUrl, url }) =>
      Effect.gen(function* () {
        const forge = recordingForge();
        const own = {
          ...checkout(host, "t3tools/t3code", kind)!,
          locator: { source: "git-remote" as const, remoteName: "origin", remoteUrl },
        };
        const options = nested([]);
        const harness = yield* makeHarness({
          ...options,
          project: { ...options.project, repositoryIdentity: own },
          checkouts: { [root.workspaceRoot]: own },
          thread: {
            ...branchThread,
            branchPullRequest: {
              ...makeLink(3, { url }),
              projectId: PROJECT_ID,
            },
          },
          pullRequests: {
            ...forge.pullRequests,
            summary: () => Effect.succeed({ state: "merged", url } as never),
          },
        });
        for (const { call } of WRITES) yield* call(harness, {});
        expect(forge.writes).toEqual(writtenTo(host, "t3tools/t3code", 3));
      }),
    );

    it.effect.each([
      { case: "a repository without a number", target: { repository: "group/api" } },
      {
        case: "a repository on two hosts",
        target: { repository: "group/api", number: 7 },
        folders: ["api", "copy"],
      },
      {
        case: "an unread folder that may hold it",
        target: { repository: "group/api", number: 7 },
        folders: ["api", "missing"],
      },
      {
        case: "a nested forge with no known PR address",
        target: { repository: "group/internal", number: 7 },
        folders: ["internal"],
      },
    ])("writes nothing for $case", ({ target, folders }) =>
      Effect.gen(function* () {
        const forge = recordingForge();
        const harness = yield* makeHarness({
          ...nested(folders ?? ["api"]),
          pullRequests: forge.pullRequests,
        });
        for (const { call } of WRITES) {
          const error = yield* call(harness, target).pipe(Effect.flip);
          expect(error).toMatchObject({ _tag: "PullRequestForgeError" });
        }
        expect(forge.writes).toEqual([]);
      }),
    );

    const EVERY_WRITE = [
      ...WRITES,
      { write: "rerun", call: (on: Harness, at: WriteTarget) => on.call("ci_rerun", at) },
    ];
    const azure = (key: string): NonNullable<OrchestrationProjectShell["repositoryIdentity"]> => {
      const path = key.slice(key.indexOf("/") + 1);
      return {
        canonicalKey: key,
        displayName: path,
        name: path.split("/").at(-1)!,
        locator: { source: "git-remote", remoteName: "origin", remoteUrl: `https://${key}` },
        provider: SourceControlProviderKind.make("azure-devops"),
      };
    };
    const services = azure("dev.azure.com/contoso/project/_git/repo");
    const azureLink = (repository: string) =>
      makeLink(7, {
        host: "dev.azure.com",
        repository,
        url: `https://dev.azure.com/${repository}/pullrequest/7`,
      });

    it.effect.each([
      {
        case: "its worktree is on an Azure DevOps Server",
        identity: azure("tfs.acme.com/collection/project/_git/repo"),
      },
      {
        case: "its worktree is in another Azure project",
        identity: azure("dev.azure.com/contoso/other/_git/repo"),
      },
    ])("writes nothing by a bare name recorded at its full path when $case", ({ identity }) =>
      Effect.gen(function* () {
        const { harness, writes } = yield* readsAndWrites({
          project: makeProject(services),
          thread: {
            ...makeThread([azureLink("contoso/project/_git/repo")]),
            worktreePath: worktree,
          },
          checkouts: { [root.workspaceRoot]: services, [worktree]: identity },
        });
        for (const { call } of EVERY_WRITE) {
          const error = yield* call(harness, { repository: "repo", number: 7 }).pipe(Effect.flip);
          expect(error).toMatchObject({ local: "several-repositories" });
        }
        expect(writes).toEqual([]);
      }),
    );

    it.effect.each([
      { records: "another Azure project's", links: ["contoso/other/_git/repo"] },
      {
        records: "two Azure projects'",
        links: ["contoso/project/_git/repo", "contoso/other/_git/repo"],
      },
    ])(
      "needs the full path once the thread recorded $records repository of that name",
      ({ links }) =>
        Effect.gen(function* () {
          const { harness, writes } = yield* readsAndWrites({
            project: makeProject(services),
            thread: makeThread(links.map(azureLink)),
            checkouts: { [root.workspaceRoot]: services },
          });
          for (const { call } of EVERY_WRITE) {
            const error = yield* call(harness, { repository: "repo", number: 7 }).pipe(Effect.flip);
            expect(error).toMatchObject({ local: "several-repositories" });
          }
          expect(writes).toEqual([]);
          const full = { repository: "contoso/other/_git/repo", number: 7 };
          const url = "https://dev.azure.com/contoso/other/_git/repo/pullrequest/7";
          expect(yield* harness.call("pull_request_read", full)).toMatchObject({ url });
          for (const { call } of WRITES) expect(yield* call(harness, full)).toMatchObject({ url });
          expect(writes).toEqual(writtenTo("dev.azure.com", "contoso/other/_git/repo", 7));
        }),
    );

    it.effect("writes a bare name only a recorded PR knows at that PR's address", () =>
      Effect.gen(function* () {
        const web = azure("dev.azure.com/contoso/project/_git/web");
        const { harness, writes } = yield* readsAndWrites({
          project: makeProject(web),
          thread: makeThread([azureLink("contoso/other/_git/repo")]),
          checkouts: { [root.workspaceRoot]: web },
        });
        const target = { repository: "repo", number: 7 };
        const url = "https://dev.azure.com/contoso/other/_git/repo/pullrequest/7";
        expect(yield* harness.call("pull_request_read", target)).toMatchObject({ url });
        for (const { call } of WRITES) expect(yield* call(harness, target)).toMatchObject({ url });
        expect(writes).toEqual(writtenTo("dev.azure.com", "contoso/other/_git/repo", 7));
      }),
    );

    it.effect("writes nothing for a bare name two nested Azure repositories share", () =>
      Effect.gen(function* () {
        const options = nested(["one", "two"]);
        const { harness, writes } = yield* readsAndWrites({
          project: options.project,
          checkouts: {
            [root.workspaceRoot]: root.repositoryIdentity,
            [`${root.workspaceRoot}/one`]: services,
            [`${root.workspaceRoot}/two`]: azure("dev.azure.com/contoso/other/_git/repo"),
          },
        });
        const target = { repository: "repo", number: 7 };
        for (const { call } of EVERY_WRITE) {
          const error = yield* call(harness, target).pipe(Effect.flip);
          expect(error).toMatchObject({ local: "several-repositories" });
        }
        const read = yield* harness.call("pull_request_read", target).pipe(Effect.flip);
        expect(read).toMatchObject({ local: "several-repositories" });
        expect(writes).toEqual([]);
      }),
    );

    it.effect.each([
      { name: "its bare name", target: { repository: "repo", number: 7 } },
      {
        name: "the path reads report",
        target: { repository: "contoso/project/_git/repo", number: 7 },
      },
      {
        name: "that path in other case",
        target: { repository: "Contoso/Project/_git/Repo", number: 7 },
      },
      { name: "its legacy path", target: { repository: "project/_git/repo", number: 7 } },
      { name: "a number alone", target: { number: 7 } },
      { name: "the branch's recorded PR", target: {} },
    ])("reads and writes a legacy Azure repository named by $name", ({ target }) =>
      Effect.gen(function* () {
        const url = "https://dev.azure.com/contoso/project/_git/repo/pullrequest/7";
        const { harness, writes } = yield* readsAndWrites({
          project: makeProject(legacyAzure),
          thread: {
            ...branchThread,
            branchPullRequest: {
              ...azureLink("contoso/project/_git/repo"),
              projectId: PROJECT_ID,
            },
          },
          checkouts: { [root.workspaceRoot]: legacyAzure },
        });
        expect(yield* harness.call("pull_request_read", target)).toMatchObject({ url });
        for (const { call } of WRITES) expect(yield* call(harness, target)).toMatchObject({ url });
        expect(writes).toEqual(writtenTo("dev.azure.com", "contoso/project/_git/repo", 7));
      }),
    );

    const moved = own("gitlab.com", "gitlab");
    const movedUrl = "https://gitlab.com/t3tools/t3code/-/merge_requests/7";
    const byNameAndNumber = [
      { by: "name and number", target: { repository: "t3tools/t3code", number: 7 } },
      { by: "number alone", target: { number: 7 } },
    ];

    it.effect.each(byNameAndNumber)(
      "reads and writes by $by where the remote points now, not where it was cached",
      ({ target }) =>
        Effect.gen(function* () {
          const { harness, writes } = yield* readsAndWrites({
            checkouts: { [root.workspaceRoot]: moved },
            cachedCheckouts: { [root.workspaceRoot]: root.repositoryIdentity },
          });
          expect(yield* harness.call("pull_request_read", target)).toMatchObject({ url: movedUrl });
          for (const { call } of WRITES) {
            expect(yield* call(harness, target)).toMatchObject({ url: movedUrl });
          }
          expect(writes).toEqual(writtenTo("gitlab.com", "t3tools/t3code", 7));
        }),
    );

    it.effect.each(byNameAndNumber)(
      "writes nothing by $by once the remote changed after the read, until it is read again",
      ({ target }) =>
        Effect.gen(function* () {
          const checkouts = { [root.workspaceRoot]: root.repositoryIdentity };
          const { harness, writes } = yield* readsAndWrites({ checkouts });
          expect(yield* harness.call("pull_request_read", target)).toMatchObject({
            host: "github.com",
          });
          checkouts[root.workspaceRoot] = moved;
          // Retrying does not get through: only a read shows the agent the new target.
          for (const { call } of [...EVERY_WRITE, ...EVERY_WRITE]) {
            const error = yield* call(harness, target).pipe(Effect.flip);
            expect(error).toMatchObject({ local: "repository-unmatched" });
          }
          expect(writes).toEqual([]);
          expect(yield* harness.call("pull_request_read", target)).toMatchObject({ url: movedUrl });
          for (const { call } of WRITES) yield* call(harness, target);
          expect(writes).toEqual(writtenTo("gitlab.com", "t3tools/t3code", 7));
        }),
    );

    it.effect.each([
      {
        read: "fails for the same PR",
        attempted: { repository: "t3tools/t3code", number: 7 },
        fails: true,
      },
      {
        read: "shows a different PR number",
        attempted: { repository: "t3tools/t3code", number: 8 },
        fails: false,
      },
      {
        read: "shows a different repository",
        attempted: { repository: "other/repo", number: 7 },
        fails: false,
      },
    ])(
      "keeps the original PR binding when a read after a remote change $read",
      ({ attempted, fails }) =>
        Effect.gen(function* () {
          const target = { repository: "t3tools/t3code", number: 7 };
          const checkouts = { [root.workspaceRoot]: root.repositoryIdentity };
          const forge = recordingForge();
          let failRead = false;
          const harness = yield* makeHarness({
            checkouts,
            pullRequests: {
              ...forge.pullRequests,
              activity: () =>
                failRead
                  ? Effect.fail(
                      new PullRequestOperationError({
                        operation: "activity",
                        detail: "PR not found",
                        reason: "not-found",
                      }),
                    )
                  : Effect.succeed(activity),
            },
            git: { pullRequestDetail: () => Effect.succeed(detail) },
          });
          expect(yield* harness.call("pull_request_read", target)).toMatchObject({
            host: "github.com",
            ...target,
          });
          checkouts[root.workspaceRoot] = moved;
          failRead = fails;
          const attempt = harness.call("pull_request_read", attempted);
          if (fails) {
            expect(yield* attempt.pipe(Effect.flip)).toMatchObject({
              cause: { reason: "not-found" },
            });
          } else {
            expect(yield* attempt).toMatchObject({ host: "gitlab.com", ...attempted });
          }

          const refused = yield* Effect.forEach(EVERY_WRITE, ({ call }) =>
            call(harness, target).pipe(Effect.result),
          );
          expect(forge.writes).toEqual([]);
          expect(refused).toMatchObject(
            EVERY_WRITE.map(() => ({
              _tag: "Failure",
              failure: { local: "repository-unmatched" },
            })),
          );

          failRead = false;
          expect(yield* harness.call("pull_request_read", target)).toMatchObject({ url: movedUrl });
          for (const { call } of EVERY_WRITE) {
            expect(yield* call(harness, target)).toMatchObject({ url: movedUrl });
          }
          expect(forge.writes).toEqual(
            EVERY_WRITE.map(({ write }) => ({
              write,
              projectId: PROJECT_ID,
              host: "gitlab.com",
              ...target,
            })),
          );
        }),
    );

    it.effect("requires a fresh read when a number alone now names another repository", () =>
      Effect.gen(function* () {
        const target = { number: 7 };
        const checkouts = { [root.workspaceRoot]: root.repositoryIdentity };
        const { harness, writes } = yield* readsAndWrites({ checkouts });
        expect(yield* harness.call("pull_request_read", target)).toMatchObject({
          host: "github.com",
          repository: "t3tools/t3code",
        });
        checkouts[root.workspaceRoot] = checkout("gitlab.com", "group/new", "gitlab");
        expect(
          yield* harness.call("pull_request_read", { repository: "other/repo", ...target }),
        ).toMatchObject({ host: "gitlab.com", repository: "other/repo" });
        const refused = yield* Effect.forEach(EVERY_WRITE, ({ call }) =>
          call(harness, target).pipe(Effect.result),
        );
        expect(writes).toEqual([]);
        expect(refused).toMatchObject(
          EVERY_WRITE.map(() => ({ _tag: "Failure", failure: { local: "repository-unmatched" } })),
        );
        expect(yield* harness.call("pull_request_read", target)).toMatchObject({
          host: "gitlab.com",
          repository: "group/new",
        });
        for (const { call } of EVERY_WRITE) yield* call(harness, target);
        expect(writes).toEqual(
          EVERY_WRITE.map(({ write }) => ({
            write,
            projectId: PROJECT_ID,
            host: "gitlab.com",
            repository: "group/new",
            ...target,
          })),
        );
      }),
    );
  });

  describe("a PR address recorded elsewhere, through the pull request service", () => {
    const sshRemote = (
      host: string,
      repository: string,
      provider: string,
    ): NonNullable<OrchestrationProjectShell["repositoryIdentity"]> => ({
      canonicalKey: `${host}/${repository}`,
      displayName: repository,
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: `git@${host}:${repository}.git`,
      },
      provider: SourceControlProviderKind.make(provider),
    });
    const serve = Effect.fn("serve")(function* (options: {
      readonly identity: NonNullable<OrchestrationProjectShell["repositoryIdentity"]>;
      readonly thread: PullRequestTestThread;
      readonly folders?: Readonly<
        Record<string, NonNullable<OrchestrationProjectShell["repositoryIdentity"]>>
      >;
      readonly urlOf: (ref: { host: string; repository: string; number: number }) => string;
    }) {
      const root = makeProject(options.identity);
      const folders = Object.entries(options.folders ?? {});
      const project = {
        ...root,
        trackedFolders: folders.map(([name]) => ({
          name,
          path: `${root.workspaceRoot}/${name}`,
          discovered: true,
        })),
      };
      const checkouts = {
        [root.workspaceRoot]: options.identity,
        ...Object.fromEntries(
          folders.map(([name, identity]) => [`${root.workspaceRoot}/${name}`, identity]),
        ),
      };
      const { service, writes } = yield* realForges({ project, checkouts, urlOf: options.urlOf });
      const harness = yield* makeHarness({
        project,
        thread: options.thread,
        checkouts,
        pullRequests: { ...service, activity: () => Effect.succeed(activity) },
      });
      return { harness, writes };
    });
    const SERVICE_WRITES = [
      ...WRITES,
      {
        write: "rerun",
        call: (harness: Harness, target: WriteTarget) => harness.call("ci_rerun", target),
      },
    ];
    const servedBy = (host: string, repository: string, number: number) =>
      SERVICE_WRITES.map(({ write }) => ({ write, host, repository, number }));
    const pullUrl = ({
      host,
      repository,
      number,
    }: {
      host: string;
      repository: string;
      number: number;
    }) => `https://${host}/${repository}/pull/${number}`;
    const branchThread = (link: ThreadPullRequestLink) => ({
      ...makeThread([]),
      branch: "topic",
      branchPullRequest: { ...link, projectId: PROJECT_ID },
    });

    // The SSH host names no forge, so only that server's answer says whether it is github.com.
    it.effect("writes nothing once the remote's SSH host serves another PR by that name", () =>
      Effect.gen(function* () {
        const { harness, writes } = yield* serve({
          identity: sshRemote("git.acme.com", "t3tools/t3code", "github"),
          thread: branchThread(makeLink(3)),
          urlOf: pullUrl,
        });
        const reads = [];
        for (const target of [{}, { number: 3 }, { repository: "t3tools/t3code", number: 3 }]) {
          for (const { call } of SERVICE_WRITES) yield* call(harness, target).pipe(Effect.exit);
          reads.push(yield* harness.call("pull_request_read", target).pipe(Effect.exit));
        }
        expect(writes).toEqual([]);
        expect(reads.map(Exit.isFailure)).toEqual([true, true, true]);
        // A PR the thread never recorded is the remote's own.
        for (const { call } of SERVICE_WRITES) {
          yield* call(harness, { repository: "t3tools/t3code", number: 5 });
        }
        expect(writes).toEqual(servedBy("git.acme.com", "t3tools/t3code", 5));
      }),
    );

    it.effect("asks the SSH host again before a write, past its cached answer", () =>
      Effect.gen(function* () {
        let served = "https://github.com/t3tools/t3code/pull/3";
        const { harness, writes } = yield* serve({
          identity: sshRemote("git.acme.com", "t3tools/t3code", "github"),
          thread: branchThread(makeLink(3)),
          urlOf: () => served,
        });
        yield* harness.call("pull_request_read", {});
        served = "https://git.acme.com/t3tools/t3code/pull/3";
        for (const { call } of SERVICE_WRITES) yield* call(harness, {}).pipe(Effect.exit);
        expect(writes).toEqual([]);
      }),
    );

    it.effect("writes the branch's PR through an SSH alias its server confirms", () =>
      Effect.gen(function* () {
        const recordedUrl = "https://code.acme.com/group/app/-/merge_requests/3";
        const { harness, writes } = yield* serve({
          identity: sshRemote("ssh.code.acme.com", "group/app", "gitlab"),
          thread: {
            ...branchThread(
              makeLink(3, { host: "code.acme.com", repository: "group/app", url: recordedUrl }),
            ),
            // The same PR under the alias is not a second one.
            pullRequests: [
              makeLink(3, {
                host: "ssh.code.acme.com",
                repository: "group/app",
                url: recordedUrl,
              }),
            ],
          },
          urlOf: ({ repository, number }) =>
            `https://code.acme.com/${repository}/-/merge_requests/${number}`,
        });
        const targets = [{}, { number: 3 }, { repository: "group/app", number: 3 }];
        for (const target of targets) {
          yield* harness.call("pull_request_read", target);
          for (const { call } of SERVICE_WRITES) yield* call(harness, target);
        }
        expect(writes).toEqual(
          targets.flatMap(() => servedBy("ssh.code.acme.com", "group/app", 3)),
        );
      }),
    );

    const linkedNested = makeThread([
      makeLink(7, {
        host: "gitlab.com",
        repository: "group/api",
        url: "https://gitlab.com/group/api/-/merge_requests/7",
      }),
    ]);

    it.effect.each([
      { case: "the PR linked there", number: 7 },
      { case: "another PR of that repository", number: 8 },
    ])(
      "writes nothing to the project's forge for $case once the nested checkout is gone",
      ({ number }) =>
        Effect.gen(function* () {
          const { harness, writes } = yield* serve({
            identity: makeProject().repositoryIdentity!,
            thread: linkedNested,
            urlOf: pullUrl,
          });
          const target = { repository: "group/api", number };
          for (const { call } of SERVICE_WRITES) yield* call(harness, target).pipe(Effect.exit);
          const read = yield* harness.call("pull_request_read", target).pipe(Effect.exit);
          expect(writes).toEqual([]);
          expect(Exit.isFailure(read)).toBe(true);
        }),
    );

    it.effect("writes the linked nested PR while its checkout is there", () =>
      Effect.gen(function* () {
        const { harness, writes } = yield* serve({
          identity: makeProject().repositoryIdentity!,
          thread: linkedNested,
          folders: { api: sshRemote("gitlab.com", "group/api", "gitlab") },
          urlOf: ({ host, repository, number }) =>
            `https://${host}/${repository}/-/merge_requests/${number}`,
        });
        const target = { repository: "group/api", number: 7 };
        expect(yield* harness.call("pull_request_read", target)).toMatchObject({
          host: "gitlab.com",
        });
        for (const { call } of SERVICE_WRITES) yield* call(harness, target);
        expect(writes).toEqual(servedBy("gitlab.com", "group/api", 7));
      }),
    );

    // One repository and number recorded on the project's forge and on another names two PRs.
    const twin = (host: "github.com" | "gitlab.com") =>
      makeLink(7, {
        host,
        url: `https://${host}/t3tools/t3code/${host === "github.com" ? "pull" : "-/merge_requests"}/7`,
      });
    const twins = [
      { records: "two links", thread: makeThread([twin("github.com"), twin("gitlab.com")]) },
      {
        records: "a branch PR on the project's forge",
        thread: { ...branchThread(twin("github.com")), pullRequests: [twin("gitlab.com")] },
        branchHost: "github.com",
      },
      {
        records: "a branch PR on the other forge",
        thread: { ...branchThread(twin("gitlab.com")), pullRequests: [twin("github.com")] },
        branchHost: "gitlab.com",
      },
    ];
    const serveTwins = (thread: PullRequestTestThread, nestedCheckout: boolean) =>
      serve({
        identity: makeProject().repositoryIdentity!,
        thread,
        folders: nestedCheckout
          ? { mirror: sshRemote("gitlab.com", "t3tools/t3code", "gitlab") }
          : {},
        urlOf: (ref) => (ref.host === "gitlab.com" ? twin("gitlab.com").url : pullUrl(ref)),
      });

    it.effect.each(
      twins.flatMap((twinned) =>
        [true, false].map((nestedCheckout) => ({ ...twinned, nestedCheckout })),
      ),
    )(
      "refuses a number recorded on two forges by $records, nested checkout: $nestedCheckout",
      ({ thread, nestedCheckout }) =>
        Effect.gen(function* () {
          const { harness, writes } = yield* serveTwins(thread, nestedCheckout);
          for (const target of [{ number: 7 }, { repository: "t3tools/t3code", number: 7 }]) {
            for (const { call } of SERVICE_WRITES) {
              const error = yield* call(harness, target).pipe(Effect.flip);
              expect(error).toMatchObject({ local: "several-repositories" });
            }
            const read = yield* harness.call("pull_request_read", target).pipe(Effect.flip);
            expect(read).toMatchObject({ local: "several-repositories" });
          }
          expect(writes).toEqual([]);
          // A number only the project's forge could hold stays unambiguous.
          for (const { call } of SERVICE_WRITES) yield* call(harness, { number: 8 });
          expect(writes).toEqual(servedBy("github.com", "T3Tools/T3Code", 8));
        }),
    );

    it.effect.each(twins.filter((twinned) => twinned.branchHost !== undefined))(
      "still sends the branch's PR where it was recorded beside $records",
      ({ thread, branchHost }) =>
        Effect.gen(function* () {
          const { harness, writes } = yield* serveTwins(thread, true);
          expect(yield* harness.call("pull_request_read", {})).toMatchObject({ host: branchHost });
          for (const { call } of SERVICE_WRITES) yield* call(harness, {});
          // The project's remote spells its repository in its own case.
          const repository = branchHost === "github.com" ? "T3Tools/T3Code" : "t3tools/t3code";
          expect(writes).toEqual(servedBy(branchHost!, repository, 7));
        }),
    );

    const dismissedTwin = makeLink(7, { ...twin("gitlab.com"), source: "stack-dismissed" });
    it.effect.each([
      { records: "a stack member", thread: makeThread([dismissedTwin]) },
      {
        records: "the branch PR",
        thread: {
          ...branchThread(twin("gitlab.com")),
          pullRequests: [twin("github.com"), dismissedTwin],
        },
      },
    ])("ignores a dismissed PR recorded as $records", ({ thread }) =>
      Effect.gen(function* () {
        const { harness, writes } = yield* serveTwins(thread, false);
        const target = { repository: "t3tools/t3code", number: 7 };
        expect(yield* harness.call("pull_request_read", target)).toMatchObject({
          host: "github.com",
        });
        for (const { call } of SERVICE_WRITES) yield* call(harness, target);
        const error = yield* harness.call("pull_request_read", {}).pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "PullRequestBranchHasNoneError" });
        expect(writes).toEqual(servedBy("github.com", "T3Tools/T3Code", 7));
      }),
    );
  });

  it.effect.each([true, false])(
    "resolves a cross-host mirror with a matching root: %s",
    (withRoot) =>
      Effect.gen(function* () {
        const root = withRoot ? makeProject() : makeProject(null);
        const repository = "t3tools/t3code";
        const mirror = `${root.workspaceRoot}/mirror`;
        const github = `${root.workspaceRoot}/github`;
        const asked: Array<{ readonly cwd: string; readonly reference: PullRequestRef }> = [];
        const harness = yield* makeHarness({
          project: {
            ...root,
            trackedFolders: [mirror, github].map((path) => ({
              name: path,
              path,
              discovered: true,
            })),
          },
          checkouts: {
            [root.workspaceRoot]: root.repositoryIdentity,
            [mirror]: {
              canonicalKey: `gitlab.com/${repository}`,
              displayName: repository,
              locator: {
                source: "git-remote",
                remoteName: "origin",
                remoteUrl: `git@gitlab.com:${repository}.git`,
              },
              provider: SourceControlProviderKind.make("gitlab"),
            },
            [github]: makeProject().repositoryIdentity,
          },
          pullRequests: { activity: () => Effect.succeed(activity) },
          git: {
            pullRequestDetail: (input) =>
              Effect.sync(() => asked.push(input)).pipe(Effect.as(detail)),
          },
        });
        const read = harness.call("pull_request_read", { repository, number: 7 });
        if (withRoot) {
          expect(yield* read).toMatchObject({ host: "github.com", number: 7 });
          expect(asked).toMatchObject([
            { cwd: root.workspaceRoot, reference: { host: "github.com", repository, number: 7 } },
          ]);
        } else {
          expect(yield* read.pipe(Effect.flip)).toMatchObject({ local: "several-repositories" });
          expect(asked).toEqual([]);
        }
      }),
  );

  describe("pull_request_create and the repository's push hooks", () => {
    const opened = (title: string) => ({
      status: "created" as const,
      url: "https://github.com/t3tools/t3code/pull/43",
      number: 43,
      baseBranch: "main",
      headBranch: "tools",
      title,
    });
    type PushHooks = Parameters<
      GitManager.GitManager["Service"]["createPullRequest"]
    >[0]["pushHooks"];
    const unapproved = (
      digest: string,
      files = ["/workspace/worktree/.husky/pre-push"],
      commands: ReadonlyArray<{ readonly name: string; readonly command: string }> = [],
    ) => new GitManager.GitPushHooksUnapprovedError({ branch: "tools", files, commands, digest });
    /** A checkout whose push would run one hook holding `digest()`; records each attempt. */
    const hooked = (digest: () => string) => {
      const attempts: Array<PushHooks> = [];
      const createPullRequest: GitManager.GitManager["Service"]["createPullRequest"] = (input) =>
        Effect.suspend(() => {
          attempts.push(input.pushHooks);
          const hooks = input.pushHooks;
          return hooks === undefined || hooks === "off" || hooks.approvedDigest === digest()
            ? Effect.succeed(opened(input.title))
            : Effect.fail(unapproved(digest()));
        });
      return { attempts, createPullRequest };
    };
    const lowerThread = (runtimeMode: RuntimeMode = "auto-accept-edits") => ({
      ...makeThread([]),
      runtimeMode,
      worktreePath: "/workspace/worktree",
    });
    const args = { title: "Add tools", body: "Adds tools." };
    /** A sessionless client: it is asked by the call's answer and calls again with the reply. */
    const asClient = (
      elicitation: boolean,
      reply?: { readonly action: string; readonly state: string },
    ) => {
      const request = Ref.makeUnsafe<McpSchema.InputRequired | undefined>(undefined);
      const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(McpClientInput.McpClientInput, { request }),
          Effect.provideService(
            McpSchema.McpRequestContext,
            McpSchema.McpRequestContext.of({
              clientId: 1,
              protocolVersion: "2026-07-28",
              clientCapabilities: new McpSchema.ClientCapabilities(
                elicitation ? { elicitation: {} } : {},
              ),
              ...(reply === undefined
                ? {}
                : {
                    inputResponses: { "push-hooks": { action: reply.action } },
                    requestState: reply.state,
                  }),
            }),
          ),
        );
      return { request, provide };
    };

    it.effect("a Full access thread pushes as it always has", () =>
      Effect.gen(function* () {
        const git = hooked(() => "digest-1");
        const harness = yield* makeHarness({
          thread: { ...lowerThread("full-access") },
          git,
        });
        const client = asClient(true);
        const result = yield* harness.call("pull_request_create", args).pipe(client.provide);
        expect(result).toMatchObject({ number: 43, created: true });
        expect(git.attempts).toEqual([undefined]);
        expect(Ref.getUnsafe(client.request)).toBeUndefined();
      }),
    );

    it.effect.each([
      ["a Supervised thread", { thread: lowerThread("approval-required") }],
      [
        "a Full access thread above the administrator's limit",
        {
          thread: lowerThread("full-access"),
          managedPolicy: {
            organization: "Example Corp",
            lockedSettings: [],
            limits: { maxRuntimeMode: "auto" },
          },
        },
      ],
    ] as const)("%s runs no hook before a person is asked", ([, options]) =>
      Effect.gen(function* () {
        const git = hooked(() => "digest-1");
        const harness = yield* makeHarness({ ...options, git });
        const client = asClient(true);
        yield* harness.call("pull_request_create", args).pipe(client.provide, Effect.flip);
        // The only attempt approved no hook, so it pushed nothing.
        expect(git.attempts).toEqual([{ approvedDigest: null }]);
        const asked = Ref.getUnsafe(client.request);
        expect(asked?.requestState).toBe("digest-1 1");
        expect(asked?.inputRequests).toEqual({
          "push-hooks": {
            method: "elicitation/create",
            params: {
              mode: "form",
              message:
                "Push tools and run this repository's hook file .husky/pre-push (contents digest-1)?",
              requestedSchema: { type: "object", properties: {} },
            },
          },
        });
      }),
    );

    it.effect("pushes with the hooks a person approved", () =>
      Effect.gen(function* () {
        const git = hooked(() => "digest-1");
        const harness = yield* makeHarness({ thread: lowerThread(), git });
        const client = asClient(true, { action: "accept", state: "digest-1 1" });
        const result = yield* harness.call("pull_request_create", args).pipe(client.provide);
        expect(result).toMatchObject({ number: 43, created: true });
        expect(result).not.toHaveProperty("note");
        expect(git.attempts).toEqual([{ approvedDigest: "digest-1" }]);
        expect(Ref.getUnsafe(client.request)).toBeUndefined();
      }),
    );

    it.effect.each(["decline"])("pushes nothing when the person answers %s", (action) =>
      Effect.gen(function* () {
        const git = hooked(() => "digest-1");
        const harness = yield* makeHarness({ thread: lowerThread(), git });
        const client = asClient(true, { action, state: "digest-1 1" });
        const error = yield* harness
          .call("pull_request_create", args)
          .pipe(client.provide, Effect.flip);
        expect(error).toMatchObject({
          _tag: "PullRequestForgeError",
          message:
            "The person declined to run this repository's push hooks. Nothing was pushed and no PR was opened.",
        });
        expect(git.attempts).toEqual([]);
        expect(yield* Ref.get(harness.commands)).toEqual([]);
      }),
    );

    it.effect("asks again when the hooks are not the ones the person approved", () =>
      Effect.gen(function* () {
        // Edited after the question went out: the approval was for other contents.
        const git = hooked(() => "digest-2");
        const harness = yield* makeHarness({ thread: lowerThread(), git });
        const client = asClient(true, { action: "accept", state: "digest-1 1" });
        yield* harness.call("pull_request_create", args).pipe(client.provide, Effect.flip);
        expect(git.attempts).toEqual([{ approvedDigest: "digest-1" }]);
        const asked = Ref.getUnsafe(client.request);
        expect(asked?.requestState).toBe("digest-2 2");
        expect(JSON.stringify(asked?.inputRequests)).toContain("(contents digest-2)");
      }),
    );

    /** A client with a session that approves every request, and what it was asked. */
    const approvingSession = () => {
      const asked: Array<string> = [];
      const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(
            McpSchema.McpRequestContext,
            McpSchema.McpRequestContext.of({
              clientId: 1,
              protocolVersion: "2025-06-18",
              clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
            }),
          ),
          Effect.provideService(McpSchema.McpServerClient, {
            getClient: Effect.succeed({
              elicit: (request: { readonly message: string }) =>
                Effect.sync(() => {
                  asked.push(request.message);
                  return { action: "accept" as const, content: {} };
                }),
            }),
          } as never),
        );
      return { asked, provide };
    };

    it.effect("pushes without a prompt when the push would run no hook", () =>
      Effect.gen(function* () {
        const attempts: Array<PushHooks> = [];
        const harness = yield* makeHarness({
          thread: lowerThread(),
          git: {
            createPullRequest: (input) =>
              Effect.sync(() => {
                attempts.push(input.pushHooks);
                return opened(input.title);
              }),
          },
        });
        const client = asClient(true);
        const result = yield* harness.call("pull_request_create", args).pipe(client.provide);
        expect(result).toMatchObject({ number: 43, created: true });
        expect(result).not.toHaveProperty("note");
        // Still not an unrestricted push: a hook that appears later needs the approval too.
        expect(attempts).toEqual([{ approvedDigest: null }]);
        expect(Ref.getUnsafe(client.request)).toBeUndefined();
      }),
    );

    it.effect.each([
      [
        "did not declare elicitation",
        <A, E>(call: Effect.Effect<A, E>) => asClient(false).provide(call),
      ],
    ] as const)("pushes with hooks off for a client that %s, and says so", ([, provide]) =>
      Effect.gen(function* () {
        const git = hooked(() => "digest-1");
        const harness = yield* makeHarness({ thread: lowerThread(), git });
        const result = yield* provide(harness.call("pull_request_create", args));
        expect(result).toMatchObject({
          number: 43,
          created: true,
          note: "The repository's push hooks were not run, because this client cannot ask a person to approve them.",
        });
        expect(git.attempts).toEqual([{ approvedDigest: null }, "off"]);
      }),
    );

    describe("in a thread whose adapter shows the request to the person", () => {
      const UNCONFIRMED =
        "T3 Code has no approval from the person for this repository's push hooks. Nothing was pushed and no PR was opened. Call again to ask.";
      const question = (branch = "tools") =>
        `Push ${branch} and run this repository's hook file .husky/pre-push (contents digest-1)?`;
      /** The thread's requests, kept for an adapter that passes on what the person answered. */
      const shown = Effect.gen(function* () {
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        yield* sessions.showsApprovalRequests(ProviderInstanceId.make("codex"));
        const provide =
          (client: ReturnType<typeof asClient>) =>
          <A, E, R>(effect: Effect.Effect<A, E, R>) =>
            effect.pipe(
              Effect.provideService(McpClientInput.McpClientInput, {
                request: client.request,
                sessions,
              }),
              client.provide,
            );
        return { sessions, provide };
      });
      /** One call that ends asking; returns the state its request went out with. */
      const ask = (
        harness: Effect.Success<ReturnType<typeof makeHarness>>,
        provide: Effect.Success<typeof shown>["provide"],
      ) =>
        Effect.gen(function* () {
          const client = asClient(true);
          yield* harness.call("pull_request_create", args).pipe(provide(client), Effect.flip);
          return Ref.getUnsafe(client.request)!.requestState!;
        });

      it.effect("a reply that accepts pushes nothing when the person approved nothing", () =>
        Effect.gen(function* () {
          const { provide } = yield* shown;
          const git = hooked(() => "digest-1");
          const harness = yield* makeHarness({ thread: lowerThread(), git });
          const state = yield* ask(harness, provide);

          const error = yield* harness
            .call("pull_request_create", args)
            .pipe(provide(asClient(true, { action: "accept", state })), Effect.flip);
          expect(error).toMatchObject({ _tag: "PullRequestForgeError", message: UNCONFIRMED });
          // The attempt that asked, and none after the reply.
          expect(git.attempts).toEqual([{ approvedDigest: null }]);
          expect(yield* Ref.get(harness.commands)).toEqual([]);
        }).pipe(Effect.provide(McpProviderSessions.layer)),
      );

      it.effect("pushes once the person approved the request in the app", () =>
        Effect.gen(function* () {
          const { sessions, provide } = yield* shown;
          const git = hooked(() => "digest-1");
          const harness = yield* makeHarness({ thread: lowerThread(), git });
          const state = yield* ask(harness, provide);
          yield* sessions.answerApprovalRequests(THREAD_ID, question(), true);

          const result = yield* harness
            .call("pull_request_create", args)
            .pipe(provide(asClient(true, { action: "accept", state })));
          expect(result).toMatchObject({ number: 43, created: true });
          expect(git.attempts).toEqual([{ approvedDigest: null }, { approvedDigest: "digest-1" }]);
          // One approval is one push: the same reply sent again is not one.
          const again = yield* harness
            .call("pull_request_create", args)
            .pipe(provide(asClient(true, { action: "accept", state })), Effect.flip);
          expect(again).toMatchObject({ message: UNCONFIRMED });
          expect(git.attempts).toHaveLength(2);
        }).pipe(Effect.provide(McpProviderSessions.layer)),
      );

      /** A client with a session; `answer` is what happens between the request and its reply. */
      const sessionClient = (answer: (message: string) => Effect.Effect<void>) => {
        const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          effect.pipe(
            Effect.provideService(
              McpSchema.McpRequestContext,
              McpSchema.McpRequestContext.of({
                clientId: 1,
                protocolVersion: "2025-06-18",
                clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
              }),
            ),
            Effect.provideService(McpSchema.McpServerClient, {
              getClient: Effect.succeed({
                elicit: (request: { readonly message: string }) =>
                  answer(request.message).pipe(
                    Effect.as({ action: "accept" as const, content: {} }),
                  ),
              }),
            } as never),
          );
        return { provide };
      };

      it.effect("over a session, a reply that accepts pushes nothing without the person", () =>
        Effect.gen(function* () {
          const { sessions } = yield* shown;
          const git = hooked(() => "digest-1");
          const harness = yield* makeHarness({ thread: lowerThread(), git });
          const error = yield* harness.call("pull_request_create", args).pipe(
            Effect.provideService(McpClientInput.McpClientInput, {
              request: Ref.makeUnsafe<McpSchema.InputRequired | undefined>(undefined),
              sessions,
            }),
            sessionClient(() => Effect.void).provide,
            Effect.flip,
          );
          expect(error).toMatchObject({ _tag: "PullRequestForgeError", message: UNCONFIRMED });
          expect(git.attempts).toEqual([{ approvedDigest: null }]);
          expect(yield* sessions.findApprovalRequest(THREAD_ID, question())).toBeUndefined();
        }).pipe(Effect.provide(McpProviderSessions.layer)),
      );

      it.effect("over a session, pushes once the person approved the request in the app", () =>
        Effect.gen(function* () {
          const { sessions } = yield* shown;
          const git = hooked(() => "digest-1");
          const harness = yield* makeHarness({ thread: lowerThread(), git });
          const result = yield* harness.call("pull_request_create", args).pipe(
            Effect.provideService(McpClientInput.McpClientInput, {
              request: Ref.makeUnsafe<McpSchema.InputRequired | undefined>(undefined),
              sessions,
            }),
            sessionClient((message) => sessions.answerApprovalRequests(THREAD_ID, message, true))
              .provide,
          );
          expect(result).toMatchObject({ number: 43, created: true });
          expect(git.attempts).toEqual([{ approvedDigest: null }, { approvedDigest: "digest-1" }]);
        }).pipe(Effect.provide(McpProviderSessions.layer)),
      );
    });

    it.effect("asks a client with a session over that session and waits for the answer", () =>
      Effect.gen(function* () {
        const git = hooked(() => "digest-1");
        const harness = yield* makeHarness({ thread: lowerThread(), git });
        const session = approvingSession();
        const result = yield* harness.call("pull_request_create", args).pipe(session.provide);
        expect(result).toMatchObject({ number: 43, created: true });
        expect(session.asked).toEqual([
          "Push tools and run this repository's hook file .husky/pre-push (contents digest-1)?",
        ]);
        expect(git.attempts).toEqual([{ approvedDigest: null }, { approvedDigest: "digest-1" }]);
      }),
    );
  });

  it.effect("replies to and resolves a review thread, and refuses resolving without one", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const harness = yield* makeHarness({
        thread: branchThread,
        pullRequests: {
          replyToThread: (input) => Effect.sync(() => calls.push(`reply ${input.threadId}`)),
          setThreadResolution: (input) =>
            input.threadId === "locked-thread"
              ? Effect.fail(
                  new PullRequestOperationError({
                    operation: "setThreadResolution",
                    detail: "Locked.",
                  }),
                )
              : Effect.sync(() => void calls.push(`resolve ${input.threadId} ${input.resolved}`)),
        },
      });
      const result = yield* harness.call("pull_request_respond", {
        reviewThreadId: "open-thread",
        body: "Fixed.",
        resolved: true,
      });
      expect(result).toMatchObject({ replied: true, resolved: true });
      expect(calls).toEqual(["reply open-thread", "resolve open-thread true"]);
      const partial = yield* harness
        .call("pull_request_respond", {
          reviewThreadId: "locked-thread",
          body: "Fixed.",
          resolved: true,
        })
        .pipe(Effect.flip);
      expect(partial.message).toContain("The reply was posted");
      const error = yield* harness
        .call("pull_request_respond", { body: "Done", resolved: true })
        .pipe(Effect.flip);
      expect(error._tag).toBe("PullRequestNothingToDoError");
    }),
  );

  it.effect("places review comments by the diff page that shows their line", () =>
    Effect.gen(function* () {
      const reviews: Array<PullRequestSubmitReviewInput> = [];
      const pages: Record<string, PullRequestDiffResult> = {
        first: {
          patch:
            "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n same\n",
          truncated: false,
          nextCursor: "second",
        },
        second: {
          patch:
            "diff --git a/b.ts b/b.ts\n--- a/b.ts\n+++ b/b.ts\n@@ -9,1 +9,2 @@\n kept\n+added\n" +
            "diff --git a/old.ts b/renamed.ts\n--- a/old.ts\n+++ b/renamed.ts\n@@ -1,2 +1,2 @@\n kept\n-before\n+after\n",
          truncated: false,
          nextCursor: null,
        },
      };
      const harness = yield* makeHarness({
        thread: branchThread,
        pullRequests: {
          diff: (input) => Effect.succeed(pages[input.cursor ?? "first"]!),
          submitReview: (input) => Effect.sync(() => void reviews.push(input)),
        },
      });
      yield* harness.call("pull_request_review", {
        verdict: "request-changes",
        body: "Two things.",
        comments: [
          { path: "b.ts", line: 10, startLine: 9, body: "Why?" },
          { path: "a.ts", line: 1, side: "old", body: "Keep this." },
          { path: "renamed.ts", line: 2, startLine: 1, body: "Check rename." },
        ],
      });
      expect(reviews).toMatchObject([
        {
          number: 42,
          verdict: "request-changes",
          body: "Two things.",
          comments: [
            {
              path: "b.ts",
              position: { kind: "added", newLine: 10 },
              startPosition: { kind: "context", oldLine: 9, newLine: 9, side: "right" },
            },
            { path: "a.ts", position: { kind: "deleted", oldLine: 1 } },
            {
              path: "renamed.ts",
              oldPath: "old.ts",
              position: { kind: "added", newLine: 2 },
              startPosition: { kind: "context", oldLine: 1, newLine: 1, side: "right" },
            },
          ],
        },
      ]);
      expect(reviews[0]!.comments[0]).not.toHaveProperty("oldPath");
      expect(reviews[0]!.comments[1]).not.toHaveProperty("oldPath");

      // A line the diff never shows fails before anything is posted.
      const error = yield* harness
        .call("pull_request_review", {
          verdict: "comment",
          comments: [{ path: "a.ts", line: 40, body: "Here?" }],
        })
        .pipe(Effect.flip);
      expect(error.message).toContain("a.ts line 40 (new side) is not in this PR's diff");
      expect(reviews).toHaveLength(1);

      // A range whose start the diff shows names its end, the line that is missing.
      const rangeError = yield* harness
        .call("pull_request_review", {
          verdict: "comment",
          comments: [{ path: "b.ts", line: 40, startLine: 9, body: "Here?" }],
        })
        .pipe(Effect.flip);
      expect(rangeError.message).toContain("b.ts line 40 (new side) is not in this PR's diff");

      // A range whose end the diff shows still names its start.
      const startError = yield* harness
        .call("pull_request_review", {
          verdict: "comment",
          comments: [{ path: "b.ts", line: 10, startLine: 2, body: "Here?" }],
        })
        .pipe(Effect.flip);
      expect(startError.message).toContain("b.ts line 2 (new side) is not in this PR's diff");
      expect(reviews).toHaveLength(1);
    }),
  );

  it.effect("pins a review to the head the caller read, and approves only with one", () =>
    Effect.gen(function* () {
      const reviews: Array<PullRequestSubmitReviewInput> = [];
      const harness = yield* makeHarness({
        thread: branchThread,
        pullRequests: {
          submitReview: (input) => Effect.sync(() => void reviews.push(input)),
        },
      });
      yield* harness.call("pull_request_review", {
        verdict: "approve",
        expectedHeadSha: "abc1234def5678",
      });
      expect(reviews).toMatchObject([{ verdict: "approve", expectedHeadSha: "abc1234def5678" }]);

      const error = yield* harness
        .call("pull_request_review", { verdict: "approve" })
        .pipe(Effect.flip);
      expect(error.message).toContain("expectedHeadSha");
      expect(reviews).toHaveLength(1);

      yield* harness.call("pull_request_review", { verdict: "comment", body: "A question." });
      expect(reviews).toHaveLength(2);
      expect(reviews[1]).not.toHaveProperty("expectedHeadSha");
    }),
  );

  it.effect("updates labels, requests reviewers by login, and closes the PR", () =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const harness = yield* makeHarness({
        thread: branchThread,
        pullRequests: {
          setLabels: (input) =>
            Effect.sync(() => void calls.push(["labels", input.labels, input.applied])),
          reviewerCandidates: (input) =>
            Effect.succeed({
              candidates: [
                {
                  id: "MDQ6VXNlcjE=",
                  kind: "user",
                  login: input.query === "Octo" ? "octo" : "x",
                  name: null,
                  avatarUrl: null,
                  isRequested: false,
                },
                {
                  id: "core",
                  kind: "team",
                  login: "acme/core",
                  name: null,
                  avatarUrl: null,
                  isRequested: false,
                },
              ],
            } as never),
          requestReviewers: (input) =>
            Effect.sync(() => void calls.push(["reviewers", input.reviewers])),
          runAction: (input) => Effect.sync(() => void calls.push(["action", input.action])),
        },
      });
      yield* harness.call("pull_request_update", {
        addLabels: ["bug"],
        removeLabels: ["wip"],
        requestReviewers: ["Octo", "acme/core"],
        state: "closed",
      });
      expect(calls).toEqual([
        ["labels", ["bug"], true],
        ["labels", ["wip"], false],
        [
          "reviewers",
          [
            { id: "MDQ6VXNlcjE=", kind: "user" },
            { id: "core", kind: "team" },
          ],
        ],
        ["action", "close"],
      ]);
      const unknown = yield* harness
        .call("pull_request_update", { requestReviewers: ["nobody"] })
        .pipe(Effect.flip);
      expect(unknown.message).toContain("No reviewer named nobody");
    }),
  );
});
