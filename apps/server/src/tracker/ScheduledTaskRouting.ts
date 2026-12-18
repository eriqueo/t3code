import {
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
import { ScheduledTaskRoute, type RouteRequest } from "../scheduledTasks/ScheduledTaskRoute.ts";
import { ServerSettingsService } from "../serverSettings.ts";

// Managed HWC schedules have the same subscription boundary as Tracker wakes.
const routes = [
  {
    driver: "codex",
    instances: ["codex", "codex_cto"],
    model: "gpt-6.2-sol",
    effort: "reasoningEffort",
  },
  {
    driver: "antigravity",
    instances: ["antigravity", "antigravity_2"],
    model: "gemini-4-carbon",
    effort: "thought_level",
  },
  {
    driver: "antigravity",
    instances: ["antigravity", "antigravity_2"],
    model: "gemini-4-hydrogen",
    effort: null,
  },
];

export function scheduledRoute(
  providers: readonly ServerProvider[],
  now: number,
): ModelSelection | undefined {
  let best: { selection: ModelSelection; used: number } | undefined;
  for (const { driver, instances, model, effort } of routes) {
    for (const provider of providers) {
      const limits = provider.usageLimits;
      if (
        provider.driver !== driver ||
        !instances.includes(provider.instanceId) ||
        !provider.enabled ||
        !provider.installed ||
        provider.status === "error" ||
        provider.status === "disabled" ||
        provider.auth.status === "unauthenticated" ||
        !provider.models.some((candidate) => candidate.slug === model) ||
        !limits ||
        limits.unavailable ||
        limits.needsUsageAccess ||
        limits.zeroSpendCap
      )
        continue;
      const age = now - Date.parse(limits.checkedAt);
      if (!(age >= -60_000 && age < 30 * 60_000)) continue;
      const windows = limits.windows.filter(
        (w) => w.modelIds === undefined || w.modelIds.includes(model),
      );
      if (
        !windows.length ||
        windows.some((w) => w.resetsAt !== undefined && !(Date.parse(w.resetsAt) > now))
      )
        continue;
      const used = Math.max(...windows.map((w) => w.usedPercent));
      if (!(used < 95) || (best && used >= best.used)) continue;
      best = {
        used,
        selection: {
          instanceId: provider.instanceId,
          model,
          ...(effort === null ? {} : { options: [{ id: effort, value: "high" }] }),
        },
      };
    }
  }
  return best?.selection;
}

export const layer = Layer.effect(
  ScheduledTaskRoute,
  Effect.gen(function* () {
    const managed = yield* Config.option(Config.String("T3CODE_RELEASE_DRIVER"));
    const registry = yield* ProviderRegistry;
    const settings = yield* ServerSettingsService;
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
        return scheduledRoute(
          providers.filter(
            (provider) =>
              !task.limited?.(provider.instanceId) &&
              resolveProjectProviderInstanceEnabled(prefs, task.projectId, provider.instanceId) &&
              (!provider.supportedRuntimeModes?.length ||
                provider.supportedRuntimeModes.includes(task.runtimeMode)),
          ),
          yield* Clock.currentTimeMillis,
        );
      });
      const selection = yield* choose;
      if (selection) return selection;
      yield* registry.refreshUsageLimits();
      const refreshed = yield* choose;
      if (refreshed) return refreshed;
      return yield* new ScheduledTaskError({
        message: "No eligible Codex or Gemini subscription has fresh headroom.",
      });
    });
  }),
);
