// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off - goldens are hashed byte for byte as Tracker reads them.

// Tracker -> T3 -> Tracker contract on real producers: decodes Tracker's golden digest
// (contracts/tracker, copied from eriqueo/tracker contracts/t3) and captures T3's direct
// answer-batch request. UPDATE_GOLDENS=1 rewrites digest-submit.json.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import { assert, it } from "@effect/vitest";
import {
  CommandId,
  OrchestrationV2Command,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/http";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as TrackerHub from "../tracker/TrackerHub.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const goldens = new URL("./contracts/tracker/", import.meta.url);
const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("A digest never opens a provider session"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const requests: Array<{ method: string; path: string; body: unknown }> = [];
const hubUrl = "http://tracker.test";
const trackerHubLayer = TrackerHub.layerWithHubUrl(hubUrl).pipe(
  Layer.provide(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        if (request.body._tag !== "Uint8Array") return Effect.die("Expected JSON body");
        const body = JSON.parse(new TextDecoder().decode(request.body.body));
        requests.push({ method: request.method, path: request.url.slice(hubUrl.length), body });
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({
              results: body.answers.map(() => ({ ok: true })),
            }),
          ),
        );
      }),
    ),
  ),
);
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "decision-digest-contract" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false, trackerHubLayer },
  ),
);
const decodeCommand = Schema.decodeUnknownSync(OrchestrationV2Command);

it.effect("sends the real digest's answers to Tracker without a chat message or run", () =>
  Effect.gen(function* () {
    const digestBytes = NodeFS.readFileSync(new URL("decision-digest.json", goldens));
    const envelope = JSON.parse(digestBytes.toString("utf8"));
    assert.equal(envelope.kind, "decisionDigest");
    assert.equal(envelope.schemaVersion, 1);
    const threadId = ThreadId.make(envelope.threadId);
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-orchestrator"),
      threadId,
      projectId: ProjectId.make("project:contract"),
      title: "Orchestrator",
      modelSelection: { instanceId, model: "gpt-5.1-codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    // The command tracker's t3.py sends (upsert_decision_digest), through T3's own decoder.
    const commandId = `pulse:${envelope.id}:${envelope.attempt}`;
    const upsert = decodeCommand({
      type: "thread.decisionDigest.upsert",
      commandId,
      threadId: envelope.threadId,
      createdAt: envelope.digest.generatedAt,
      digest: envelope.digest,
    });
    yield* orchestrator.dispatch(upsert);

    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const card = (yield* projections.getThreadProjection(threadId)).turnItems.find(
      (item): item is Extract<OrchestrationV2TurnItem, { type: "decision_digest" }> =>
        item.type === "decision_digest",
    );
    assert.isDefined(card);
    assert.equal(card!.digest.generation, envelope.digest.generation);
    assert.equal(card!.digest.decisions.length, envelope.digest.decisions.length);

    yield* orchestrator.dispatch(
      decodeCommand({
        type: "thread.decisionDigest.submit",
        commandId: "contract-submit",
        threadId: envelope.threadId,
        itemId: card!.id,
        answers: [
          { key: "alpha/choose", optionId: "ship", comment: "Go." },
          { key: "alpha/plain", optionId: "approved" },
          { key: "alpha/name", comment: "Quill" },
        ],
        waitActions: [],
        projectActions: [],
      }),
    );
    const projection = yield* projections.getThreadProjection(threadId);
    assert.lengthOf(projection.messages, 0);
    assert.lengthOf(projection.runs, 0);
    assert.lengthOf(requests, 1);
    assert.equal(requests[0]!.method, "POST");
    assert.equal(requests[0]!.path, "/api/v1/answers/batch");
    const produced = {
      producer: {
        repo: "t3code",
        test: "apps/server/src/orchestration-v2/DecisionDigest.contract.test.ts",
      },
      digestSha256: NodeCrypto.createHash("sha256").update(digestBytes).digest("hex"),
      request: requests[0],
    };
    const text = `${JSON.stringify(produced, null, 2)}\n`;
    const golden = new URL("digest-submit.json", goldens);
    if (process.env.UPDATE_GOLDENS) {
      NodeFS.writeFileSync(golden, text);
      return;
    }
    assert.equal(
      NodeFS.readFileSync(golden, "utf8"),
      text,
      "T3's batch changed; regenerate with UPDATE_GOLDENS=1 and copy it to Tracker's contracts/t3/",
    );
  }).pipe(Effect.provide(layerTest)),
);
