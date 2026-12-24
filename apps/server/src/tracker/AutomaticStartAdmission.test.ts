import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";
import { ProviderRegistry, layerEmpty } from "../provider/ProviderRegistry.ts";
import { AutomaticStartAdmission, layer } from "./AutomaticStartAdmission.ts";

it.effect(
  "a slow refresh survives the admission wait and is shared by starts on the same account",
  () =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("antigravity_2");
      let observed = "1970-01-01T00:00:00.000Z";
      const reads: unknown[] = [];
      const started = yield* Deferred.make<void>();
      let calls = 0;
      const registry = Layer.effect(
        ProviderRegistry,
        Effect.map(ProviderRegistry, (base) =>
          ProviderRegistry.of({
            ...base,
            getProviders: Effect.sync(() => [
              {
                instanceId,
                enabled: true,
                installed: true,
                status: "ready",
                auth: { status: "authenticated" },
                usageLimits: { checkedAt: observed, windows: [{ usedPercent: 3 }] },
              } as unknown as ServerProvider,
            ]),
            refreshUsageLimits: (id, options) =>
              Effect.gen(function* () {
                reads.push([id, options]);
                yield* Deferred.succeed(started, undefined);
                yield* Effect.sleep("8 seconds");
                observed = "1970-01-01T00:00:08.000Z";
              }),
          }),
        ),
      ).pipe(Layer.provide(layerEmpty));
      const client = HttpClient.make((request) =>
        Effect.sync(() => {
          calls++;
          const result = observed.endsWith("08.000Z")
            ? { kind: "reserved", observedAtMs: 8000 }
            : { kind: "deferred", reason: "reading-spent" };
          return HttpClientResponse.fromWeb(
            request,
            Response.json({ schemaVersion: 1, ...result }),
          );
        }),
      );
      const live = layer.pipe(
        Layer.provide(registry),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(
          ConfigProvider.layer(ConfigProvider.fromUnknown({ T3CODE_RELEASE_DRIVER: "test" })),
        ),
      );
      vi.stubEnv("TRACKER_V2_CALLER_KEY", "fixture");
      yield* Effect.gen(function* () {
        const reserve = yield* AutomaticStartAdmission;
        const attempt = (attemptId: string) =>
          reserve({
            attemptId,
            threadId: "thread",
            executionId: attemptId,
            selection: { instanceId, model: "fixture" },
          });
        const pending = yield* Effect.all([attempt("one"), attempt("two")], {
          concurrency: "unbounded",
        }).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(started);
        yield* TestClock.adjust("6 seconds");
        const held = yield* Fiber.join(pending);
        assert.deepStrictEqual(
          held.map((x) => x.kind),
          ["hold", "hold"],
        );
        assert.strictEqual(calls, 2);
        yield* TestClock.adjust("4 seconds");
        assert.deepStrictEqual(yield* attempt("one"), { kind: "allow" });
        assert.deepStrictEqual(reads, [[instanceId, { spent: true }]]);
        assert.strictEqual(calls, 3);
      }).pipe(Effect.provide(live), Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
    }),
);
