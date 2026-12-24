// oxlint-disable-next-line effecttsgo/node-builtin-import -- deterministic synchronous attempt-id hash for Tracker's 256-byte limit
import * as NodeCrypto from "node:crypto";
import {
  resolveProjectProviderInstanceEnabled,
  type ModelSelection,
  type OrchestrationV2ConversationMessage,
  type ProjectId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { localHostName, readTrackerCallerKey, trackerBaseUrl } from "./trackerCaller.ts";

const AUTOMATIC_START_USED_LIMIT_PERCENT = 95;
const TRACKER_ATTEMPT_ID_MAX = 256;
const TRACKER_ID_PATTERN = /^[A-Za-z0-9\-_:.%]+$/;

export const normalizeAttemptId = (attemptId: string): string =>
  attemptId.length >= 1 &&
  attemptId.length <= TRACKER_ATTEMPT_ID_MAX &&
  TRACKER_ID_PATTERN.test(attemptId)
    ? attemptId
    : `sha256:${NodeCrypto.createHash("sha256").update(attemptId).digest("hex")}`;

// These are the shared account IDs in the managed deployment's provider catalog.
// Two hosts with the same configured instance use one account. A new alias needs
// the same account mapping before it participates in automatic admission.
const accounts: ReadonlyMap<string, string> = new Map([
  ["codex", "hwc-codex"],
  ["codex_cto", "cto-codex"],
  ["claudeAgent", "hwc-claude"],
  ["antigravity", "hwc-antigravity"],
  ["antigravity_2", "cto-antigravity"],
  ["antigravity_antigravity_cto", "cto-antigravity"],
  ["antigravity_datax", "datax-antigravity"],
]);

/** Leads the command and message ids of a wake that carries an answer to an agent's ask. */
export const ASK_ANSWER_WAKE_PREFIX = "tracker-wake:";
export const WORK_INBOX_WAKE_PREFIX = "tracker-inbox:";

export const isAutomaticStart = (
  message: Pick<OrchestrationV2ConversationMessage, "id" | "systemWake" | "scheduledTaskId">,
): boolean => {
  if (message.systemWake === true) return true;
  if (message.scheduledTaskId === undefined) return false;
  // ScheduledTaskService's manual Run Now uses the same scheduledTaskId with
  // a manual fire-key suffix. The schedule and webhook fires remain automatic.
  const prefix = `scheduled-task-message:${message.scheduledTaskId}:`;
  return !(message.id.startsWith(prefix) && /^\d+:manual$/.test(message.id.slice(prefix.length)));
};

// An answered ask carries a person’s reply. Inbox work and scheduled fires are unattended.
export const requiresStartAdmission = (
  message: Pick<
    OrchestrationV2ConversationMessage,
    "id" | "systemWake" | "scheduledTaskId" | "createdBy"
  >,
): boolean =>
  isAutomaticStart(message) &&
  !(message.createdBy === "user" && message.id.startsWith(ASK_ANSWER_WAKE_PREFIX));

// The v2 reserve route retains the original admission payload version.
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

export function selectAvailableSiblingSelection(
  providers: readonly ServerProvider[],
  selection: ModelSelection,
  now: number,
  isEnabled: (instanceId: ModelSelection["instanceId"]) => boolean = () => true,
): ModelSelection {
  if (!accounts.has(selection.instanceId)) return selection;
  const preferred = providers.find((provider) => provider.instanceId === selection.instanceId);
  if (!preferred) return selection;
  const preferredReading = accountReading(preferred, selection.model, now);
  if (!preferredReading || preferredReading.usedPercent < AUTOMATIC_START_USED_LIMIT_PERCENT) {
    return selection;
  }
  let best:
    | { readonly instanceId: ModelSelection["instanceId"]; readonly usedPercent: number }
    | undefined;
  for (const candidate of providers) {
    if (
      candidate.instanceId === selection.instanceId ||
      candidate.driver !== preferred.driver ||
      !accounts.has(candidate.instanceId) ||
      !isEnabled(candidate.instanceId) ||
      !candidate.models.some((model) => model.slug === selection.model)
    ) {
      continue;
    }
    const reading = accountReading(candidate, selection.model, now);
    if (!reading || reading.usedPercent >= AUTOMATIC_START_USED_LIMIT_PERCENT) continue;
    if (best === undefined || reading.usedPercent < best.usedPercent) {
      best = { instanceId: candidate.instanceId, usedPercent: reading.usedPercent };
    }
  }
  return best === undefined ? selection : { ...selection, instanceId: best.instanceId };
}

type SiblingRequest = {
  readonly projectId: ProjectId;
  readonly selection: ModelSelection;
};

export class AutomaticStartSiblingSelection extends Context.Reference<
  (request: SiblingRequest) => Effect.Effect<ModelSelection>
>("t3/tracker/AutomaticStartSiblingSelection", {
  defaultValue:
    () =>
    ({ selection }) =>
      Effect.succeed(selection),
}) {}

export const layerSiblingSelection = Layer.effect(
  AutomaticStartSiblingSelection,
  Effect.gen(function* () {
    const managed = yield* Config.option(Config.String("T3CODE_RELEASE_DRIVER"));
    const registry = yield* ProviderRegistry;
    const serverSettings = yield* ServerSettingsService;

    return Effect.fn("AutomaticStartSiblingSelection.select")(function* ({
      projectId,
      selection,
    }: SiblingRequest) {
      if (Option.isNone(managed)) return selection;
      const providers = yield* registry.getProviders;
      const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
      const now = yield* Clock.currentTimeMillis;
      return selectAvailableSiblingSelection(providers, selection, now, (instanceId) =>
        resolveProjectProviderInstanceEnabled(settings, projectId, instanceId),
      );
    });
  }),
);

type Start = {
  readonly attemptId: string;
  readonly threadId?: string;
  readonly executionId?: string;
  readonly checkOnly?: boolean;
  readonly selection: ModelSelection;
};
export type Admission =
  | { readonly kind: "allow" }
  | {
      readonly kind: "hold" | "reconcile";
      readonly reason: string;
      readonly resetAt?: string | null;
    };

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
    const base = trackerBaseUrl();
    const scope = yield* Effect.scope;
    const active = new Map<string, Deferred.Deferred<void>>();
    // A provider can take longer than the wait for one admission attempt.
    // Let that read finish in the layer's scope and share it with other starts.
    const readSpent = (id: ModelSelection["instanceId"]) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const existing = active.get(id);
          if (existing) return yield* restore(Deferred.await(existing));
          const done = Deferred.makeUnsafe<void>();
          active.set(id, done);
          yield* restore(registry.refreshUsageLimits(id, { spent: true })).pipe(
            Effect.onExit((exit) => {
              active.delete(id);
              return Deferred.done(done, exit);
            }),
            Effect.forkIn(scope),
          );
          yield* restore(Deferred.await(done));
        }),
      );

    return Effect.fn("AutomaticStartAdmission.reserve")(function* ({
      attemptId,
      threadId,
      executionId,
      checkOnly = false,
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
      const normalizedAttemptId = normalizeAttemptId(attemptId);
      const reserve = (reading: Reading) =>
        HttpClientRequest.post(`${base}/api/v2/automatic-starts/reserve`).pipe(
          HttpClientRequest.setHeaders({
            "content-type": "application/json",
            "x-tracker-engine": "t3",
            "x-tracker-host": host,
            "x-hwc-caller-key": key,
          }),
          HttpClientRequest.bodyJsonUnsafe({
            schemaVersion: 1,
            attemptId: normalizedAttemptId,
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
        response?._tag === "Success" &&
        response.success.kind === "deferred" &&
        response.success.reason === "execution-stopped"
      ) {
        return { kind: "hold", reason: "execution-stopped" } satisfies Admission;
      }
      if (!response || (response._tag === "Success" && response.success.kind === "deferred")) {
        // A second host can spend this instance's cached observation.
        // Request another only from this instance and retain its rate limits.
        const spent =
          response?._tag === "Success" &&
          response.success.kind === "deferred" &&
          response.success.reason === "reading-spent";
        yield* (spent ? readSpent(selection.instanceId) : registry.refreshUsageLimits()).pipe(
          Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.void }),
        );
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
        return {
          kind: "hold",
          reason: response.success.reason,
          resetAt: reading?.resetsAt ?? null,
        } satisfies Admission;
      }
      return { kind: "reconcile", reason: "automatic-start-already-reserved" } satisfies Admission;
    });
  }),
);
