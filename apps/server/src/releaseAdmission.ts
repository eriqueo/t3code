// oxlint-disable effecttsgo/node-builtin-import -- The release controller and server serialize admission in a private, local SQLite file.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as Effect from "effect/Effect";

// The server owns this connection for the same lifetime as the runtime lock.
// An operation survives server replacement. A new owner cannot reopen it.
let gate: ReturnType<typeof open> | undefined;
function open(statePath: string, owner: string) {
  const db = new NodeSqlite.DatabaseSync(
    NodePath.join(NodePath.dirname(statePath), "release-admission.sqlite"),
    { timeout: 250 },
  );
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS admission (
      id INTEGER PRIMARY KEY CHECK (id=1), version INTEGER NOT NULL CHECK(version=1),
      owner TEXT NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('open','checking','sealed')),
      operation TEXT, active INTEGER NOT NULL CHECK(active>=0), veto INTEGER NOT NULL,
      CHECK((phase='open')=(operation IS NULL))
    )`);
    db.prepare(`INSERT INTO admission VALUES (1,1,?,'open',NULL,0,0)
      ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,active=0 WHERE version=1`).run(owner);
    const enter = db.prepare(`UPDATE admission SET
      active=active+(phase='open'), veto=veto+(phase='checking')
      WHERE id=1 AND version=1 AND owner=? RETURNING phase`);
    const leave = db.prepare(
      "UPDATE admission SET active=active-1 WHERE id=1 AND owner=? AND active>0",
    );
    const read = db.prepare("SELECT phase FROM admission WHERE id=1 AND version=1 AND owner=?");
    const child = db.prepare(`UPDATE admission SET active=active+1, veto=veto+(phase='checking')
      WHERE id=1 AND version=1 AND owner=? AND phase IN ('open','checking')`);
    return { db, owner, enter, leave, read, child };
  } catch (cause) {
    db.close();
    throw cause;
  }
}

export const install = (statePath: string, owner: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      if (gate) throw new Error("Release admission already installed");
      gate = open(statePath, owner);
      return gate;
    }),
    (g) =>
      Effect.sync(() => {
        g.db.close();
        gate = undefined;
      }),
  );

// Background polling alone is not a new arrival. Claims already in the outbox
// block a switch via the controller's persisted-work check.
export const paused = () => gate !== undefined && gate.read.get(gate.owner)?.phase !== "open";

// Refuse before receipt creation, task reservation or workspace preparation.
// A caller can retry the same command id once this controller releases the gate.
export function admit<A, E, R, E2>(work: Effect.Effect<A, E, R>, refused: () => E2) {
  return withAdmission(work, refused, false);
}

// Private workflow steps include cleanup after an ended parent. Hold a
// reservation until the child start returns, even without a live parent row.
export function continueWorkflow<A, E, R, E2>(work: Effect.Effect<A, E, R>, refused: () => E2) {
  return withAdmission(work, refused, true);
}

function withAdmission<A, E, R, E2>(
  work: Effect.Effect<A, E, R>,
  refused: () => E2,
  child: boolean,
) {
  return Effect.suspend((): Effect.Effect<A, E | E2, R> => {
    const g = gate;
    if (!g) return work;
    return Effect.acquireUseRelease(
      Effect.try({
        try: () =>
          child ? g.child.run(g.owner).changes === 1 : g.enter.get(g.owner)?.phase === "open",
        catch: refused,
      }),
      (allowed): Effect.Effect<A, E | E2, R> => (allowed ? work : Effect.fail(refused())),
      (allowed) =>
        Effect.sync(() => {
          if (allowed && g.leave.run(g.owner).changes !== 1)
            throw new Error("Release admission owner changed");
        }),
    );
  });
}
