import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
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
import { TrackerHub, type TrackerAnswerBatch } from "../tracker/TrackerHub.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import {
  decisionDigestAnswerId,
  decisionDigestItemId,
  decisionDigestProjectActionId,
  decisionDigestWaitActionId,
} from "./DecisionDigestDecider.ts";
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
const batches: TrackerAnswerBatch[] = [];
const trackerHubLayer = Layer.mock(TrackerHub)({
  answerBatch: (batch) =>
    Effect.sync(() => {
      batches.push(batch);
    }),
});
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(
    Layer.provide(layerDatabase),
    Layer.provide(EffectNodeCrypto.layerDigest),
  ),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "decision-digest" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false, trackerHubLayer },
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
  acknowledgedWaits: [],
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
    waitActions: [],
    projectActions: [],
  });

type SubmitCommand = Extract<
  Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0],
  { readonly type: "thread.decisionDigest.submit" }
>;
const submitActions = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  commandId: string,
  itemId: TurnItemId,
  fields: Partial<
    Pick<SubmitCommand, "answers" | "waitActions" | "projectActions" | "trackerWrite">
  >,
) =>
  orchestrator.dispatch({
    type: "thread.decisionDigest.submit",
    commandId: CommandId.make(commandId),
    threadId,
    itemId,
    answers: [],
    waitActions: [],
    projectActions: [],
    ...fields,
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
    assert.equal(yield* pendingDecisionCount, 3);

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
    assert.equal(yield* pendingDecisionCount, 6);

    yield* upsert(orchestrator, "g3", digest(3, { decisions: [] }));
    const superseded = (yield* digestCards).find((card) => card.digest.generation === 2);
    assert.equal(superseded?.digestStatus, "superseded");
    // The superseded card's open decisions no longer count; the other group's still do.
    assert.equal(yield* pendingDecisionCount, 3);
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

it.effect(
  "records partial then full answers through Tracker without creating messages or runs",
  () =>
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
      yield* refused("blank-choice", [{ key: "alpha/c1", comment: "   " }]);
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
      assert.equal(yield* pendingDecisionCount, 2);
      yield* refused("repeat-key", [{ key: "alpha/c1", optionId: "pg" }]);

      yield* submit(orchestrator, "rest", itemId, [{ key: "beta/c2", comment: "Aurora" }]);
      // Hub-kind decision gamma/c3 remains open until superseded by a new digest.
      assert.equal(yield* pendingDecisionCount, 1);

      const projection = yield* projections.getThreadProjection(threadId);
      const card = projection.turnItems.find((item) => item.id === itemId);
      assert.equal(card?.type === "decision_digest" ? card.answers.length : 0, 2);
      assert.equal(card?.status, "waiting");
      assert.lengthOf(projection.messages, 0);
      assert.lengthOf(projection.runs, 0);
      assert.deepEqual(
        batches.slice(-2).map((batch) => batch.answers),
        [
          [
            {
              project: "alpha",
              cardId: "c1",
              optionId: "sqlite",
              comment: "Keep it small",
              version: "v1",
              answerId: decisionDigestAnswerId("domain:build", "alpha/c1", "v1"),
            },
          ],
          [
            {
              project: "beta",
              cardId: "c2",
              optionId: null,
              comment: "Aurora",
              version: "",
              answerId: decisionDigestAnswerId("domain:build", "beta/c2", ""),
            },
          ],
        ],
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("records a proxy-confirmed answer and wait without writing to Tracker again", () =>
  Effect.gen(function* () {
    const orchestrator = yield* createThread;
    yield* upsert(
      orchestrator,
      "proxy-digest",
      digest(1, {
        waits: [{ on: "eric", key: "wait:alpha/p2", project: "alpha", text: "Review the deck" }],
      }),
    );
    const batchCount = batches.length;
    yield* submitActions(orchestrator, "proxy-receipt", decisionDigestItemId("proxy-digest"), {
      trackerWrite: "client-confirmed",
      answers: [{ key: "alpha/c1", optionId: "sqlite" }],
      waitActions: [{ key: "wait:alpha/p2", action: "done" }],
    });

    const [card] = yield* digestCards;
    assert.equal(card?.answers[0]?.optionId, "sqlite");
    assert.equal(card?.waitActions[0]?.action, "done");
    assert.lengthOf(batches, batchCount);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("accepts a free-text override answer on a choice decision without an option", () =>
  Effect.gen(function* () {
    const orchestrator = yield* createThread;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    yield* upsert(orchestrator, "digest", digest(1));
    const itemId = decisionDigestItemId("digest");

    yield* submit(orchestrator, "override", itemId, [{ key: "alpha/c1", comment: " all " }]);

    const projection = yield* projections.getThreadProjection(threadId);
    assert.lengthOf(projection.messages, 0);
    assert.deepEqual(batches.at(-1)?.answers, [
      {
        project: "alpha",
        cardId: "c1",
        optionId: null,
        comment: "all",
        version: "v1",
        answerId: decisionDigestAnswerId("domain:build", "alpha/c1", "v1"),
      },
    ]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("sends waits to Tracker and keeps project actions in the thread", () =>
  Effect.gen(function* () {
    const orchestrator = yield* createThread;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const withWaits = digest(1, {
      waits: [
        {
          text: "Review the deck",
          key: "wait:alpha/p2",
          project: "alpha",
          projectTitle: "Alpha",
          phase: "p2",
          on: "eric",
        },
        { text: "Sign the lease", key: "wait:beta/wait", project: "beta", on: "eric" },
        { text: "Supplier quote", key: "wait:gamma/p1", project: "gamma", on: "external" },
      ],
      activeProjects: [
        { project: "alpha", title: "Alpha", state: "running", summary: "Building", watches: 0 },
        { project: "beta", title: "Beta", state: "idle", summary: "Quiet", watches: 0 },
      ],
    });
    yield* upsert(orchestrator, "digest", withWaits);
    const itemId = decisionDigestItemId("digest");
    // 3 decisions (2 inline + 1 hub) + 2 waits on Eric = 5 pending items.
    assert.equal(yield* pendingDecisionCount, 5);

    const refused = (commandId: string, fields: Parameters<typeof submitActions>[3]) =>
      Effect.exit(submitActions(orchestrator, commandId, itemId, fields)).pipe(
        Effect.map((exit) => assert.isTrue(Exit.isFailure(exit), commandId)),
      );
    yield* refused("nothing", {});
    yield* refused("unknown-wait", { waitActions: [{ key: "wait:alpha/p9", action: "done" }] });
    yield* refused("not-on-eric", { waitActions: [{ key: "wait:gamma/p1", action: "done" }] });
    yield* refused("blank-reply", {
      waitActions: [{ key: "wait:alpha/p2", action: "reply", comment: " " }],
    });
    yield* refused("same-wait-twice", {
      waitActions: [
        { key: "wait:alpha/p2", action: "done" },
        { key: "wait:alpha/p2", action: "done" },
      ],
    });
    yield* refused("unknown-project", { projectActions: [{ project: "delta", action: "park" }] });
    yield* refused("blank-steer", { projectActions: [{ project: "alpha", action: "steer" }] });
    assert.lengthOf((yield* projections.getThreadProjection(threadId)).messages, 0);

    yield* submitActions(orchestrator, "actions", itemId, {
      waitActions: [
        { key: "wait:alpha/p2", action: "done" },
        { key: "wait:beta/wait", action: "reply", comment: " Not yet " },
      ],
      projectActions: [
        { project: "alpha", action: "steer", comment: "Ship the parser first" },
        { project: "beta", action: "close" },
      ],
    });
    // Acting on both Eric waits reduces the pending count from 5 to 3 (the 3 open decisions).
    assert.equal(yield* pendingDecisionCount, 3);
    yield* refused("repeat-wait", { waitActions: [{ key: "wait:alpha/p2", action: "done" }] });
    yield* refused("repeat-project", { projectActions: [{ project: "beta", action: "park" }] });

    const projection = yield* projections.getThreadProjection(threadId);
    const card = projection.turnItems.find((item) => item.id === itemId);
    assert.deepEqual(
      card?.type === "decision_digest"
        ? [
            card.waitActions.map((action) => [action.key, action.action, action.comment]),
            card.projectActions.map((action) => [action.project, action.action, action.comment]),
            card.status,
          ]
        : null,
      [
        [
          ["wait:alpha/p2", "done", undefined],
          ["wait:beta/wait", "reply", "Not yet"],
        ],
        [
          ["alpha", "steer", "Ship the parser first"],
          ["beta", "close", undefined],
        ],
        "waiting",
      ],
    );
    const [message] = projection.messages.filter((candidate) => candidate.role === "user");
    const [title, , ...rest] = message!.text.split("\n");
    assert.equal(title, "[Decision digest submitted] Build — morning");
    const sent = JSON.parse(rest.slice(0, -1).join("\n"));
    const deckActionId = decisionDigestWaitActionId(
      "domain:build",
      "wait:alpha/p2",
      "Review the deck",
      "done",
      undefined,
    );
    const closeBetaId = decisionDigestProjectActionId("domain:build", "beta", "close", undefined);
    assert.deepEqual(sent, {
      groupKey: "domain:build",
      digestId: "digest-1",
      generation: 1,
      answers: [],
      projectActions: [
        {
          project: "alpha",
          title: "Alpha",
          action: "steer",
          comment: "Ship the parser first",
          actionId: decisionDigestProjectActionId(
            "domain:build",
            "alpha",
            "steer",
            "Ship the parser first",
          ),
        },
        {
          project: "beta",
          title: "Beta",
          action: "close",
          comment: null,
          actionId: closeBetaId,
        },
      ],
      remaining: 2,
    });

    assert.deepEqual(batches.at(-1), {
      answers: [],
      waitActions: [
        {
          key: "wait:alpha/p2",
          project: "alpha",
          phase: "p2",
          text: "Review the deck",
          action: "done",
          comment: null,
          actionId: deckActionId,
        },
        {
          key: "wait:beta/wait",
          project: "beta",
          phase: null,
          text: "Sign the lease",
          action: "reply",
          comment: "Not yet",
          actionId: decisionDigestWaitActionId(
            "domain:build",
            "wait:beta/wait",
            "Sign the lease",
            "reply",
            "Not yet",
          ),
        },
      ],
    });

    // A newer card can replace this one while the submit still waits in the queue. The same
    // actions and answer sent again from it keep their ids, so the receiver acts once.
    yield* upsert(orchestrator, "digest-2", { ...withWaits, generation: 2, digestId: "digest-2" });
    yield* submitActions(orchestrator, "again", decisionDigestItemId("digest-2"), {
      answers: [{ key: "beta/c2", comment: "Aurora" }],
      waitActions: [{ key: "wait:alpha/p2", action: "done" }],
      projectActions: [{ project: "beta", action: "close" }],
    });
    const again = (yield* projections.getThreadProjection(threadId)).messages
      .filter((candidate) => candidate.role === "user")
      .at(-1)!.text;
    const againJson = JSON.parse(again.split("\n").slice(2, -1).join("\n"));
    assert.equal(batches.at(-1)?.waitActions[0]?.actionId, deckActionId);
    assert.equal(againJson.projectActions[0].actionId, closeBetaId);
    assert.equal(
      batches.at(-1)?.answers[0]?.answerId,
      decisionDigestAnswerId("domain:build", "beta/c2", ""),
    );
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

    // Subsequent completed runs must re-seat the current digest back to the end of the timeline.
    for (let turn = turnCount + 1; turn <= turnCount + 3; turn += 1) {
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
            id: EventId.make(`event:digest-paging:item:${turn}`),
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

    const afterLaterRuns = yield* projections.getThreadSnapshotWindow(threadId, {
      rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
      userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
    });
    const afterPage = buildBoundedThreadProjection({
      projection: afterLaterRuns.projection,
      snapshotSequence: afterLaterRuns.snapshotSequence,
    });
    const afterVisible = afterPage.projection.visibleTurnItems.map((row) => row.sourceItemId);
    assert.equal(afterVisible.at(-1), decisionDigestItemId("paged-digest"));
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "submits acknowledge on open waits and unacknowledge on shelved waits without inflating pending count",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* createThread;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const openWait = {
        text: "Review the deck",
        key: "wait:alpha/p2",
        project: "alpha",
        projectTitle: "Alpha",
        phase: "p2",
        on: "eric",
        due: "2026-12-08",
        severity: "amber" as const,
      };
      const shelvedWait = {
        text: "Sign the lease",
        key: "wait:beta/p1",
        project: "beta",
        projectTitle: "Beta",
        phase: "p1",
        on: "eric",
        acknowledgedUntil: "2026-12-09T05:30:00-07:00",
      };
      yield* upsert(
        orchestrator,
        "ack-digest",
        digest(1, {
          decisions: [],
          waits: [openWait],
          acknowledgedWaits: [shelvedWait],
        }),
      );
      // Only the open Eric wait counts as pending; the shelved acknowledged wait does not.
      assert.equal(yield* pendingDecisionCount, 1);

      const itemId = decisionDigestItemId("ack-digest");
      yield* orchestrator.dispatch({
        type: "thread.decisionDigest.submit",
        commandId: CommandId.make("ack-submit"),
        threadId,
        itemId,
        answers: [],
        waitActions: [
          { key: "wait:alpha/p2", action: "acknowledge" },
          { key: "wait:beta/p1", action: "unacknowledge" },
        ],
        projectActions: [],
      });
      assert.equal(yield* pendingDecisionCount, 0);

      const projection = yield* projections.getThreadProjection(threadId);
      assert.lengthOf(projection.messages, 0);
      assert.lengthOf(projection.runs, 0);
      const payload = batches.at(-1);
      assert.deepEqual(payload?.answers, []);
      assert.lengthOf(payload?.waitActions ?? [], 2);
      assert.equal(payload?.waitActions[0]?.action, "acknowledge");
      assert.equal(payload?.waitActions[1]?.action, "unacknowledge");
      assert.equal(payload?.waitActions[1]?.acknowledgedUntil, "2026-12-09T05:30:00-07:00");
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "excludes historical domain-pulse digests from pending counts and post-run reseating",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* createThread;
      const eventSink = yield* EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const pulseItemId = TurnItemId.make("item:historical-domain-pulse");
      const historicalDigest = digest(1, {
        groupKey: "domain-pulse:infra",
        waits: [{ text: "Run the wizard", on: "eric", key: "wait:infra/wiz" }],
      });
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:historical-pulse"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: pulseItemId,
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              status: "waiting",
              title: "Infra pulse",
              startedAt: now,
              completedAt: null,
              updatedAt: now,
              type: "decision_digest",
              digestStatus: "current",
              digest: historicalDigest,
              answers: [],
              waitActions: [],
              projectActions: [],
            },
          },
        ],
      });

      assert.equal(yield* pendingDecisionCount, 0);

      const laterRunId = RunId.make("run:after-historical-pulse");
      const laterNodeId = NodeId.make("node:after-historical-pulse");
      const laterMessageId = MessageId.make("message:after-historical-pulse");
      const laterUserItemId = TurnItemId.make("item:after-historical-pulse");
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:after-historical-pulse:run"),
            type: "run.created",
            threadId,
            runId: laterRunId,
            occurredAt: now,
            payload: {
              id: laterRunId,
              threadId,
              ordinal: 1,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId: null,
              userMessageId: laterMessageId,
              rootNodeId: laterNodeId,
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
            id: EventId.make("event:after-historical-pulse:item"),
            type: "turn-item.updated",
            threadId,
            runId: laterRunId,
            occurredAt: now,
            payload: {
              id: laterUserItemId,
              threadId,
              runId: laterRunId,
              nodeId: laterNodeId,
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
              messageId: laterMessageId,
              inputIntent: "turn_start",
              text: "Check status",
              attachments: [],
            },
          },
        ],
      });

      const projection = yield* projections.getThreadProjection(threadId);
      assert.equal(projection.turnItems.at(-1)?.id, laterUserItemId);
      assert.equal((yield* digestCards).length, 1);
      assert.equal(yield* pendingDecisionCount, 0);
      void orchestrator;
    }).pipe(Effect.provide(layerTest)),
);
