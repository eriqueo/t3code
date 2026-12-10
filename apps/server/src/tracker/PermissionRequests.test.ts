import {
  EnvironmentId,
  MessageId,
  NodeId,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { afterEach, describe, vi } from "vite-plus/test";

import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as PermissionRequests from "./PermissionRequests.ts";
import * as TrackerHub from "./TrackerHub.ts";

const EPOCH = DateTime.makeUnsafe("2026-12-10T20:00:00.000Z");
const PROVIDER_INSTANCE = ProviderInstanceId.make("codex");
const CHILD_THREAD = ThreadId.make("thread:child-perm-test");
const PARENT_THREAD = ThreadId.make("thread:parent-perm-test");
const UNLINKED_THREAD = ThreadId.make("thread:unlinked-domain-test");
const ENV_ID = EnvironmentId.make("env-test-1");

const activeRun = (threadId: ThreadId) => ({
  id: RunId.make("run:perm-1"),
  threadId,
  ordinal: PositiveInt.make(1),
  providerInstanceId: PROVIDER_INSTANCE,
  modelSelection: { instanceId: PROVIDER_INSTANCE, model: "gpt-5" },
  providerThreadId: null,
  userMessageId: MessageId.make("msg-1"),
  rootNodeId: NodeId.make("node:perm-1"),
  activeAttemptId: null,
  status: "running" as const,
  requestedAt: EPOCH,
  startedAt: EPOCH,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
});

const makeScope = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: ENV_ID,
  requestNamespace: "test-ns",
  issuedAt: 1_796_850_000_000,
  client: undefined,
  capabilities: new Set(),
  thread: {
    threadId,
    providerSessionId: "sess-1",
    providerInstanceId: PROVIDER_INSTANCE,
  },
});

describe("PermissionRequests domain and project attribution", () => {
  const prevKey = process.env.HWC_TRACKER_CALLER_KEY;

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevKey === undefined) delete process.env.HWC_TRACKER_CALLER_KEY;
    else process.env.HWC_TRACKER_CALLER_KEY = prevKey;
  });

  it.effect(
    "walks parent thread lineage to attach Tracker project and domain on POST /api/v1/grants",
    () => {
      process.env.HWC_TRACKER_CALLER_KEY = "agent-test-key";
      const postedBodies: Array<Record<string, unknown>> = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
        postedBodies.push(body as Record<string, unknown>);
        return Response.json({
          grantId: "pg_child_1",
          claimSecret: "secret-abc",
          scopeHash: "scope-xyz",
          enforcer: body.enforcer,
          action: body.action,
          resource: body.resource,
          ttlSeconds: body.ttlSeconds,
          maxUses: body.maxUses ?? null,
          status: "pending",
          threadId: body.threadId,
          environmentId: body.environmentId,
          host: body.host,
          createdAt: 1796850000,
          expiresAt: null,
        });
      });

      const childShell = {
        ...liveThreadShell(CHILD_THREAD),
        lineage: {
          rootThreadId: PARENT_THREAD,
          parentThreadId: PARENT_THREAD,
          relationshipToParent: "subagent" as const,
        },
      };
      const parentShell = {
        ...liveThreadShell(PARENT_THREAD),
        worktreePath: "/home/agent/.cache/hwc/work/in-chat-agent-permissions/tracker",
      };

      const layer = PermissionRequests.layer.pipe(
        Layer.provide(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: (threadId) =>
              Effect.succeed(
                threadId === CHILD_THREAD
                  ? childShell
                  : threadId === PARENT_THREAD
                    ? parentShell
                    : null,
              ),
            getThreadRecords: ((threadId: ThreadId, fields: ReadonlyArray<string>) =>
              Effect.succeed({
                runs: fields.includes("runs") ? [activeRun(threadId)] : [],
                turnItems: [],
              })) as never,
            dispatch: () => Effect.void as never,
          }),
        ),
        Layer.provide(
          Layer.mock(TrackerHub.TrackerHub)({
            threadOwner: ({ threadId }) =>
              Effect.succeed({
                workId: threadId === PARENT_THREAD ? "in-chat-agent-permissions" : null,
              }),
            threadDomains: ({ threadId }) =>
              Effect.succeed(threadId === PARENT_THREAD ? ["infra"] : []),
          }),
        ),
        Layer.provide(
          Layer.mock(ProjectService.ProjectService)({
            getById: () => Effect.succeedNone,
          }),
        ),
        Layer.provide(NodeCrypto.layer),
      );

      return Effect.gen(function* () {
        const requests = yield* PermissionRequests.PermissionRequests;
        const result = yield* requests.request(makeScope(CHILD_THREAD), {
          enforcer: "firestore-broker",
          action: "write",
          resource: "orders/doc-1",
          reason: "Update order status",
          ttlSeconds: 300,
          maxUses: 1,
        });
        assert.strictEqual(result.grantId, "pg_child_1");
        assert.strictEqual(postedBodies.length, 1);
        assert.strictEqual(postedBodies[0]?.project, "in-chat-agent-permissions");
        assert.strictEqual(postedBodies[0]?.domain, "infra");
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("falls back to domain workspace folder when thread is unlinked in Tracker", () => {
    process.env.HWC_TRACKER_CALLER_KEY = "agent-test-key";
    const postedBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      postedBodies.push(body as Record<string, unknown>);
      return Response.json({
        grantId: "pg_unlinked_1",
        claimSecret: "secret-abc",
        scopeHash: "scope-xyz",
        enforcer: body.enforcer,
        action: body.action,
        resource: body.resource,
        ttlSeconds: body.ttlSeconds,
        maxUses: body.maxUses ?? null,
        status: "pending",
        threadId: body.threadId,
        environmentId: body.environmentId,
        host: body.host,
        createdAt: 1796850000,
        expiresAt: null,
      });
    });

    const domainProjectId = ProjectId.make("project:domain-infra");
    const unlinkedShell = {
      ...liveThreadShell(UNLINKED_THREAD),
      projectId: domainProjectId,
    };

    const layer = PermissionRequests.layer.pipe(
      Layer.provide(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: (threadId) =>
            Effect.succeed(threadId === UNLINKED_THREAD ? unlinkedShell : null),
          getThreadRecords: ((threadId: ThreadId, fields: ReadonlyArray<string>) =>
            Effect.succeed({
              runs: fields.includes("runs") ? [activeRun(threadId)] : [],
              turnItems: [],
            })) as never,
          dispatch: () => Effect.void as never,
        }),
      ),
      Layer.provide(
        Layer.mock(TrackerHub.TrackerHub)({
          threadOwner: () => Effect.succeed({ workId: null }),
          threadDomains: () => Effect.succeed([]),
        }),
      ),
      Layer.provide(
        Layer.mock(ProjectService.ProjectService)({
          getById: (id) =>
            Effect.succeed(
              id === domainProjectId
                ? Option.some({
                    id: domainProjectId,
                    workspaceRoot: "/home/agent/.t3/projects/domain-infra",
                  } as never)
                : Option.none(),
            ),
        }),
      ),
      Layer.provide(NodeCrypto.layer),
    );

    return Effect.gen(function* () {
      const requests = yield* PermissionRequests.PermissionRequests;
      yield* requests.request(makeScope(UNLINKED_THREAD), {
        enforcer: "hwc-mcp-gateway",
        action: "send",
        resource: "hwc_mail/send",
        reason: "Send vendor notification",
      });
      assert.strictEqual(postedBodies.length, 1);
      assert.strictEqual(postedBodies[0]?.domain, "infra");
      assert.isUndefined(postedBodies[0]?.project);
    }).pipe(Effect.provide(layer));
  });
});
