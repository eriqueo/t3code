import type {
  ModelSelection,
  OrchestrationV2ConversationMessage,
  ServerProvider,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { localHostName, readTrackerCallerKey, trackerBaseUrl } from "./trackerCaller.ts";

// These are the shared account IDs in the managed deployment's provider catalog.
// Two hosts with the same configured instance use one account. A new alias needs
// the same account mapping before it participates in automatic admission.
const accounts: ReadonlyMap<string, string> = new Map([
  ["codex", "hwc-codex"],
  ["codex_cto", "cto-codex"],
  ["claudeAgent", "hwc-claude"],
  ["antigravity", "hwc-antigravity"],
  ["antigravity_2", "cto-antigravity"],
  ["antigravity_datax", "datax-antigravity"],
]);

export const isAutomaticStart = (message: OrchestrationV2ConversationMessage): boolean => {
  if (message.systemWake === true) return true;
  if (message.scheduledTaskId === undefined) return false;
  // ScheduledTaskService's manual Run Now uses the same scheduledTaskId with
  // a manual fire-key suffix. The schedule and webhook fires remain automatic.
  const prefix = `scheduled-task-message:${message.scheduledTaskId}:`;
  return !(message.id.startsWith(prefix) && /^\d+:manual$/.test(message.id.slice(prefix.length)));
};

const replySchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    kind: Schema.Literals(["available", "reserved", "already-reserved"]),
    observedAtMs: Schema.Number,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    kind: Schema.Literal("deferred"),
    reason: Schema.Literals([
      "reading-stale",
      "reading-spent",
      "reading-window-ended",
      "account-headroom-low",
      "project-inactive",
      "owner-changed",
      "execution-stopped",
    ]),
  }),
]);

type Reading = {
  readonly observedAt: string;
  readonly usedPercent: number;
  readonly resetsAt: string | null;
};
const accountReading = (
  provider: ServerProvider | undefined,
  model: string,
  now: number,
): Reading | undefined => {
  const usage = provider?.usageLimits;
  if (
    !provider?.enabled ||
    !provider.installed ||
    provider.status === "error" ||
    provider.status === "disabled" ||
    provider.auth.status === "unauthenticated" ||
    !usage ||
    usage.unavailable ||
    usage.needsUsageAccess ||
    usage.zeroSpendCap
  )
    return undefined;
  const age = now - Date.parse(usage.checkedAt);
  if (!(age >= 0 && age < 30 * 60_000)) return undefined;
  const windows = usage.windows.filter(
    (window) => !window.modelIds || window.modelIds.includes(model),
  );
  if (!windows.length) return undefined;
  let usedPercent = 0;
  let resetsAt: string | null = null;
  for (const window of windows) {
    if (!(window.usedPercent >= 0 && window.usedPercent <= 100)) return undefined;
    usedPercent = Math.max(usedPercent, window.usedPercent);
    if (window.resetsAt) {
      if (!(Date.parse(window.resetsAt) > now)) return undefined;
      if (resetsAt === null || Date.parse(window.resetsAt) < Date.parse(resetsAt)) {
        resetsAt = window.resetsAt;
      }
    }
  }
  return { observedAt: usage.checkedAt, usedPercent, resetsAt };
};

type Start = {
  readonly attemptId: string;
  readonly threadId?: string;
  readonly executionId?: string;
  readonly checkOnly?: boolean;
  readonly skipRefresh?: boolean;
  readonly selection: ModelSelection;
};
type Admission =
  | { readonly kind: "allow" }
  | { readonly kind: "hold" | "reconcile"; readonly reason: string };

export class AutomaticStartAdmission extends Context.Reference<
  (start: Start) => Effect.Effect<Admission>
>("t3/tracker/AutomaticStartAdmission", {
  defaultValue: () => () => Effect.succeed({ kind: "allow" }),
}) {}

export const layer = Layer.effect(
  AutomaticStartAdmission,
  Effect.gen(function* () {
    const managed = yield* Config.option(Config.String("T3CODE_RELEASE_DRIVER"));
    const registry = yield* ProviderRegistry;
    const http = yield* HttpClient.HttpClient;
    const host = localHostName();
    // The Work hub authenticates local peers on loopback. Remote T3 servers
    // use the same direct hub URL as the rest of their Tracker clients.
    const base = host === "hwc-work" ? "http://127.0.0.1:8765" : trackerBaseUrl();

    return Effect.fn("AutomaticStartAdmission.reserve")(function* ({
      attemptId,
      threadId,
      executionId,
      checkOnly = false,
      skipRefresh = false,
      selection,
    }: Start) {
      if (Option.isNone(managed)) return { kind: "allow" } satisfies Admission;
      const accountId = accounts.get(selection.instanceId);
      if (accountId === undefined) {
        return { kind: "hold", reason: "automatic-start-account-unmapped" } satisfies Admission;
      }
      const key = readTrackerCallerKey();
      if (!key)
        return { kind: "hold", reason: "automatic-start-caller-key-missing" } satisfies Admission;
      const read = Effect.gen(function* () {
        const providers = yield* registry.getProviders;
        return accountReading(
          providers.find((provider) => provider.instanceId === selection.instanceId),
          selection.model,
          yield* Clock.currentTimeMillis,
        );
      });
      const reserve = (reading: Reading) =>
        HttpClientRequest.post(`${base}/api/v1/automatic-starts/reserve`).pipe(
          HttpClientRequest.setHeaders({
            "content-type": "application/json",
            "x-tracker-engine": "t3",
            "x-tracker-host": host,
            "x-hwc-caller-key": key,
          }),
          HttpClientRequest.bodyJsonUnsafe({
            schemaVersion: 1,
            attemptId,
            accountId,
            ...(threadId !== undefined && executionId !== undefined
              ? { threadId, executionId }
              : {}),
            checkOnly,
            ...reading,
          }),
          http.execute,
          Effect.mapError(() => "automatic-start-hub-unavailable"),
          Effect.flatMap((response) =>
            response.status === 200
              ? HttpClientResponse.schemaBodyJson(replySchema)(response).pipe(
                  Effect.mapError(() => "automatic-start-invalid-hub-reply"),
                )
              : Effect.fail(`automatic-start-hub-http-${response.status}`),
          ),
          Effect.timeoutOrElse({
            duration: "5 seconds",
            orElse: () => Effect.fail("automatic-start-hub-timeout"),
          }),
          Effect.result,
        );
      let reading = yield* read;
      let response = reading && (yield* reserve(reading));
      if (
        !skipRefresh &&
        (!response || (response._tag === "Success" && response.success.kind === "deferred"))
      ) {
        // Normal provider refresh is single-flight and can retain a cached
        // observation. Only ask Tracker again if the provider returned a new reading.
        yield* registry
          .refreshUsageLimits()
          .pipe(Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.void }));
        const refreshed = yield* read;
        if (refreshed && refreshed.observedAt !== reading?.observedAt) {
          reading = refreshed;
          response = yield* reserve(reading);
        }
      }
      if (!response) return { kind: "hold", reason: "reading-stale" } satisfies Admission;
      if (response._tag === "Failure")
        return { kind: "hold", reason: response.failure } satisfies Admission;
      if (response.success.kind === (checkOnly ? "available" : "reserved")) {
        return { kind: "allow" } satisfies Admission;
      }
      if (response.success.kind === "deferred") {
        return { kind: "hold", reason: response.success.reason } satisfies Admission;
      }
      return { kind: "reconcile", reason: "automatic-start-already-reserved" } satisfies Admission;
    });
  }),
);
