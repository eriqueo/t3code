import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2DecisionDigest,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { decisionDigestAnswerId, decisionDigestItemId } from "./DecisionDigestDecider.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import { EventSinkV2 } from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import {
  buildBoundedThreadProjection,
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
} from "./threadHistoryPaging.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("A digest never opens a provider session"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "decision-digest" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const threadId = ThreadId.make("thread:decision-digest");

const digest = (
  generation: number,
  overrides: Partial<OrchestrationV2DecisionDigest> = {},
): OrchestrationV2DecisionDigest => ({
  groupKey: "domain:build",
  digestId: `digest-${generation}`,
  generation,
  title: "Build — morning",
  generatedAt: "2026-12-05T08:00:00Z",
  decisions: [
    {
      key: "alpha/c1",
      project: "alpha",
      projectTitle: "Alpha",
      cardId: "c1",
      title: "Pick a database",
      question: "Which one?",
      kind: "choice",
      options: [
        { id: "pg", label: "Postgres", recommended: true },
        { id: "sqlite", label: "SQLite", consequence: "Single host only" },
      ],
      urgency: "blocking",
      version: "v1",
      link: "t3-thread://alpha",
    },
    {
      key: "beta/c2",
      project: "beta",
      projectTitle: "Beta",
      cardId: "c2",
      title: "Name the release",
      question: "What should it be called?",
      kind: "question",
      options: [],
      urgency: "normal",
      version: "",
    },
    {
      key: "gamma/c3",
      project: "gamma",
      projectTitle: "Gamma",
      cardId: "c3",
      title: "Review the contract",
      question: "Read it on the hub.",
      kind: "hub",
      options: [],
      urgency: "normal",
      version: "v3",
      url: "https://hub.example/cards/c3",
    },
  ],
  waits: [{ text: "Waiting on the supplier quote", on: "external" }],
  moved: ["Alpha merged the schema"],
  activeProjects: [
    { project: "alpha", title: "Alpha", state: "running", summary: "Building", watches: 1 },
  ],
  watching: ["PR 12 checks"],
  ...overrides,
});

const createThread = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create-decision-digest"),
    threadId,
    projectId: ProjectId.make("project:decision-digest"),
    title: "Orchestrator",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  return orchestrator;
});

const upsert = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  commandId: string,
  value: OrchestrationV2DecisionDigest,
) =>
  orchestrator.dispatch({
    type: "thread.decisionDigest.upsert",
    commandId: CommandId.make(commandId),
    threadId,
    createdAt: "2026-12-05T08:00:01Z",
    digest: value,
  });

const submit = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  commandId: string,
  itemId: TurnItemId,
  answers: ReadonlyArray<{ key: string; optionId?: string; comment?: string }>,
) =>
  orchestrator.dispatch({
    type: "thread.decisionDigest.submit",
    commandId: CommandId.make(commandId),
    threadId,
    itemId,
    answers,
  });

const digestCards = Effect.gen(function* () {
  const projection = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(
    threadId,
  );
  return projection.turnItems.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { type: "decision_digest" }> =>
      item.type === "decision_digest",
  );
});

const pendingDecisionCount = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const shell = yield* projections.getThreadShell(threadId);
  const fromProjection = ProjectionStore.threadShellFromProjection(
    yield* projections.getThreadProjection(threadId),
  );
  assert.equal(shell?.pendingDecisionCount, fromProjection.pendingDecisionCount);
  return shell?.pendingDecisionCount;
});

it.effect("posts a digest without a run or provider work, even beside an active run", () =>
  Effect.gen(function* () {
    const orchestrator = yield* createThread;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    yield* upsert(orchestrator, "digest-idle", digest(1));
    assert.lengthOf((yield* projections.getThreadProjection(threadId)).runs, 0);
    assert.lengthOf(yield* outbox.listByCommandId(CommandId.make("digest-idle")), 0);
    assert.equal(yield* pendingDecisionCount, 2);

    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start-run"),
      threadId,
      messageId: MessageId.make("start-run"),
      text: "Work",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const runsBefore = (yield* projections.getThreadProjection(threadId)).runs;
    assert.lengthOf(runsBefore, 1);
    yield* upsert(orchestrator, "digest-busy", digest(2));
    const after = yield* projections.getThreadProjection(threadId);
    assert.deepEqual(after.runs, runsBefore);
    assert.lengthOf(yield* outbox.listByCommandId(CommandId.make("digest-busy")), 0);
    const cards = yield* digestCards;
    assert.deepEqual(
      cards.map((card) => [card.digest.generation, card.digestStatus, card.runId]),
      [
        [1, "superseded", null],
        [2, "current", null],
      ],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("ignores a stale or repeated generation and supersedes only its own group", () =>
  Effect.gen(function* () {
    const orchestrator = yield* createThread;
    yield* upsert(orchestrator, "g2", digest(2));
    yield* upsert(orchestrator, "g2-again", digest(2, { title: "Changed" }));
    yield* upsert(orchestrator, "g1-late", digest(1));
    yield* upsert(orchestrator, "other-group", digest(1, { groupKey: "domain:other" }));
    const cards = yield* digestCards;
    assert.deepEqual(
      cards.map((card) => [card.digest.groupKey, card.digest.generation, card.digestStatus]),
      [
        ["domain:build", 2, "current"],
        ["domain:other", 1, "current"],
      ],
    );
    assert.equal(cards[0]?.digest.title, "Build — morning");
    assert.equal(yield* pendingDecisionCount, 4);

    yield* upsert(orchestrator, "g3", digest(3, { decisions: [] }));
    const superseded = (yield* digestCards).find((card) => card.digest.generation === 2);
    assert.equal(superseded?.digestStatus, "superseded");
    // The superseded card's open decisions no longer count; the other group's still do.
    assert.equal(yield* pendingDecisionCount, 2);
    assert.isTrue(
      Exit.isFailure(
        yield* Effect.exit(
          submit(orchestrator, "answer-superseded", superseded!.id, [
            { key: "alpha/c1", optionId: "pg" },
          ]),
        ),
      ),
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("records partial then full answers and sends them as one user message each", () =>
  Effect.gen(function* () {
    const orchestrator = yield* createThread;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    yield* upsert(orchestrator, "digest", digest(1));
    const itemId = decisionDigestItemId("digest");

    const refused = (commandId: string, answers: Parameters<typeof submit>[3]) =>
      Effect.exit(submit(orchestrator, commandId, itemId, answers)).pipe(
        Effect.map((exit) => assert.isTrue(Exit.isFailure(exit), commandId)),
      );
    yield* refused("bad-option", [{ key: "alpha/c1", optionId: "mysql" }]);
    yield* refused("no-option", [{ key: "alpha/c1", comment: "Either" }]);
    yield* refused("hub", [{ key: "gamma/c3", comment: "Done" }]);
    yield* refused("blank-question", [{ key: "beta/c2", comment: "  " }]);
    yield* refused("unknown-key", [{ key: "delta/c9", comment: "Hi" }]);
    yield* refused("same-key-twice", [
      { key: "alpha/c1", optionId: "pg" },
      { key: "alpha/c1", optionId: "sqlite" },
    ]);
    assert.lengthOf((yield* projections.getThreadProjection(threadId)).messages, 0);

    yield* submit(orchestrator, "partial", itemId, [
      { key: "alpha/c1", optionId: "sqlite", comment: " Keep it small " },
    ]);
    assert.equal(yield* pendingDecisionCount, 1);
    yield* refused("repeat-key", [{ key: "alpha/c1", optionId: "pg" }]);

    yield* submit(orchestrator, "rest", itemId, [{ key: "beta/c2", comment: "Aurora" }]);
    assert.equal(yield* pendingDecisionCount, 0);

    const projection = yield* projections.getThreadProjection(threadId);
    const card = projection.turnItems.find((item) => item.id === itemId);
    assert.equal(card?.type === "decision_digest" ? card.answers.length : 0, 2);
    assert.equal(card?.status, "completed");
    const messages = projection.messages.filter((message) => message.role === "user");
    assert.deepEqual(
      messages.map((message) => message.createdBy),
      ["user", "user"],
    );
    const [first, second] = messages.map((message) => message.text);
    const alphaAnswerId = decisionDigestAnswerId(itemId, "alpha/c1");
    assert.match(alphaAnswerId, /^dd-[0-9a-f]{32}$/);
    assert.equal(
      first,
      [
        "[Decision digest submitted] Build — morning",
        "```json",
        JSON.stringify({
          groupKey: "domain:build",
          digestId: "digest-1",
          generation: 1,
          answers: [
            {
              project: "alpha",
              cardId: "c1",
              optionId: "sqlite",
              label: "SQLite",
              comment: "Keep it small",
              version: "v1",
              answerId: alphaAnswerId,
            },
          ],
          remaining: 1,
        }),
        "```",
      ].join("\n"),
    );
    const secondJson = JSON.parse(second!.split("\n").slice(2, -1).join("\n"));
    assert.deepEqual(secondJson.answers, [
      {
        project: "beta",
        cardId: "c2",
        optionId: null,
        label: null,
        comment: "Aurora",
        version: "",
        answerId: decisionDigestAnswerId(itemId, "beta/c2"),
      },
    ]);
    assert.equal(secondJson.remaining, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps the current digest at the end of the timeline across history paging", () =>
  Effect.gen(function* () {
    const orchestrator = yield* createThread;
    const eventSink = yield* EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const turnCount = THREAD_HISTORY_PAGE_POLICY.maxUserTurns + 4;
    for (let turn = 1; turn <= turnCount; turn += 1) {
      const runId = RunId.make(`run:digest-paging:${turn}`);
      const nodeId = NodeId.make(`node:digest-paging:${turn}`);
      const messageId = MessageId.make(`message:digest-paging:${turn}`);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`event:digest-paging:run:${turn}`),
            type: "run.created",
            threadId,
            runId,
            occurredAt: now,
            payload: {
              id: runId,
              threadId,
              ordinal: turn,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId: null,
              userMessageId: messageId,
              rootNodeId: nodeId,
              activeAttemptId: null,
              status: "completed",
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          {
            id: EventId.make(`event:digest-paging:message:${turn}`),
            type: "turn-item.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`item:digest-paging:${turn}`),
              threadId,
              runId,
              nodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "user_message",
              createdBy: "user",
              creationSource: "web",
              messageId,
              inputIntent: "turn_start",
              text: `Turn ${turn}`,
              attachments: [],
            },
          },
        ],
      });
    }
    yield* upsert(orchestrator, "paged-digest", digest(1));

    const snapshot = yield* projections.getThreadSnapshotWindow(threadId, {
      rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
      userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
    });
    const page = buildBoundedThreadProjection({
      projection: snapshot.projection,
      snapshotSequence: snapshot.snapshotSequence,
    });
    const visible = page.projection.visibleTurnItems.map((row) => row.sourceItemId);
    assert.isTrue(page.hasMoreHistory);
    assert.notInclude(visible, TurnItemId.make("item:digest-paging:1"));
    assert.equal(visible.at(-1), decisionDigestItemId("paged-digest"));
  }).pipe(Effect.provide(layerTest)),
);
