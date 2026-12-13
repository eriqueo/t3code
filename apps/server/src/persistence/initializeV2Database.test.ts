// oxlint-disable effecttsgo/node-builtin-import -- seeds legacy databases through node:sqlite DatabaseSync in temp directories
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "./Sqlite.ts";
import { runMigrations } from "./Migrations.ts";
import ForkWorkspaceReceipts from "./Migrations/064_ForkWorkspaceReceipts.ts";
import { initializeV2Database } from "./initializeV2Database.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";

it.effect.each([false, true])(
  "snapshots V1, imports transcripts lazily, and preserves both databases across switches (fork: %s)",
  (fork) => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-v1-v2-"));
    const sourcePath = NodePath.join(directory, "state.sqlite");
    const destinationPath = NodePath.join(directory, "statev2.sqlite");
    const threadId = ThreadId.make("legacy-thread");
    const seed = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: fork ? 51 : 52 });
      if (fork) {
        yield* sql`ALTER TABLE projection_threads ADD COLUMN latest_user_message_id TEXT`;
        yield* ForkWorkspaceReceipts;
        yield* sql`INSERT INTO logical_projects VALUES ('logical', 'project', 'Keep ownership', 1)`;
        yield* sql`INSERT INTO test_runs VALUES ('reserved-key', '{}', '/tmp/project', 1, '{}')`;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES
          (52, 'ProjectionThreadLatestUserMessageId'),
          (53, 'LogicalProjects'), (54, 'TestRuns')`;
      }
      yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES ('project', 'Project', '/tmp/project', '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`;
      yield* sql`INSERT INTO projection_threads (thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode, created_at, updated_at)
      VALUES (${threadId}, 'project', 'V1 thread', '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', 'default', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`;
      for (let index = 0; index < 6; index++) {
        yield* sql`INSERT INTO projection_thread_messages (message_id, thread_id, role, text, is_streaming, created_at, updated_at)
        VALUES (${`message-${index}`}, ${threadId}, ${index % 2 ? "assistant" : "user"}, ${`Text ${index}`}, 0, ${`2026-01-0${index + 1}T00:00:00.000Z`}, ${`2026-01-0${index + 1}T00:00:00.000Z`})`;
      }
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: sourcePath })));

    return Effect.gen(function* () {
      yield* seed;
      const original = NodeFS.readFileSync(sourcePath);
      const config = yield* ServerConfig.ServerConfig;
      const layerDatabase = SqlitePersistence.layerConfig.pipe(
        Layer.provide(ServerConfig.layer({ ...config, dbPath: destinationPath })),
      );
      const layerStores = Layer.mergeAll(
        EventStore.layer,
        ProjectionStore.layer.pipe(Layer.provide(EffectNodeCrypto.layerDigest)),
      ).pipe(Layer.provideMerge(layerDatabase));
      const layerSink = EventSink.layer.pipe(Layer.provide(layerStores));
      const layerImporter = LegacyV1ThreadImporter.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(layerStores, layerSink)),
      );
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        // The upstream schema must run despite the fork's colliding ids.
        yield* sql`SELECT title_state_json, auto_settle_disabled_at FROM projection_threads`;
        yield* sql`SELECT * FROM pull_request_files_viewed`;
        if (fork) {
          assert.equal(
            (yield* sql`SELECT title FROM logical_projects`)[0]?.title,
            "Keep ownership",
          );
          assert.equal(
            (yield* sql`SELECT request_id FROM test_runs WHERE active = 1`)[0]?.request_id,
            "reserved-key",
          );
        }
        const legacy = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
        yield* legacy.reconcileShells;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const shell = yield* projections.getThreadProjection(threadId);
        assert.equal(shell.thread.id, threadId);
        assert.deepEqual(
          shell.messages.map((message) => message.text),
          ["Text 4", "Text 5"],
        );
        const pending =
          yield* sql`SELECT transcript_imported_at FROM orchestration_v2_legacy_imports`;
        assert.equal(pending[0]?.transcript_imported_at, null);
        yield* legacy.ensureTranscript(threadId);
        const transcript = yield* projections.getThreadProjection(threadId);
        assert.deepEqual(
          transcript.messages.map((message) => message.text),
          ["Text 0", "Text 1", "Text 2", "Text 3", "Text 4", "Text 5"],
        );
        const imported =
          yield* sql`SELECT imported_message_count, transcript_imported_at FROM orchestration_v2_legacy_imports`;
        assert.equal(imported[0]?.imported_message_count, 6);
        assert.isNotNull(imported[0]?.transcript_imported_at);
        yield* sql`CREATE TABLE v2_work (text TEXT)`;
        yield* sql`INSERT INTO v2_work VALUES ('Keep V2 work')`;
      }).pipe(Effect.provide(layerImporter));
      assert.deepEqual(NodeFS.readFileSync(sourcePath), original);
      const v1 = new NodeSqlite.DatabaseSync(sourcePath);
      try {
        assert.equal(
          v1.prepare("SELECT MAX(migration_id) AS id FROM effect_sql_migrations").get()?.id,
          fork ? 54 : 52,
        );
        assert.equal(
          v1
            .prepare(
              "SELECT count(*) AS count FROM sqlite_master WHERE name = 'orchestration_v2_legacy_imports'",
            )
            .get()?.count,
          0,
        );
        v1.exec("UPDATE projection_threads SET title = 'Continued in V1'");
      } finally {
        v1.close();
      }
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        assert.equal((yield* sql`SELECT text FROM v2_work`)[0]?.text, "Keep V2 work");
        assert.equal((yield* sql`SELECT title FROM projection_threads`)[0]?.title, "V1 thread");
      }).pipe(Effect.provide(layerDatabase));
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(directory, directory).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
      Effect.ensuring(
        Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
      ),
    );
  },
);

it.effect("includes committed WAL data and does not publish a failed snapshot", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-v2-snapshot-"));
  const sourcePath = NodePath.join(directory, "state.sqlite");
  const destinationPath = NodePath.join(directory, "statev2.sqlite");
  return Effect.gen(function* () {
    NodeFS.writeFileSync(sourcePath, "invalid SQLite");
    const failure = yield* Effect.flip(initializeV2Database(destinationPath));
    assert.isFalse(Predicate.isTagged(failure.cause, "V2DatabaseImportError"));
    assert.isFalse(NodeFS.existsSync(destinationPath));
    NodeFS.unlinkSync(sourcePath);
    const source = new NodeSqlite.DatabaseSync(sourcePath);
    try {
      source.exec(
        "PRAGMA journal_mode=WAL; CREATE TABLE messages(text TEXT); INSERT INTO messages VALUES ('committed'); CREATE TABLE dropped(blob BLOB); INSERT INTO dropped VALUES (randomblob(65536)); DROP TABLE dropped; BEGIN; INSERT INTO messages VALUES ('uncommitted');",
      );
      yield* initializeV2Database(destinationPath);
      const copy = new NodeSqlite.DatabaseSync(destinationPath, { readOnly: true });
      try {
        assert.deepEqual(
          copy
            .prepare("SELECT text FROM messages")
            .all()
            .map((row) => row.text),
          ["committed"],
        );
        assert.deepEqual(copy.prepare("PRAGMA auto_vacuum").get(), { auto_vacuum: 2 });
        assert.deepEqual(copy.prepare("PRAGMA freelist_count").get(), { freelist_count: 0 });
      } finally {
        copy.close();
      }
      source.exec("ROLLBACK");
    } finally {
      source.close();
    }
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true }))),
  );
});

it.effect.each([
  [
    [52, "ProjectionThreadLatestUserMessageId"],
    [53, "UnknownMigration"],
  ],
  [
    [52, "ProjectionThreadLatestUserMessageId"],
    [55, "FutureMigration"],
  ],
  [[53, "LogicalProjects"]],
] as const)("refuses mixed fork history without publishing or changing V1: %j", (history) => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-fork-history-"));
  const sourcePath = NodePath.join(directory, "state.sqlite");
  const destinationPath = NodePath.join(directory, "statev2.sqlite");
  return Effect.gen(function* () {
    const source = new NodeSqlite.DatabaseSync(sourcePath);
    try {
      source.exec(
        "CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY, name TEXT)",
      );
      const insert = source.prepare("INSERT INTO effect_sql_migrations VALUES (?, ?)");
      for (const [id, name] of history) insert.run(id, name);
    } finally {
      source.close();
    }
    const original = NodeFS.readFileSync(sourcePath);
    const result = yield* Effect.result(initializeV2Database(destinationPath));
    assert.equal(result._tag, "Failure");
    assert.isFalse(NodeFS.existsSync(destinationPath));
    assert.deepEqual(NodeFS.readFileSync(sourcePath), original);
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true }))),
  );
});

it.effect("snapshots a V1 database that already uses incremental auto_vacuum", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-v2-incremental-"));
  const sourcePath = NodePath.join(directory, "state.sqlite");
  const destinationPath = NodePath.join(directory, "statev2.sqlite");
  const source = new NodeSqlite.DatabaseSync(sourcePath);
  source.exec(
    "PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; CREATE TABLE messages(text TEXT); INSERT INTO messages VALUES ('kept');",
  );
  source.close();
  return Effect.gen(function* () {
    yield* initializeV2Database(destinationPath);
    const copy = new NodeSqlite.DatabaseSync(destinationPath, { readOnly: true });
    try {
      assert.deepEqual(copy.prepare("SELECT text FROM messages").get(), { text: "kept" });
      assert.deepEqual(copy.prepare("PRAGMA auto_vacuum").get(), { auto_vacuum: 2 });
    } finally {
      copy.close();
    }
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true }))),
  );
});

it.effect("uses statev2.sqlite for default and explicit development paths", () =>
  Effect.gen(function* () {
    for (const devUrl of [undefined, new URL("http://localhost:5173")]) {
      for (const baseDirIsExplicit of [false, true]) {
        const paths = yield* ServerConfig.deriveServerPaths("/tmp/t3", devUrl, {
          baseDirIsExplicit,
        });
        assert.equal(NodePath.basename(paths.dbPath), "statev2.sqlite");
        assert.equal(paths.settingsPath, NodePath.join(paths.stateDir, "settings.json"));
      }
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

const proofRoot = process.env.T3CODE_MIGRATION_PROOF_ROOT;
function hashFile(path: string): string {
  const hash = NodeCrypto.createHash("sha256");
  const buffer = Buffer.allocUnsafe(256 * 1024);
  const fd = NodeFS.openSync(path, "r");
  try {
    for (;;) {
      const count = NodeFS.readSync(fd, buffer, 0, buffer.length, null);
      if (count === 0) return hash.digest("hex");
      hash.update(buffer.subarray(0, count));
    }
  } finally {
    NodeFS.closeSync(fd);
  }
}
const hashRows = (rows: unknown) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");

["hwc-home", "hwc-work", "hwc-laptop"].forEach((host) => {
  it.live.skipIf(proofRoot === undefined)(
    `migrates the disposable ${host} snapshot and retains the V1 rollback source`,
    () =>
      Effect.gen(function* () {
        if (proofRoot === undefined) return yield* Effect.die("Missing proof snapshot root");
        const directory = NodePath.resolve(proofRoot, host);
        const sourcePath = NodePath.join(directory, "state.sqlite");
        const destinationPath = NodePath.join(directory, "statev2.sqlite");
        assert.isFalse(directory.startsWith(NodePath.join(NodeOS.homedir(), ".t3")));
        const originalHash = hashFile(sourcePath);
        const original = new NodeSqlite.DatabaseSync(sourcePath, { readOnly: true });
        const threadIds = original
          .prepare("SELECT thread_id FROM projection_threads ORDER BY thread_id")
          .all()
          .map((row) => ThreadId.make(String(row.thread_id)));
        const messageCount = Number(
          original
            .prepare(
              "SELECT count(*) AS n FROM projection_thread_messages WHERE role IN ('user','assistant')",
            )
            .get()?.n,
        );
        const ownership = hashRows(
          original.prepare("SELECT * FROM logical_projects ORDER BY logical_project_id").all(),
        );
        const receipts = hashRows(
          original.prepare("SELECT * FROM test_runs ORDER BY request_id").all(),
        );
        const history = hashRows(
          original.prepare("SELECT * FROM effect_sql_migrations ORDER BY migration_id").all(),
        );
        original.close();
        const database = SqlitePersistence.layerFromPath(destinationPath);
        yield* initializeV2Database(destinationPath);
        const stores = Layer.mergeAll(EventStore.layer, ProjectionStore.layer).pipe(
          Layer.provide(EffectNodeCrypto.layerDigest),
          Layer.provideMerge(database),
        );
        const importerLayer = LegacyV1ThreadImporter.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(stores, EventSink.layer.pipe(Layer.provide(stores)))),
        );
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          assert.equal((yield* sql`PRAGMA quick_check`)[0]?.quick_check, "ok");
          assert.equal(
            hashRows(yield* sql`SELECT * FROM logical_projects ORDER BY logical_project_id`),
            ownership,
          );
          assert.equal(hashRows(yield* sql`SELECT * FROM test_runs ORDER BY request_id`), receipts);
          yield* importer.reconcileShells;
          assert.equal(
            Number(
              (yield* sql`SELECT count(*) AS n FROM orchestration_v2_projection_threads`)[0]?.n,
            ),
            threadIds.length,
          );
          for (const threadId of threadIds) {
            yield* importer.ensureTranscript(threadId);
            assert.equal((yield* projections.getThread(threadId)).id, threadId);
          }
          assert.equal(
            Number(
              (yield* sql`SELECT count(*) AS n FROM orchestration_v2_projection_messages`)[0]?.n,
            ),
            messageCount,
          );
          assert.equal(yield* importer.pendingThreadCount, 0);
          // Closing and reopening V2 must preserve new work rather than copy V1 again.
          yield* sql`CREATE TABLE IF NOT EXISTS parity_proof_v2_work (id TEXT PRIMARY KEY)`;
          yield* sql`INSERT OR IGNORE INTO parity_proof_v2_work VALUES ('saved-v2-work')`;
        }).pipe(Effect.provide(importerLayer));
        assert.equal(hashFile(sourcePath), originalHash);
        const rollback = new NodeSqlite.DatabaseSync(sourcePath, { readOnly: true });
        try {
          assert.equal(
            hashRows(
              rollback.prepare("SELECT * FROM effect_sql_migrations ORDER BY migration_id").all(),
            ),
            history,
          );
          assert.equal(rollback.prepare("PRAGMA quick_check").get()?.quick_check, "ok");
          assert.equal(
            Number(rollback.prepare("SELECT count(*) AS n FROM projection_threads").get()?.n),
            threadIds.length,
          );
        } finally {
          rollback.close();
        }
        yield* initializeV2Database(destinationPath);
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.equal((yield* sql`SELECT id FROM parity_proof_v2_work`)[0]?.id, "saved-v2-work");
        }).pipe(Effect.provide(database));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

it.effect("starts fresh without V1 and never imports over existing V2 state", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-v2-fresh-"));
  const destinationPath = NodePath.join(directory, "userdata", "statev2.sqlite");
  return Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const layerDatabase = SqlitePersistence.layerConfig.pipe(
      Layer.provide(ServerConfig.layer({ ...config, dbPath: destinationPath })),
    );
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE v2_work (text TEXT)`;
      yield* sql`INSERT INTO v2_work VALUES ('fresh V2 work')`;
    }).pipe(Effect.provide(layerDatabase));
    const sourcePath = NodePath.join(NodePath.dirname(destinationPath), "state.sqlite");
    assert.isFalse(NodeFS.existsSync(sourcePath));
    NodeFS.writeFileSync(sourcePath, "This source must never be opened once V2 exists");
    yield* initializeV2Database(destinationPath);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.equal((yield* sql`SELECT text FROM v2_work`)[0]?.text, "fresh V2 work");
    }).pipe(Effect.provide(layerDatabase));
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(directory, directory).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true }))),
  );
});
