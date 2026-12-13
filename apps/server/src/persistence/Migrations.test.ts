import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@t3tools/contracts";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";

import { hasPendingMigrations, migrationManifest, runMigrations } from "./Migrations.ts";
import ForkWorkspaceReceipts from "./Migrations/064_ForkWorkspaceReceipts.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const newerMigrationId = Math.max(...migrationManifest.map(([id]) => id)) + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect("bridges the known fork collision without losing receipts and replays safely", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 63 });
      yield* ForkWorkspaceReceipts;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (64, 'ForkWorkspaceReceipts')`;
      yield* sql`INSERT INTO logical_projects VALUES ('logical', 'project', 'Retained project', 1)`;
      yield* sql`INSERT INTO test_runs VALUES ('request', '{}', '/retained/checkout', 1, '{"reservedAt":"2026-11-15"}')`;
      assert.isTrue(yield* hasPendingMigrations());
      const before = yield* sql`SELECT * FROM test_runs`;
      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 64),
      );
      assert.deepStrictEqual(yield* sql`SELECT * FROM test_runs`, before);
      assert.deepStrictEqual(yield* sql`SELECT title FROM logical_projects`, [
        { title: "Retained project" },
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT name, legacy_migration_id, legacy_migration_name FROM hwc_schema_migrations`,
        [
          {
            name: "workspace-receipts-v1",
            legacy_migration_id: 64,
            legacy_migration_name: "ForkWorkspaceReceipts",
          },
        ],
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isFalse(yield* hasPendingMigrations());
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* sql`SELECT * FROM test_runs`, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([
    "missing-schema",
    "changed-schema",
    "missing-history",
    "later-history",
    "ledger-write",
  ] as const)("rejects %s without partially bridging migration 64", (failure) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 63 });
      yield* ForkWorkspaceReceipts;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (64, 'ForkWorkspaceReceipts')`;
      if (failure === "missing-schema") yield* sql`DROP INDEX test_runs_active_checkout`;
      if (failure === "changed-schema")
        yield* sql`ALTER TABLE test_runs ADD COLUMN unexpected TEXT`;
      if (failure === "missing-history")
        yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = 59`;
      if (failure === "later-history")
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (65, 'CodexUsageNativeTurnIndex')`;
      if (failure === "ledger-write")
        yield* sql`CREATE TRIGGER fail_bridge BEFORE UPDATE ON effect_sql_migrations BEGIN SELECT RAISE(ABORT, 'injected bridge failure'); END`;
      const payload = JSON.stringify({
        updatedAt: "2026-11-15T00:00:00.000Z",
        linkedPullRequest: {
          projectId: "project",
          repository: "acme/web",
          number: 42,
          url: "https://github.com/acme/web/pull/42",
        },
      });
      yield* sql`INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
        actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES ('bridge-event', 'thread', 'bridge-thread', 0, 'thread.created', '2026-11-15T00:00:00.000Z',
        'user', ${payload}, '{}', 2)`;
      const before = yield* history;
      assert.isTrue(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual(yield* history, before);
      assert.deepStrictEqual(
        yield* sql`SELECT payload_json FROM orchestration_events WHERE event_id = 'bridge-event'`,
        [{ payload_json: payload }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'hwc_schema_migrations'`,
        [],
      );
      if (failure === "ledger-write") {
        yield* sql`DROP TRIGGER fail_bridge`;
        yield* runMigrations();
        assert.deepStrictEqual(yield* history, migrationManifest);
      }
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds the fork ledger to an upstream database and includes it in readiness", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`DROP TABLE hwc_schema_migrations`;
      assert.isTrue(yield* hasPendingMigrations());
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.isFalse(yield* hasPendingMigrations());
      assert.deepStrictEqual(yield* sql`SELECT legacy_migration_id FROM hwc_schema_migrations`, [
        { legacy_migration_id: null },
      ]);
      yield* sql`INSERT INTO hwc_schema_migrations (name) VALUES ('workspace-receipts-v2')`;
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = 95`;
      const before = yield* history;
      assert.isTrue(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 54 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      let output = "";
      const pretty = Logger.consolePretty({ mode: "tty", colors: false });
      const logger = Logger.make((options) => {
        pretty.log(options);
        if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
        }
      });
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            log: (...args) => {
              output += `${NodeUtil.format(...args)}\n`;
            },
          }),
        ),
        v2Migrations,
      );
      assert.deepStrictEqual(
        steps,
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
        [],
      );
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 84),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("still starts after a newer build recorded a later V2 migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      assert.deepStrictEqual(yield* runMigrations(), []);
      // An older build neither reruns nor removes the newer build's history. The host's swap
      // (t3-update switch) relies on this: going back to an older build means restoring the
      // database it wrote, not letting the older build reconcile a newer one.
      assert.deepStrictEqual((yield* history).at(-1), [newerMigrationId, "NewerV2Migration"]);
      assert.strictEqual(yield* hasPendingMigrations(), false);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("preserves the original stored image payload across a fork upgrade", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 131 });
      const data = "iVBORw0KGgo".padEnd(4096, "A");
      const payload = {
        id: "item-read",
        threadId: "thread-1",
        type: "dynamic_tool",
        status: "completed",
        toolName: "Read",
        viewedImagePath: "/repo/shot.png",
        input: { file_path: "/repo/shot.png" },
        output: {
          content: [{ type: "image", source: { type: "base64", data, media_type: "image/png" } }],
          structuredContent: { type: "image", file: { type: "image/png", sizeBytes: 3072 } },
        },
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          'item-read', 'thread-1', 1, 'dynamic_tool', 'completed',
          '2026-12-01T00:00:00.000Z', ${JSON.stringify(payload)}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json,
          application_event_version
        )
        VALUES (
          'event-read', 'thread', 'thread-1', 0, 'turn-item.updated', '2026-12-01T00:00:00.000Z',
          NULL, NULL, NULL, 'provider', ${JSON.stringify(payload)}, '{}', 2
        )
      `;

      yield* runMigrations();

      const [row] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = 'item-read'
      `;
      const source = JSON.parse(row!.payload_json).output.content[0].source;
      assert.strictEqual(source.data, data);
      assert.strictEqual(row!.payload_json, JSON.stringify(payload));
      const [event] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE event_id = 'event-read'
      `;
      assert.deepStrictEqual(JSON.parse(event!.payload_json), JSON.parse(row!.payload_json));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      // Historical filename retained for the explicit fork bridge, outside upstream numbering.
      if (name === "064_ForkWorkspaceReceipts.ts") return [];
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
