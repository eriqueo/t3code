import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ScheduledTaskId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import {
  normalizeAttemptId,
  selectAvailableSiblingSelection,
} from "../../../tracker/AutomaticStartAdmission.ts";
import { Provider, Story, Thread } from "../Story.ts";

const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const altModel = { instanceId: ProviderInstanceId.make("codex_alt"), model: "gpt-5.5" };
const claudeModel = { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4-6" };

describe("Spec: Queue and Holds", () => {
  it.effect(
    "stops unattended wakes before the provider while preserving direct and interactive agent turns",
    () => {
      const story = Story.make({
        name: "automatic-start-wake-stop",
        automaticStartAdmission: () =>
          Effect.succeed({ kind: "hold", reason: "execution-stopped" }),
      });
      const thread = Thread.ref("automatic-start-wake-stop");
      return story(
        Story.when(Thread.create(thread)),
        Story.when(
          Thread.send(thread, "unattended relay wake", {
            systemWake: true,
            creationSource: "server",
          }),
        ),
        Story.runs(thread, ["failed"]),
        Story.when(Thread.send(thread, "direct request")),
        Story.call(Provider.startTurn, { threadId: thread, text: /direct request/ }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(thread)),
        Story.emit(Provider.turnCompleted(thread)),
        Story.when(
          Thread.send(thread, "interactive agent follow-up", {
            createdBy: "agent",
            creationSource: "mcp",
          }),
        ),
        Story.call(Provider.startTurn, { threadId: thread, text: /interactive agent follow-up/ }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(thread)),
        Story.emit(Provider.turnCompleted(thread)),
        Story.runs(thread, ["failed", "completed", "completed"]),
      );
    },
  );

  it("normalizes long delegated attempt identifiers into Tracker's 256-byte limit", () => {
    const shortId = "run:thread:abc:ordinal:1:attempt:1";
    assert.strictEqual(normalizeAttemptId(shortId), shortId);
    const longId = `run:thread:delegated-task:${"a".repeat(340)}:ordinal:1:attempt:1`;
    const normalized = normalizeAttemptId(longId);
    assert.isTrue(normalized.startsWith("sha256:"));
    assert.isAtMost(normalized.length, 256);
    assert.strictEqual(normalized, normalizeAttemptId(longId));
  });

  it.effect.each(["schedule", "relay"] as const)(
    "holds %s work and reuses its attempt identity after refresh",
    (source) => {
      const attempts: Array<{ id: string; checkOnly: boolean }> = [];
      const story = Story.make({
        name: "automatic-start-account-hold",
        automaticStartAdmission: ({ attemptId, checkOnly }) =>
          Effect.sync(() => {
            attempts.push({ id: attemptId, checkOnly: checkOnly === true });
            return attempts.length === 1
              ? { kind: "hold", reason: "reading-spent" }
              : { kind: "allow" };
          }),
      });
      const thread = Thread.ref("automatic-start-account-hold");
      return story(
        Story.when(Thread.create(thread)),
        Story.when(
          Thread.send(
            thread,
            "automatic work",
            source === "schedule"
              ? { scheduledTaskId: ScheduledTaskId.make("task:quota-hold") }
              : { systemWake: true, creationSource: "server" },
          ),
        ),
        Story.runs(thread, ["starting"]),
        Story.advance("61 seconds"),
        Story.call(Provider.startTurn, { threadId: thread, text: /automatic work/ }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(thread)),
        Story.projection(thread, () => {
          assert.deepEqual(
            attempts.map((attempt) => attempt.checkOnly),
            [true, true, false],
          );
          assert.lengthOf(new Set(attempts.map((attempt) => attempt.id)), 1);
        }),
        Story.emit(Provider.turnCompleted(thread)),
        Story.runs(thread, ["completed"]),
      );
    },
  );

  it.effect(
    "holds for reconciliation when an automatic start was already reserved before a crash",
    () => {
      const attempts: string[] = [];
      const story = Story.make({
        name: "automatic-start-already-reserved",
        automaticStartAdmission: ({ attemptId }) =>
          Effect.sync(() => {
            attempts.push(attemptId);
            return { kind: "reconcile", reason: "automatic-start-already-reserved" };
          }),
      });
      const thread = Thread.ref("automatic-start-already-reserved");
      return story(
        Story.when(Thread.create(thread)),
        Story.when(
          Thread.send(thread, "automatic crash recovery", {
            systemWake: true,
            creationSource: "server",
          }),
        ),
        Story.runs(thread, ["starting"]),
        Story.advance("61 seconds"),
        Story.projection(thread, () => {
          // Must hold for reconciliation (300s backoff) and never start a second provider turn.
          assert.lengthOf(attempts, 1);
        }),
      );
    },
  );

  it.effect(
    "exits starting as a usage_limit failure on account-headroom-low so human messages are not blocked",
    () => {
      const resetAt = "2026-12-19T22:00:00.000Z";
      const story = Story.make({
        name: "automatic-start-headroom-low-exits-starting",
        automaticStartAdmission: () =>
          Effect.succeed({ kind: "hold", reason: "account-headroom-low", resetAt }),
      });
      const thread = Thread.ref("automatic-start-headroom-low-exits-starting");
      return story(
        Story.when(Thread.create(thread)),
        Story.when(
          Thread.send(thread, "automatic wake", {
            systemWake: true,
            creationSource: "server",
          }),
        ),
        Story.runs(thread, ["failed"]),
        Story.projection(thread, (p) => {
          const err = p.turnItems.find((item) => item.type === "error");
          assert.equal(err?.type === "error" ? err.failure.class : null, "usage_limit");
          assert.equal(err?.type === "error" ? err.failure.resetAt : null, resetAt);
        }),
        Story.when(Thread.send(thread, "human message right after")),
        Story.call(Provider.startTurn, { threadId: thread, text: /human message right after/ }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(thread)),
        Story.emit(Provider.turnCompleted(thread)),
        Story.runs(thread, ["failed", "completed"]),
      );
    },
  );

  it.effect(
    "times out a transient reading-stale automatic-start hold instead of sticking in starting",
    () => {
      const story = Story.make({
        name: "automatic-start-transient-hold-timeout",
        automaticStartAdmission: () => Effect.succeed({ kind: "hold", reason: "reading-stale" }),
      });
      const thread = Thread.ref("automatic-start-transient-hold-timeout");
      return story(
        Story.when(Thread.create(thread)),
        Story.when(
          Thread.send(thread, "automatic wake", {
            systemWake: true,
            creationSource: "server",
          }),
        ),
        Story.runs(thread, ["starting"]),
        Story.advance("6 minutes"),
        Story.runs(thread, ["failed"]),
      );
    },
  );

  it.effect(
    "gives a wake that queued for 14 minutes its full admission window once it is dequeued",
    () => {
      let holding = true;
      const story = Story.make({
        name: "automatic-start-queue-wait",
        automaticStartAdmission: () =>
          Effect.sync(() =>
            holding ? { kind: "hold", reason: "reading-spent" } : { kind: "allow" },
          ),
      });
      const thread = Thread.ref("automatic-start-queue-wait");
      return story(
        Story.when(Thread.create(thread)),
        Story.when(Thread.send(thread, "long human turn")),
        Story.call(Provider.startTurn, { threadId: thread, text: /long human turn/ }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(thread)),
        Story.when(
          Thread.queue(thread, "queued wake", { systemWake: true, creationSource: "server" }),
        ),
        Story.runs(thread, ["running", "queued"]),
        Story.advance("14 minutes"),
        Story.emit(Provider.turnCompleted(thread)),
        // The first admission is held; the 14 minutes in the queue must not count against it.
        Story.runs(thread, ["completed", "starting"]),
        Story.projection(thread, () => {
          holding = false;
        }),
        Story.advance("61 seconds"),
        Story.call(Provider.startTurn, { threadId: thread, text: /queued wake/ }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(thread)),
        Story.emit(Provider.turnCompleted(thread)),
        Story.runs(thread, ["completed", "completed"]),
      );
    },
  );

  it.effect(
    "fails over an automatic start to a healthy sibling account without touching human turns",
    () => {
      const story = Story.make({
        name: "automatic-start-sibling-failover",
        providers: {
          codex: { driver: "codex" },
          codex_alt: { driver: "codex" },
        },
        defaultModel: codexModel,
        automaticStartSiblingSelection: ({ selection }) =>
          Effect.succeed(
            selection.instanceId === codexModel.instanceId
              ? { ...selection, instanceId: altModel.instanceId }
              : selection,
          ),
      });
      const thread = Thread.ref("automatic-start-sibling-failover");
      return story(
        Story.when(Thread.create(thread, { modelSelection: codexModel })),
        Story.when(
          Thread.send(thread, "automatic failover wake", {
            systemWake: true,
            creationSource: "server",
          }),
        ),
        Story.call(story.providers.codex_alt.startTurn, {
          threadId: thread,
          text: /automatic failover wake/,
        }),
        Story.succeed(story.providers.codex_alt.startTurn),
        Story.emit(Provider.turnRunning(thread)),
        Story.emit(Provider.turnCompleted(thread)),
        Story.runs(thread, ["completed"]),
        Story.when(Thread.send(thread, "human stays on preferred", { modelSelection: codexModel })),
        Story.call(story.providers.codex_alt.unloadThread, { threadId: thread }),
        Story.succeed(story.providers.codex_alt.unloadThread),
        Story.call(story.providers.codex.startTurn, {
          threadId: thread,
          text: /human stays on preferred/,
        }),
        Story.succeed(story.providers.codex.startTurn),
        Story.emit(Provider.turnRunning(thread)),
        Story.emit(Provider.turnCompleted(thread)),
        Story.runs(thread, ["completed", "completed"]),
      );
    },
  );

  it("selectAvailableSiblingSelection fails over only within the same driver and model when >= 95% used", () => {
    const now = Date.parse("2026-12-19T12:00:00.000Z");
    const makeProvider = (
      instanceId: string,
      driver: string,
      model: string,
      usedPercent: number,
    ): ServerProvider =>
      ({
        instanceId: ProviderInstanceId.make(instanceId),
        driver: ProviderDriverKind.make(driver),
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        models: [{ slug: model, name: model }],
        usageLimits: {
          checkedAt: "2026-12-19T11:55:00.000Z",
          windows: [{ label: "Weekly", usedPercent, resetsAt: "2026-12-20T00:00:00.000Z" }],
        },
      }) as unknown as ServerProvider;

    const neonSelection = {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "medium" }],
    };
    const providers = [
      makeProvider("antigravity", "antigravity", "gemini-4-neon", 97),
      makeProvider("antigravity_2", "antigravity", "gemini-4-neon", 31),
      makeProvider("codex_cto", "codex", "gpt-6.2-sol", 10),
    ];
    assert.deepEqual(selectAvailableSiblingSelection(providers, neonSelection, now), {
      ...neonSelection,
      instanceId: ProviderInstanceId.make("antigravity_2"),
    });
    // Keeps preferred when below 95%.
    const healthyProviders = [
      makeProvider("antigravity", "antigravity", "gemini-4-neon", 80),
      makeProvider("antigravity_2", "antigravity", "gemini-4-neon", 10),
    ];
    assert.deepEqual(
      selectAvailableSiblingSelection(healthyProviders, neonSelection, now),
      neonSelection,
    );
    // Never switches drivers when all same-driver siblings are >= 95%.
    const allExhausted = [
      makeProvider("antigravity", "antigravity", "gemini-4-neon", 97),
      makeProvider("antigravity_2", "antigravity", "gemini-4-neon", 95),
      makeProvider("codex_cto", "codex", "gpt-6.2-sol", 10),
    ];
    assert.deepEqual(
      selectAvailableSiblingSelection(allExhausted, neonSelection, now),
      neonSelection,
    );
  });

  it.effect.each(["provider_error", "usage_limit"] as const)(
    "holds a queued message after a %s failure until resumed or reset passes",
    (failureClass) => {
      const story = Story.make({ name: `queue-hold-${failureClass}` });
      const t1 = Thread.ref(`queue-hold-${failureClass}`);
      return story(
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "queued")),
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Provider failed",
            class: failureClass,
            code: "provider_failed",
            ...(failureClass === "usage_limit" ? { resetInMs: 60 * 60_000 } : {}),
          }),
        ),
        ...(failureClass === "provider_error"
          ? [
              Story.runs(t1, ["failed", "queued:held"]),
              Story.when(Thread.resumeQueue(t1)),
              Story.turnStarts(t1, "queued"),
              Story.emit(Provider.turnCompleted(t1)),
              Story.runs(t1, ["failed", "completed"]),
            ]
          : [
              Story.resumeQueuedRuns(),
              Story.runs(t1, ["failed", "queued"]),
              Story.projection(t1, (p) => {
                assert.isFalse(p.turnItems.some((item) => item.runId === p.runs[1]?.id));
              }),
              Story.when(Thread.resumeQueue(t1)),
              Story.rejected("OrchestratorDispatchError", /Continue the limited thread/),
              Story.runs(t1, ["failed", "queued"]),
            ]),
      );
    },
  );

  it.effect("releases held agent messages once a later run completes, not the user's", () => {
    const story = Story.make({ name: "queue-release-held-agent" });
    const t1 = Thread.ref("held-agent");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(
        Thread.queue(t1, "agent-issue", { createdBy: "agent", creationSource: "server" }),
        Thread.queue(t1, "user-follow-up"),
      ),
      Story.emit(Provider.turnFailed(t1, { message: "transient 502" })),
      Story.runs(t1, ["failed", "queued:held", "queued:held"]),

      // A new turn completing releases the held agent message while leaving the user's held.
      Story.when(Thread.send(t1, "tick", { createdBy: "agent", creationSource: "server" })),
      Story.turnStarts(t1, "tick"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "agent-issue"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["failed", "queued:held", "completed", "completed"]),
    );
  });

  it.effect.each(["the reset passes", "the user resumes"] as const)(
    "holds a limited provider's queue through another provider's turn until %s",
    (release) => {
      const story = Story.make({
        name: `queue-limit-switch-${release}`,
        defaultModel: codexModel,
        providers: {
          codex: { driver: "codex" },
          codex_alt: { driver: "codex" },
        },
      });
      const t1 = Thread.ref(`limit-switch-${release}`);
      return story(
        Story.when(Thread.create(t1, { modelSelection: codexModel })),
        Story.when(Thread.send(t1, "limited")),
        Story.turnStarts(t1, "limited"),
        Story.when(Thread.queue(t1, "queued-codex", { modelSelection: codexModel })),
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Usage limit reached",
            class: "usage_limit",
            code: "usage_limit",
            resetInMs: 60 * 60_000,
          }),
        ),

        // A turn on another provider unloads codex and completes while codex remains limited.
        Story.when(Thread.send(t1, "alt-turn", { modelSelection: altModel })),
        Story.call(story.providers.codex.unloadThread, { threadId: t1 }),
        Story.succeed(story.providers.codex.unloadThread),
        Story.call(story.providers.codex_alt.startTurn, { threadId: t1, text: /alt-turn/ }),
        Story.succeed(story.providers.codex_alt.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.resumeQueuedRuns(),
        Story.runs(t1, ["failed", "queued", "completed"]),

        ...(release === "the reset passes"
          ? [Story.advance("61 minutes"), Story.resumeQueuedRuns()]
          : [
              Story.when(Thread.resumeQueue(t1)),
              Story.call(story.providers.codex_alt.unloadThread, { threadId: t1 }),
              Story.succeed(story.providers.codex_alt.unloadThread),
            ]),
        Story.call(story.providers.codex.startTurn, { threadId: t1, text: /queued-codex/ }),
        Story.succeed(story.providers.codex.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["failed", "completed", "completed"]),
      );
    },
  );

  it.effect(
    "starts queued agent and scheduled deliveries on a model selection set while they waited",
    () => {
      const picked = { ...codexModel, model: "gpt-5.5" };
      const story = Story.make({
        name: "queue-later-model-pick",
        defaultModel: codexModel,
        providers: {
          codex: { driver: "codex" },
          codex_alt: { driver: "codex" },
        },
      });
      const t1 = Thread.ref("later-pick-agent");
      const t2 = Thread.ref("later-pick-scheduled");
      return story(
        // Agent message with no explicit model inherits the selection picked while waiting.
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "agent msg", { createdBy: "agent", creationSource: "mcp" })),
        Story.when(Thread.setModel(t1, picked)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.call(story.providers.codex.applyModelSelection, { threadId: t1 }),
        Story.succeed(story.providers.codex.applyModelSelection),
        Story.call(story.providers.codex.startTurn, { threadId: t1, text: /agent msg/ }),
        Story.succeed(story.providers.codex.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.projection(t1, (p) => {
          assert.deepEqual(p.runs[1]?.modelSelection, picked);
          assert.deepEqual(p.thread.modelSelection, picked);
        }),

        // Scheduled task delivery follows a provider/model change made while the queue was held.
        Story.runningTurn(t2, "busy"),
        Story.when(
          Thread.queue(t2, "scheduled prompt", {
            scheduledTaskId: ScheduledTaskId.make("task:later-pick"),
          }),
        ),
        Story.when(Thread.stop(t2)),
        Story.call(story.providers.codex.interruptTurn, { threadId: t2 }),
        Story.succeed(story.providers.codex.interruptTurn),
        Story.emit(Provider.turnInterrupted(t2)),
        Story.when(Thread.setModel(t2, altModel)),
        Story.when(Thread.resumeQueue(t2)),
        Story.call(story.providers.codex.unloadThread, { threadId: t2 }),
        Story.succeed(story.providers.codex.unloadThread),
        Story.call(story.providers.codex_alt.startTurn, {
          threadId: t2,
          text: /scheduled prompt/,
        }),
        Story.succeed(story.providers.codex_alt.startTurn),
        Story.emit(Provider.turnRunning(t2)),
        Story.emit(Provider.turnCompleted(t2)),
        Story.projection(t2, (p) => {
          assert.deepEqual(p.runs[1]?.modelSelection, altModel);
          assert.equal(p.thread.providerInstanceId, altModel.instanceId);
        }),
      );
    },
  );

  it.effect("places held queued messages after a continuation that started first", () => {
    const story = Story.make({ name: "queue-continuation-order" });
    const t1 = Thread.ref("continuation-order");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "first-queued"), Thread.queue(t1, "second-queued")),
      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1)),
      Story.runs(t1, ["interrupted", "queued:held", "queued:held"]),

      Story.when(Thread.send(t1, "continue")),
      Story.turnStarts(t1, "continue"),
      Story.when(Thread.resumeQueue(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "first-queued"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "second-queued"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.projection(t1, (p) => {
        const texts = p.runs.map(
          (run) => p.messages.find((msg) => msg.id === run.userMessageId)?.text,
        );
        assert.deepEqual(texts, ["active", "continue", "first-queued", "second-queued"]);
        const ordinals = p.runs.map((run) => run.ordinal);
        assert.deepEqual(
          ordinals,
          ordinals.toSorted((a, b) => a - b),
        );
      }),
    );
  });

  it.effect(
    "rejects moving a queued message ahead of a wake notification and starts wakes behind a failure",
    () => {
      const story = Story.make({ name: "queue-wake-ordering" });
      const t1 = Thread.ref("wake-ordering");
      return story(
        Story.runningTurn(t1, "active"),
        Story.when(
          Thread.queue(t1, "provider-wake", {
            createdBy: "agent",
            creationSource: "provider",
            notification: {
              source: { kind: "background_task" },
              outcome: "updated",
              summary: "Background activity updated",
            },
          }),
          Thread.queue(t1, "queued-user"),
        ),
        // Wake notifications stay ahead of user-queued messages.
        Story.when(Thread.reorderQueued(t1, 1, 0)),
        Story.rejected("OrchestratorDispatchError", /cannot be reordered ahead/),

        // When the active run fails, the provider wake still starts while the user's message is held.
        Story.emit(Provider.turnFailed(t1, { message: "HTTP 502" })),
        Story.turnStarts(t1, "provider-wake"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["failed", "completed", "queued:held"]),
      );
    },
  );

  it.effect("edits, re-targets provider/model, and removes queued runs", () => {
    const story = Story.make({
      name: "queue-edit-remove",
      defaultModel: claudeModel,
      providers: {
        claude: { driver: "claudeAgent" },
        codex: { driver: "codex" },
        codex_alt: { driver: "codex" },
      },
    });
    const t1 = Thread.ref("queue-edit");
    const editedSelection = {
      ...altModel,
      options: [
        { id: "reasoningEffort", value: "medium" },
        { id: "fastMode", value: true },
      ],
    };
    return story(
      Story.when(Thread.create(t1, { modelSelection: claudeModel })),
      Story.when(Thread.send(t1, "active")),
      Story.call(story.providers.claude.startTurn, { threadId: t1, text: "active" }),
      Story.succeed(story.providers.claude.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.when(
        Thread.queue(t1, "original", { modelSelection: codexModel }),
        Thread.queue(t1, "to-remove", { modelSelection: codexModel }),
      ),

      Story.when(
        Thread.editQueued(t1, 0, {
          text: "edited prompt",
          modelSelection: editedSelection,
        }),
      ),
      Story.when(Thread.cancelQueued(t1, 1)),
      Story.projection(t1, (p) => {
        const edited = p.runs[1]!;
        const cancelled = p.runs[2]!;
        assert.deepEqual(edited.modelSelection, editedSelection);
        assert.equal(cancelled.status, "cancelled");
        assert.isFalse(
          p.visibleTurnItems.some(
            (row) => row.item.type === "user_message" && row.item.runId === cancelled.id,
          ),
        );
      }),

      Story.emit(Provider.turnCompleted(t1)),
      Story.call(story.providers.claude.unloadThread, { threadId: t1 }),
      Story.succeed(story.providers.claude.unloadThread),
      Story.call(story.providers.codex_alt.startTurn, {
        threadId: t1,
        text: /edited prompt/,
      }),
      Story.succeed(story.providers.codex_alt.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed", "cancelled"]),
    );
  });
});
