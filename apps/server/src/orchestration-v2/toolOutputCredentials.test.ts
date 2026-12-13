import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { projectTurnItemForDetail, projectTurnItemForWire } from "./WireProjection.ts";

const SENTINEL = "SENTINEL_GHTOKEN_infra373_9c1e";
const SOURCE = "export const answer = 42;\n";
const SOURCE_BASE64 = Buffer.from(SOURCE).toString("base64");

// The shape GitHub MCP get_file_contents returns: the contents API JSON in a text block.
const githubFileResponse = {
  content: [
    {
      type: "text",
      text: JSON.stringify(
        {
          type: "file",
          encoding: "base64",
          size: SOURCE.length,
          name: "answer.ts",
          path: "src/answer.ts",
          content: SOURCE_BASE64,
          sha: "3d21ec53a331a6f037a91c368710b99387d012c1",
          url: "https://api.github.com/repos/owner/repo/contents/src/answer.ts?ref=main",
          html_url: "https://github.com/owner/repo/blob/main/src/answer.ts",
          download_url: `https://raw.githubusercontent.com/owner/repo/main/src/answer.ts?token=${SENTINEL}`,
        },
        null,
        2,
      ),
    },
  ],
};

const layer = EventSink.layer.pipe(
  Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provide(EffectNodeCrypto.layerDigest),
);

function sourceFromOutput(output: unknown): string {
  const text = (output as { content: ReadonlyArray<{ text: string }> }).content[0]?.text ?? "";
  const file = JSON.parse(text) as { content: string; download_url: string };
  assert.equal(
    file.download_url,
    "https://raw.githubusercontent.com/owner/repo/main/src/answer.ts?token=REDACTED",
  );
  return Buffer.from(file.content, "base64").toString("utf8");
}

it.effect(
  "keeps a GitHub download_url token out of stored and projected tool output (infra-373)",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:infra-373");
      const providerInstanceId = ProviderInstanceId.make("claude");
      const thread: OrchestrationV2AppThread = {
        id: threadId,
        projectId: ProjectId.make("project"),
        title: "GitHub lookup",
        createdBy: "user",
        creationSource: "web",
        providerInstanceId,
        modelSelection: { instanceId: providerInstanceId, model: "claude-opus-5-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        settledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        lastVisitedAt: null,
      };
      const item: OrchestrationV2TurnItem = {
        id: TurnItemId.make("turn-item:github-file"),
        threadId,
        runId: null,
        nodeId: NodeId.make("node:github-file"),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "dynamic_tool",
        toolName: "mcp__github__get_file_contents",
        input: { owner: "owner", repo: "repo", path: "src/answer.ts" },
        output: githubFileResponse,
      };
      yield* sink.write({
        events: [
          {
            id: EventId.make("thread-created"),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: thread,
          },
          {
            id: EventId.make("github-file-result"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: item,
          },
        ],
      });

      const stored = yield* projections.getTurnItem({ threadId, itemId: item.id });
      assert.isNotNull(stored);
      assert.notInclude(JSON.stringify(stored), SENTINEL);
      assert.equal(stored?.type === "dynamic_tool" && sourceFromOutput(stored.output), SOURCE);

      const tables = yield* sql<{ name: string }>`
        SELECT name FROM sqlite_master WHERE type = 'table'
      `;
      for (const { name } of tables) {
        const rows = yield* sql.unsafe<Record<string, unknown>>(`SELECT * FROM "${name}"`);
        assert.notInclude(JSON.stringify(rows), SENTINEL, `table ${name} retained the token`);
      }

      assert.notInclude(JSON.stringify(projectTurnItemForWire(stored!)), SENTINEL);
      const detail = projectTurnItemForDetail(stored!);
      assert.notInclude(JSON.stringify(detail), SENTINEL);
      assert.equal(detail.type === "dynamic_tool" && sourceFromOutput(detail.output), SOURCE);

      // Items stored before ingest redaction are redacted when projected for clients.
      const legacy = projectTurnItemForDetail(item);
      assert.notInclude(JSON.stringify(legacy), SENTINEL);
      assert.notInclude(JSON.stringify(projectTurnItemForWire(item)), SENTINEL);
      assert.equal(legacy.type === "dynamic_tool" && sourceFromOutput(legacy.output), SOURCE);
    }).pipe(Effect.provide(layer)),
);

it.effect("keeps tokenized URLs out of stored command output", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:infra-373-command");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const item: OrchestrationV2TurnItem = {
      id: TurnItemId.make("turn-item:gh-api"),
      threadId,
      runId: null,
      nodeId: NodeId.make("node:gh-api"),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "command_execution",
      input: "gh api repos/owner/repo/contents/src/answer.ts",
      output: githubFileResponse.content[0]!.text,
      exitCode: 0,
    };
    yield* sink.write({
      events: [
        {
          id: EventId.make("command-thread-created"),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: {
            id: threadId,
            projectId: ProjectId.make("project"),
            title: "gh api",
            createdBy: "user",
            creationSource: "web",
            providerInstanceId,
            modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            deletedAt: null,
            settledOverride: null,
            settledAt: null,
            snoozedUntil: null,
            snoozedAt: null,
            lastVisitedAt: null,
          },
        },
        {
          id: EventId.make("command-result"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: item,
        },
      ],
    });
    const stored = yield* projections.getTurnItem({ threadId, itemId: item.id });
    assert.equal(stored?.type, "command_execution");
    const output = stored?.type === "command_execution" ? (stored.output ?? "") : "";
    assert.notInclude(output, SENTINEL);
    assert.equal(sourceFromOutput({ content: [{ text: output }] }), SOURCE);
  }).pipe(Effect.provide(layer)),
);
