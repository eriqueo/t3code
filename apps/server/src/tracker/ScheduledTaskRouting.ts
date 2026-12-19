import {
  isProviderAvailable,
  type ModelSelection,
  ScheduledTaskError,
  type ServerProvider,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import {
  ScheduledTaskDeferredError,
  ScheduledTaskRoute,
  type RouteRequest,
} from "../scheduledTasks/ScheduledTaskRoute.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { AutomaticStartAdmission, accountReading } from "./AutomaticStartAdmission.ts";

// Managed HWC schedules share the exact tier and headroom order used by Tracker wakes.
const routes = [
  {
    tier: 0,
    modelRank: 0,
    driver: "codex",
    instances: ["codex", "codex_cto"],
    model: "gpt-6.2-sol",
    effort: "reasoningEffort",
  },
  {
    tier: 1,
    modelRank: 0,
    driver: "antigravity",
    instances: ["antigravity", "antigravity_2"],
    model: "gemini-4-carbon",
    effort: "thought_level",
  },
  {
    tier: 1,
    modelRank: 1,
    driver: "antigravity",
    instances: ["antigravity", "antigravity_2"],
    model: "gemini-4-hydrogen",
    effort: null,
  },
] as const;

export function scheduledRouteCandidates(
  providers: readonly ServerProvider[],
  now: number,
  preferred?: ModelSelection,
): ModelSelection[] {
  const candidates: Array<{
    preferred: number;
    tier: number;
    modelRank: number;
    used: number;
    instanceOrder: number;
    selection: ModelSelection;
  }> = [];
  for (const { tier, modelRank, driver, instances, model, effort } of routes) {
    for (const provider of providers) {
      if (provider.driver !== driver || !isProviderAvailable(provider)) continue;
      const instanceOrder = instances.findIndex((instance) => instance === provider.instanceId);
      if (instanceOrder === -1) continue;
      const advertisedModel = provider.models.find((candidate) => candidate.slug === model);
      if (!advertisedModel) continue;
      const supportsEffort = advertisedModel.capabilities?.optionDescriptors?.some(
        (option) =>
          option.id === effort &&
          option.type === "select" &&
          option.options.some((choice) => choice.id === "high"),
      );
      if (effort !== null && !supportsEffort) continue;
      const reading = accountReading(provider, model, now);
      if (!reading) continue;
      // The harness receives whole percentages from orchestrator_capabilities.
      const used = Math.round(reading.usedPercent);
      if (used >= 95) continue;
      const isPreferred =
        preferred !== undefined &&
        preferred.instanceId === provider.instanceId &&
        preferred.model === model
          ? 0
          : 1;
      candidates.push({
        preferred: isPreferred,
        tier,
        modelRank,
        used,
        instanceOrder,
        selection: {
          instanceId: provider.instanceId,
          model,
          ...(effort === null ? {} : { options: [{ id: effort, value: "high" }] }),
        },
      });
    }
  }
  candidates.sort(
    (left, right) =>
      left.preferred - right.preferred ||
      left.tier - right.tier ||
      left.modelRank - right.modelRank ||
      left.used - right.used ||
      left.instanceOrder - right.instanceOrder,
  );
  return candidates.map((candidate) => candidate.selection);
}

export function scheduledRoute(
  providers: readonly ServerProvider[],
  now: number,
): ModelSelection | undefined {
  return scheduledRouteCandidates(providers, now)[0];
}

export const layer = Layer.effect(
  ScheduledTaskRoute,
  Effect.gen(function* () {
    const managed = yield* Config.option(Config.String("T3CODE_RELEASE_DRIVER"));
    const registry = yield* ProviderRegistry;
    const settings = yield* ServerSettingsService;
    const reserveAutomaticStart = yield* AutomaticStartAdmission;
    return Effect.fn("ScheduledTaskRouting.route")(function* (task: RouteRequest) {
      if (Option.isNone(managed)) return undefined;
      const prefs = yield* settings.getSettings.pipe(
        Effect.mapError(
          (cause) =>
            new ScheduledTaskError({ message: "Cannot check enabled project providers.", cause }),
        ),
      );
      const choose = Effect.gen(function* () {
        const providers = yield* registry.getProviders;
        const candidates = scheduledRouteCandidates(
          providers.filter(
            (provider) =>
              !task.limited?.(provider.instanceId) &&
              resolveProjectProviderInstanceEnabled(prefs, task.projectId, provider.instanceId) &&
              (!provider.supportedRuntimeModes?.length ||
                provider.supportedRuntimeModes.includes(task.runtimeMode)),
          ),
          yield* Clock.currentTimeMillis,
          task.preferred,
        );
        let reason = "no-eligible-headroom";
        for (const selection of candidates) {
          const admission = yield* reserveAutomaticStart({
            attemptId: `route-probe:${selection.instanceId}:${selection.model}`,
            checkOnly: true,
            skipRefresh: true,
            selection,
          });
          if (admission.kind === "allow") {
            return { selection, reason: null as string | null };
          }
          reason = admission.reason;
        }
        return { selection: undefined, reason };
      });
      const first = yield* choose;
      if (first.selection) return first.selection;
      yield* registry.refreshUsageLimits();
      const refreshed = yield* choose;
      if (refreshed.selection) return refreshed.selection;
      return yield* new ScheduledTaskDeferredError({
        message: "No eligible Codex or Gemini subscription has fresh headroom.",
        reason: refreshed.reason ?? "no-eligible-headroom",
      });
    });
  }),
);
