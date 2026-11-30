import type {
  ServerProviderModel,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";

import { withoutAntigravityEnvironment } from "./antigravityAuthSupport.ts";

const AntigravityUsageGroup = Schema.Struct({
  name: Schema.String,
  /** "Models within this group: Gemini 4 Neon, Orchestrator (Neon), ..." */
  description: Schema.optional(Schema.String),
  buckets: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      window: Schema.String,
      remaining_fraction: Schema.Number,
      reset_time: Schema.optional(Schema.String),
    }),
  ),
});
export type AntigravityUsageGroup = typeof AntigravityUsageGroup.Type;

/** `agy -p /usage --output-format json`, available since agy 1.1.11. */
const AntigravityUsageOutput = Schema.Struct({
  status: Schema.String,
  command: Schema.optional(
    Schema.Struct({
      name: Schema.String,
      data: Schema.Struct({ groups: Schema.Array(AntigravityUsageGroup) }),
    }),
  ),
});
const decodeUsageOutput = Schema.decodeEffect(Schema.fromJsonString(AntigravityUsageOutput));

const WINDOWS: Record<string, Pick<ServerProviderUsageWindow, "kind" | "windowDurationMins">> = {
  "5h": { kind: "session", windowDurationMins: 5 * 60 },
  weekly: { kind: "weekly", windowDurationMins: 7 * 24 * 60 },
};

/** Model slugs whose names the group lists; a listed name also covers its effort variants. */
function groupModelIds(
  group: AntigravityUsageGroup,
  models: ReadonlyArray<Pick<ServerProviderModel, "slug" | "name">>,
): ReadonlyArray<string> {
  const listed = (group.description?.split(":").slice(1).join(":") ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  return models
    .filter((model) =>
      listed.some((name) => model.name === name || model.name.startsWith(`${name} (`)),
    )
    .map((model) => model.slug);
}

export function antigravityUsageToLimits(
  groups: ReadonlyArray<AntigravityUsageGroup>,
  models: ReadonlyArray<Pick<ServerProviderModel, "slug" | "name">>,
  checkedAt: string,
): ServerProviderUsageLimits {
  const windows = groups.flatMap((group) => {
    const groupLabel = group.name.replace(/\s+models$/i, "").trim() || group.name;
    // Scope every bar so an exhausted Gemini quota never blocks the Claude models, or the reverse.
    const modelIds = groupModelIds(group, models);
    return group.buckets.map((bucket): ServerProviderUsageWindow => {
      const shape = WINDOWS[bucket.window] ?? { kind: "other" as const };
      const reset = Option.filter(
        DateTime.make(bucket.reset_time ?? ""),
        // An unused bucket reports the Unix epoch.
        (value) => DateTime.toEpochMillis(value) > 0,
      );
      const windowLabel =
        shape.kind === "session" ? "Session" : shape.kind === "weekly" ? "Weekly" : bucket.window;
      return {
        id: bucket.id,
        kind: shape.kind,
        label: `${windowLabel} · ${groupLabel}`,
        modelIds,
        usedPercent: clampPercent((1 - bucket.remaining_fraction) * 100),
        ...(Option.isSome(reset) ? { resetsAt: DateTime.formatIso(reset.value) } : {}),
        ...(shape.windowDurationMins ? { windowDurationMins: shape.windowDurationMins } : {}),
      };
    });
  });
  return makeUsageLimits({ checkedAt, windows });
}

/**
 * Runs agy's own quota report against a throwaway home that holds only a copy of T3's sign-in.
 * Forcing file token storage keeps agy off the OS keyring, which can hold another account, and the
 * copy keeps any token refresh away from the profile T3's sessions use.
 */
export const readAntigravityUsageLimits = Effect.fn("readAntigravityUsageLimits")(function* <
  E,
>(input: {
  readonly executablePath: Effect.Effect<string, E>;
  readonly tokenPath: string;
  readonly tempDirectory: string;
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly models: ReadonlyArray<Pick<ServerProviderModel, "slug" | "name">>;
}) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.gen(function* () {
    const executablePath = yield* input.executablePath;
    yield* fs.makeDirectory(input.tempDirectory, { recursive: true });
    const home = yield* fs.makeTempDirectoryScoped({
      directory: input.tempDirectory,
      prefix: "usage-",
    });
    const appData = path.join(home, ".gemini", "antigravity-cli");
    yield* fs.makeDirectory(appData, { recursive: true });
    yield* fs.copyFile(input.tokenPath, path.join(appData, "antigravity-oauth-token"));
    const child = yield* spawner.spawn(
      ChildProcess.make(executablePath, ["-p", "/usage", "--output-format", "json"], {
        cwd: home,
        env: {
          ...withoutAntigravityEnvironment(input.baseEnv),
          HOME: home,
          USERPROFILE: home,
          TMPDIR: home,
          TEMP: home,
          TMP: home,
          SSH_CONNECTION: input.baseEnv.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
          AGY_CLI_DISABLE_AUTO_UPDATE: "true",
          // An expired sign-in must fail, not open a Google page.
          BROWSER: "false",
        },
        extendEnv: false,
        shell: false,
        stdin: "ignore",
        stderr: "ignore",
      }),
    );
    const [stdout] = yield* Effect.all(
      [collectUint8StreamText({ stream: child.stdout, maxBytes: 256 * 1024 }), child.exitCode],
      { concurrency: "unbounded" },
    );
    const output = yield* decodeUsageOutput(stdout.text);
    if (output.status !== "SUCCESS" || output.command?.name !== "usage") {
      return yield* Effect.fail("agy /usage did not succeed");
    }
    return antigravityUsageToLimits(output.command.data.groups, input.models, checkedAt);
  }).pipe(
    Effect.scoped,
    // A signed-out token makes agy wait about a minute for a pasted code.
    Effect.timeout("30 seconds"),
    Effect.orElseSucceed(() =>
      makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Antigravity could not read usage limits.",
      }),
    ),
  );
});
