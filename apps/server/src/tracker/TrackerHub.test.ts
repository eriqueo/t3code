import { assert, it } from "@effect/vitest";
import { TrackerDomainPulse } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe } from "vite-plus/test";

import * as TrackerHub from "./TrackerHub.ts";

const HUB = "http://hub.test";
const context = { host: "hwc-laptop", hubUrl: HUB, fetchedAt: "2026-11-16T00:00:00.000Z" };
const encodePulse = Schema.encodeSync(TrackerDomainPulse);

const project = (thread: unknown) => ({
  project: "t3-tracker",
  title: "T3 chats linked to trackers",
  kind: "project",
  domain: "hwc",
  goal: "Goal",
  status: "active",
  phases: [
    { id: "P1", title: "Settle", status: "done", done: "2026-11-16" },
    { id: "P2", title: "Build", status: "waiting", wait: { what: "Eric's review" } },
    { id: "P3", title: "Ship", status: "next", planned: "2026-11-21", terminal: true },
  ],
  cards: [
    { id: 1, kind: "question", title: "Layout", ask: "Choose", status: "open" },
    { id: "2", kind: "decision", title: "Old", ask: "Chosen", status: "done" },
  ],
  briefs: [
    {
      id: "run-1",
      kind: "work",
      title: "Run",
      summary: "Did it",
      date: "2026-11-16",
      wrong: ["x"],
    },
  ],
  handoff: { thread },
  clock: { lastWork: "2026-11-16", waitingOnEric: false, progress: { done: 1, total: 3 } },
});

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

/** A route answering `null` drops the connection, as an unreachable hub does. */
const hubWith = (routes: Record<string, () => Response | null>) => {
  const sent: Array<Sent> = [];
  const client = HttpClient.make((request) => {
    const path = request.url.slice(HUB.length);
    sent.push({
      method: request.method,
      url: path,
      body:
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : null,
    });
    const route = routes[`${request.method} ${path}`];
    const response = route ? route() : new Response(null, { status: 404 });
    return response === null
      ? Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, cause: new Error("refused") }),
          }),
        )
      : Effect.succeed(HttpClientResponse.fromWeb(request, response));
  });
  const layer = TrackerHub.layerWithHubUrl(HUB).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    // The hub keys links by host; pin it so the test passes on any machine.
    Layer.provide(Layer.succeed(HostProcess.Hostname, context.host)),
  );
  return { sent, layer };
};

describe("TrackerHub", () => {
  it("keeps work that can still move and scopes links to threads that exist", () => {
    const portfolio = TrackerHub.portfolioFromHub(
      {
        portfolio: {
          today: "2026-11-16",
          liveCap: 20,
          counts: { projects: 2 },
          groups: [
            {
              domain: "hwc",
              label: "HWC",
              colour: "#d08770",
              count: 2,
              needYou: 1,
              projects: ["a", "done"],
              subdomains: [{ id: "development", label: "Development", projects: ["a", "done"] }],
            },
          ],
          projects: {
            a: {
              id: "a",
              title: "A",
              status: "active",
              state: "ok",
              pulseState: "blocked",
              tagline: "Fix missed assignments",
              open: 1,
              progress: { done: 1, total: 4 },
            },
            done: { id: "done", title: "Done", status: "complete", state: "complete" },
            parked: { id: "parked", title: "", status: "parked", state: "ok" },
          },
        },
        attention: {
          cards: [{ key: "k", project: "a", projectTitle: "A", title: "Decide", kind: "card" }],
        },
        observations: {
          targets: [
            { project: "a", threadId: "thread-1" },
            { project: "parked", threadId: null },
          ],
        },
      },
      context,
    );

    assert.deepStrictEqual(
      portfolio.works.map((work) => [work.id, work.title, work.waitingOnYou]),
      [
        ["a", "A", false], // Pulse supersedes legacy open counts.
        ["parked", "parked", false],
      ],
    );
    assert.strictEqual(portfolio.works[0]?.pulseState, "blocked");
    assert.strictEqual(portfolio.works[0]?.tagline, "Fix missed assignments");
    assert.strictEqual(portfolio.works[1]?.pulseState, undefined);
    assert.deepStrictEqual(portfolio.domains[0]?.workIds, ["a"]);
    assert.deepStrictEqual(portfolio.domains[0]?.subdomains, [
      { id: "development", label: "Development", workIds: ["a"] },
    ]);
    assert.deepStrictEqual(portfolio.links, [{ workId: "a", threadId: "thread-1" }]);
    assert.strictEqual(portfolio.attention[0]?.workId, "a");
    assert.strictEqual(portfolio.domains[0]?.orchestration, null);
    assert.strictEqual(portfolio.domains[0]?.orchestratorRecord, null);
    assert.strictEqual(portfolio.works[0]?.standing, false);
  });

  it("carries domain orchestration, orchestratorRecord, and standing from the hub portfolio", () => {
    const portfolio = TrackerHub.portfolioFromHub(
      {
        portfolio: {
          automation: {
            enabled: false,
            weeklyTokensUsed: 12000,
            weeklyTokensCap: 500000,
            weeklyAttemptsUsed: 1,
            weeklyAttemptsCap: 20,
          },
          domains: [
            {
              id: "datax",
              label: "DataX",
              orchestration: "orchestrated",
              orchestratorRecord: "datax-orchestrator",
              policy: { routinePauseUntil: "2030-01-01T00:00:00Z" },
            },
            { id: "mail", label: "Mail", orchestration: "manual", orchestratorRecord: null },
          ],
          groups: [
            {
              domain: "datax",
              label: "DataX",
              projects: ["datax-orchestrator"],
              subdomains: [
                { id: "maintenance", label: "Maintenance", projects: ["datax-orchestrator"] },
              ],
            },
            {
              domain: "mail",
              label: "Mail",
              projects: ["mail-commitments"],
              subdomains: [{ id: "daily", label: "Daily", projects: ["mail-commitments"] }],
            },
          ],
          projects: {
            "datax-orchestrator": {
              id: "datax-orchestrator",
              title: "DataX Orchestrator",
              status: "active",
              state: "ok",
              standing: true,
            },
            "mail-commitments": {
              id: "mail-commitments",
              title: "Mail",
              status: "active",
              state: "ok",
            },
          },
        },
        attention: {},
        observations: {},
      },
      context,
    );

    assert.strictEqual(portfolio.domains[0]?.orchestration, "orchestrated");
    assert.strictEqual(portfolio.domains[0]?.orchestratorRecord, "datax-orchestrator");
    assert.strictEqual(portfolio.domains[0]?.routinePauseUntil, "2030-01-01T00:00:00Z");
    assert.strictEqual(portfolio.domains[1]?.orchestration, "manual");
    assert.strictEqual(portfolio.domains[1]?.orchestratorRecord, null);
    assert.strictEqual(portfolio.domains[1]?.routinePauseUntil, undefined);
    assert.deepStrictEqual(portfolio.automation, {
      enabled: false,
      weeklyTokensUsed: 12000,
      weeklyTokensCap: 500000,
      weeklyAttemptsUsed: 1,
      weeklyAttemptsCap: 20,
    });
    assert.strictEqual(portfolio.works.find((w) => w.id === "datax-orchestrator")?.standing, true);
    assert.strictEqual(portfolio.works.find((w) => w.id === "mail-commitments")?.standing, false);
  });

  it("gives each thread on this host its record's domain, preferring work that can still move", () => {
    const owner = (threadId: string, host = context.host) => ({ host, threadId, title: "" });
    const portfolio = TrackerHub.portfolioFromHub(
      {
        portfolio: {
          domains: [
            { id: "datax", label: "DataX" },
            { id: "infra", label: "Infra" },
          ],
          groups: [{ domain: "hwc", label: "HWC" }],
          projects: {
            old: { id: "old", status: "complete", domain: "infra", thread: owner("shared") },
            live: {
              id: "live",
              status: "active",
              domain: "datax",
              subdomain: "integrations",
              folder: "/home/eric/800_agents/projects/live",
              thread: owner("shared"),
            },
            parked: { id: "parked", status: "parked", domain: "hwc", thread: owner("legacy") },
            done: { id: "done", status: "complete", domain: "infra", thread: owner("finished") },
            elsewhere: {
              id: "elsewhere",
              status: "active",
              domain: "infra",
              thread: owner("laptop-thread", "hwc-work"),
            },
            untitled: { id: "untitled", status: "active", domain: "infra", thread: null },
            nodomain: { id: "nodomain", status: "active", thread: owner("loose") },
            unlabelled: {
              id: "unlabelled",
              status: "active",
              domain: "gauntlets",
              thread: owner("g"),
            },
          },
        },
        attention: {},
        observations: {},
      },
      context,
    );

    assert.deepStrictEqual(portfolio.threads, [
      {
        threadId: "shared",
        workId: "live",
        domain: "datax",
        domainLabel: "DataX",
        subdomain: "integrations",
        folder: "/home/eric/800_agents/projects/live",
      },
      {
        threadId: "legacy",
        workId: "parked",
        domain: "hwc",
        domainLabel: "HWC",
        subdomain: null,
        folder: null,
      },
      {
        threadId: "finished",
        workId: "done",
        domain: "infra",
        domainLabel: "Infra",
        subdomain: null,
        folder: null,
      },
      {
        threadId: "g",
        workId: "unlabelled",
        domain: "gauntlets",
        domainLabel: "gauntlets",
        subdomain: null,
        folder: null,
      },
    ]);
  });

  it("supplies sidebar titles without changing internal thread names", () => {
    const owner = (threadId: string) => ({ host: context.host, threadId });
    const portfolio = TrackerHub.portfolioFromHub(
      {
        portfolio: {
          projects: {
            live: {
              id: "fix-infra-361-tv-selfcheck",
              title: "Restore the nightly TV playback check",
              status: "active",
              domain: "infra",
              thread: owner("t1"),
            },
            done: {
              id: "transcribe-command",
              title: "Transcribe recordings",
              status: "complete",
              domain: "infra",
              thread: owner("t2"),
            },
            blank: {
              id: "untitled",
              title: "  ",
              status: "active",
              domain: "infra",
              thread: owner("t4"),
            },
            support: {
              id: "sr-customer-export-fails-1234",
              status: "active",
              domain: "datax",
              subdomain: "support",
              thread: owner("sr-thread"),
            },
          },
          placements: [
            { host: context.host, threadId: "t3", domain: "datax", subdomain: "support" },
          ],
        },
        attention: {},
        observations: {},
      },
      context,
    );
    assert.deepStrictEqual(
      portfolio.threads.map((entry) => entry.workTitle),
      [
        "Restore the nightly TV playback check",
        "Transcribe recordings",
        undefined,
        undefined,
        undefined,
      ],
    );
    assert.deepStrictEqual(
      [...TrackerHub.linkedWorkTitles(portfolio)],
      [
        ["t1", "fix-infra-361-tv-selfcheck"],
        ["t2", "transcribe-command"],
        ["t4", "untitled"],
      ],
    );
  });

  it("uses Pulse for acknowledged waits and keeps screened questions with the orchestrator", () => {
    const work = TrackerHub.workFromHub(
      {
        project: "p",
        pulseState: "running",
        clock: { waitingOnEric: true },
        cards: [{ id: "a", status: "open", screen: {} }],
      },
      context,
    );
    assert.strictEqual(work?.waitingOnYou, false);
    assert.strictEqual(work?.pulseState, "running");
    assert.strictEqual(work?.hasScreenedCards, true);
    assert.deepStrictEqual(work?.cards, []);
  });

  it("reads phases, waits, cards and the linked thread from a project record", () => {
    const work = TrackerHub.workFromHub(
      project({ host: "hwc-laptop", threadId: "thread-1", title: "Chat" }),
      context,
    );

    assert.deepStrictEqual(work?.progress, { done: 1, total: 3 });
    assert.strictEqual(work?.phases[1]?.wait, "Eric's review");
    assert.strictEqual(work?.phases[2]?.terminal, true);
    assert.strictEqual(work?.cards[0]?.id, "1");
    assert.strictEqual(work?.waitingOnYou, true);
    assert.strictEqual(work?.thread?.threadId, "thread-1");
    assert.strictEqual(TrackerHub.workFromHub({ error: "not-found" }, context), null);
  });

  it("reads a never-transitioned task as active and dates a brief by its day", () => {
    const work = TrackerHub.workFromHub(
      {
        project: "task",
        kind: "task",
        briefs: [{ id: "run-1", date: "2026-11-14T05:35:04.165862+00:00" }],
      },
      context,
    );

    assert.strictEqual(work?.status, "active");
    // Tracker K6: a stored kind is history; T3 neither carries nor shows it.
    assert.ok(work !== null && !("kind" in work), "a hub record's kind is not carried");
    assert.strictEqual(work?.briefs[0]?.date, "2026-11-14");
    assert.strictEqual(work?.needsReview, null);
    assert.deepStrictEqual(work?.docs, []);
    assert.strictEqual(work?.tagline, "");
    assert.strictEqual(
      TrackerHub.workFromHub({ project: "p", tagline: "Tracker inside T3" }, context)?.tagline,
      "Tracker inside T3",
    );
  });

  it("carries the release trains the work waits for, and not finished results (tracker K8)", () => {
    // Shape of the hub's project view `ready` (tracker 16bc6e4).
    const entry = (repo: string, state: string, waiting: number) => ({
      repo,
      branch: "feat",
      head: "1".repeat(40),
      check: `curl -fs ${repo}`,
      hosts: [],
      requires: null,
      owner: null,
      at: "2026-11-24T12:00:00-07:00",
      result: { state, reason: null, at: "2026-11-24T12:00:00-07:00" },
      waiting,
    });
    const work = TrackerHub.workFromHub(
      { project: "p", ready: [entry("harness", "merged", 0), entry("nixos", "ready", 3)] },
      context,
    );
    assert.deepStrictEqual(work?.trains, [{ repo: "nixos", check: "curl -fs nixos", waiting: 3 }]);
    assert.deepStrictEqual(TrackerHub.workFromHub({ project: "p" }, context)?.trains, []);
  });

  // The hub is the one producer of a record's actions (standing-work-items, 2026-11-27).
  it("carries the hub's actions as given, and none from a hub that lists none", () => {
    const close = {
      id: "close-out",
      label: "Close Out",
      confirm: "Close Out closes the work item p, not only this conversation.",
      message: "Use project-tracker: sidebar action `close-out` on record `p` from thread `t1`.",
    };
    const status = {
      id: "status",
      label: "Status",
      confirm: null,
      message: "Where is record `p` now?",
    };
    const work = TrackerHub.workFromHub(
      { project: "p", actions: [status, close, { label: "x" }] },
      context,
    );
    assert.deepStrictEqual(work?.actions, [status, close]);
    assert.strictEqual(TrackerHub.workFromHub({ project: "p" }, context)?.actions, undefined);
    assert.deepStrictEqual(
      TrackerHub.workFromHub({ project: "p", actions: [] }, context)?.actions,
      [],
    );
  });

  it("lists the record's documents and drops entries without a path", () => {
    const work = TrackerHub.workFromHub(
      {
        project: "p",
        docs: [
          { label: "Living Plan", path: "plan.md" },
          { path: "lane-map.html" },
          { label: "No path" },
          "stray",
        ],
      },
      context,
    );

    assert.deepStrictEqual(work?.docs, [
      { label: "Living Plan", path: "plan.md" },
      { label: "lane-map.html", path: "lane-map.html" },
    ]);
  });

  it("flags review only for the hub's needs_review state, with its reason labels", () => {
    // Shape captured from the live hub record for t3-tracker on 2026-11-17.
    const stale = {
      state: "needs_review",
      label: "record needs review",
      reasons: ["checkout-head-changed"],
      reasonLabels: ["checkout revision differs from the handoff"],
      structuralOnly: true,
    };
    const read = (freshness: unknown) =>
      TrackerHub.workFromHub({ project: "p", freshness }, context)?.needsReview;

    assert.deepStrictEqual(read(stale), {
      reasons: ["checkout revision differs from the handoff"],
    });
    assert.deepStrictEqual(read({ state: "needs_review", reasons: ["missing-handoff"] }), {
      reasons: ["missing-handoff"],
    });
    assert.strictEqual(read({ ...stale, state: "matched" }), null);
    assert.strictEqual(read({ ...stale, state: "unknown" }), null);
    assert.strictEqual(read("needs_review"), null);
  });

  it.effect("links a thread when the caller saw the current link", () => {
    const hub = hubWith({
      "GET /api/projects/t3-tracker": () => Response.json(project(null)),
      "POST /api/projects/t3-tracker/thread": () =>
        Response.json({ host: "hwc-laptop", threadId: "thread-2", title: "New", linkedAt: "now" }),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const linked = yield* tracker.linkThread({
        workId: "t3-tracker",
        threadId: "thread-2" as never,
        title: "New",
        expectedThreadId: null,
      });

      assert.strictEqual(linked.threadId, "thread-2");
      assert.strictEqual(hub.sent[1]?.method, "POST");
      // Eric's Link button moves ownership; the expectedThreadId check guards a stale view.
      assert.deepStrictEqual(hub.sent[1]?.body, {
        host: "hwc-laptop",
        id: "thread-2",
        title: "New",
        move: true,
      });
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("names the owner when the hub refuses a link as owned by another thread", () => {
    const refusedWith = (body: unknown) => {
      let reads = 0;
      return hubWith({
        // The first read passes the expected-link check; the hub then names a new owner.
        "GET /api/projects/t3-tracker": () => {
          reads += 1;
          return Response.json(
            project(reads === 1 ? null : { host: "hwc-work", threadId: "other", title: "CRM" }),
          );
        },
        "POST /api/projects/t3-tracker/thread": () => Response.json(body, { status: 409 }),
      });
    };
    const link = Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      return yield* Effect.flip(
        tracker.linkThread({
          workId: "t3-tracker",
          threadId: "thread-2" as never,
          title: "New",
          expectedThreadId: null,
        }),
      );
    });
    return Effect.gen(function* () {
      // The contract's body names the owner itself.
      const named = refusedWith({
        error: { code: "owned-by", detail: { threadId: "owner-1", title: "Website leads" } },
      });
      const fromBody = yield* link.pipe(Effect.provide(named.layer));
      assert.strictEqual(fromBody.reason, "linkChanged");
      assert.include(fromBody.detail, "This record belongs to Website leads.");

      // A legacy `{"error": "owned-by"}` names no one, so the record says who owns it.
      const bare = refusedWith({ error: "owned-by" });
      const fromRecord = yield* link.pipe(Effect.provide(bare.layer));
      assert.strictEqual(fromRecord.reason, "linkChanged");
      assert.include(fromRecord.detail, "This record belongs to CRM.");
    });
  });

  it.effect("refuses to replace a link the caller has not seen", () => {
    const hub = hubWith({
      "GET /api/projects/t3-tracker": () =>
        Response.json(project({ host: "hwc-work", threadId: "other", title: "Other chat" })),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const error = yield* Effect.flip(
        tracker.linkThread({
          workId: "t3-tracker",
          threadId: "thread-2" as never,
          title: "New",
          expectedThreadId: null,
        }),
      );

      assert.strictEqual(error.reason, "linkChanged");
      assert.deepStrictEqual(
        hub.sent.map((request) => request.method),
        ["GET"],
      );
    }).pipe(Effect.provide(hub.layer));
  });

  it("reads a card's detail and the delivery of Done deciding", () => {
    const work = TrackerHub.workFromHub(
      {
        ...project(null),
        cards: [
          {
            id: "c1",
            kind: "decision",
            title: "Ship it",
            ask: "Release now?",
            status: "approved",
            context: "Why",
            plan: "Then",
            risk: "Low",
            recommend: "Yes",
            decidedAt: "2026-11-18T10:00",
            comments: [{ at: "2026-11-18T10:00", text: "go" }],
          },
          { id: "c2", kind: "question", title: "Bulk", ask: "Each", status: "open", bulk: {} },
        ],
        handoff: { waiting: true, at: "2026-11-18T10:01", delivery: { state: "pending" } },
      },
      context,
    );

    assert.deepStrictEqual(work?.cards[0]?.comments, [{ at: "2026-11-18T10:00", text: "go" }]);
    assert.strictEqual(work?.cards[0]?.answerable, true);
    assert.strictEqual(work?.cards[1]?.answerable, false);
    assert.deepStrictEqual(work?.handoff, {
      waiting: true,
      at: "2026-11-18T10:01",
      delivery: "pending",
      reason: null,
    });
    const read = (delivery: unknown) =>
      TrackerHub.workFromHub({ project: "p", handoff: { waiting: true, delivery } }, context)
        ?.handoff.delivery;
    assert.strictEqual(read({ ok: true }), "sent");
    assert.strictEqual(read({ ok: false, reason: "no relay" }), "failed");
    assert.strictEqual(read(null), null);
  });

  it.effect(
    "shows the actual ticket owner and reported fixes even when another watch has no ticket data",
    () => {
      const fixed = [{ title: "Safe retries", detail: "Principle 14, infra-400" }];
      const hub = hubWith({
        "GET /api/projects/t3-tracker": () =>
          Response.json({
            ...project(null),
            briefs: [{ id: "one", fixed }],
            watches: ["infra-412", "infra-999"].map((ticket) => ({
              id: "ticket-" + ticket,
              kind: "ticket-resolved",
              ticket,
            })),
          }),
        "GET /api/v1/tickets/infra-412": () =>
          Response.json({
            ticket: { id: "infra-412", title: "Isolate tests", owner: "infra-orchestrator" },
          }),
        "GET /api/v1/tickets/infra-999": () => Response.json({}, { status: 404 }),
      });
      return Effect.gen(function* () {
        const tracker = yield* TrackerHub.TrackerHub;
        const current = yield* tracker.work({ workId: "t3-tracker" });
        assert.deepStrictEqual(current.briefs[0]?.fixed, fixed);
        assert.equal(current.watches[0]?.ticketTitle, "Isolate tests");
        assert.equal(current.watches[0]?.ticketOwner, "infra-orchestrator");
        assert.equal(current.watches[1]?.ticketTitle, undefined);
      }).pipe(Effect.provide(hub.layer));
    },
  );

  it("keeps the project update and non-PR watch targets from the hub", () => {
    const work = TrackerHub.workFromHub(
      {
        project: "infra-audit-sequence",
        statusState: "waiting",
        statusSummary: "Infra is preparing the trials.",
        watches: [
          { id: "ticket-infra-412", kind: "ticket-resolved", ticket: "infra-412" },
          { id: "phase", kind: "project-phase", project: "audit", phase: "P2" },
        ],
      },
      context,
    );
    assert.equal(work?.statusState, "waiting");
    assert.equal(work?.statusSummary, "Infra is preparing the trials.");
    assert.equal(work?.watches[0]?.kind, "ticket-resolved");
    assert.equal(work?.watches[0]?.ticket, "infra-412");
    assert.equal(work?.watches[1]?.project, "audit");
    assert.equal(work?.watches[1]?.phase, "P2");
  });

  it("carries the record's watches, with a snooze only while it holds", () => {
    // Shape of the hub's project view `watches` (tracker cd20697).
    const watch = (id: string, extra: Record<string, unknown>) => ({
      id,
      kind: "pr-merged",
      repo: "Acme/widgets",
      number: 7,
      note: "then test",
      host: "hwc-work",
      at: "2026-11-24T12:00:00-07:00",
      snoozedUntil: "2026-11-25T12:00:00-07:00",
      snoozed: false,
      delivery: null,
      ...extra,
    });
    const work = TrackerHub.workFromHub(
      {
        project: "p",
        watches: [
          watch("a", {}),
          watch("b", { snoozed: true }),
          watch("c", { delivery: "failed" }),
        ],
      },
      context,
    );
    assert.deepStrictEqual(
      work?.watches.map((entry) => [entry.id, entry.snoozedUntil, entry.delivery]),
      [
        // A snooze that has run out is not shown as one.
        ["a", null, null],
        ["b", "2026-11-25T12:00:00-07:00", null],
        ["c", null, "failed"],
      ],
    );
    assert.deepStrictEqual(TrackerHub.workFromHub({ project: "p" }, context)?.watches, []);
  });

  it.effect("cancels a watch through the hub's watch route", () => {
    const hub = hubWith({
      "GET /api/projects/t3-tracker": () => Response.json(project(null)),
      "DELETE /api/v1/watches/t3-tracker": () => Response.json({ schemaVersion: 1 }),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      yield* tracker.updateWatch({ workId: "t3-tracker", watch: "w1", action: "cancel" });
      const writes = hub.sent.filter((request) => request.method !== "GET");
      assert.deepStrictEqual(
        writes.map((request) => [request.method, request.url, request.body]),
        [["DELETE", "/api/v1/watches/t3-tracker", { schemaVersion: 1, watch: "w1" }]],
      );
    }).pipe(Effect.provide(hub.layer));
  });

  const seenLayout = { id: "1", status: "open", title: "Layout", ask: "Choose", comments: 0 };

  it.effect("answers a card on the hub's current revision", () => {
    const hub = hubWith({
      "GET /api/v1/projects/t3-tracker": () => Response.json({ revision: "rev-1" }),
      "GET /api/projects/t3-tracker": () => Response.json(project(null)),
      "POST /api/v1/projects/t3-tracker/cards/1/answer": () => Response.json({ schemaVersion: 1 }),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      yield* tracker.answerCard({
        workId: "t3-tracker",
        card: seenLayout,
        status: "approved",
        comment: "Use the sidebar",
      });

      const write = hub.sent.find((request) => request.method === "POST");
      assert.strictEqual(write?.url, "/api/v1/projects/t3-tracker/cards/1/answer");
      assert.deepStrictEqual(write?.body, {
        schemaVersion: 1,
        expectedRevision: "rev-1",
        status: "approved",
        comment: "Use the sidebar",
      });
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("shows the Tracker HTTP status and top-level authorization reason", () => {
    const hub = hubWith({
      "GET /api/v1/projects/t3-tracker": () => Response.json({ revision: "rev-1" }),
      "GET /api/projects/t3-tracker": () => Response.json(project(null)),
      "POST /api/v1/projects/t3-tracker/cards/1/answer": () =>
        Response.json(
          { code: "unauthorized", reason: "valid Eric caller key required" },
          { status: 401 },
        ),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const error = yield* Effect.flip(
        tracker.answerCard({ workId: "t3-tracker", card: seenLayout, comment: "Answer" }),
      );
      assert.include(error.detail, "HTTP 401: valid Eric caller key required");
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("shows the HTTP status and raw text of a non-JSON batch failure", () => {
    const hub = hubWith({
      "POST /api/v1/answers/batch": () => new Response(" Bad Gateway ", { status: 502 }),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const error = yield* Effect.flip(
        tracker.ackDomainWait({
          domain: "infra",
          project: "t3-tracker",
          key: "wait-1",
          action: "acknowledge",
          text: "Waiting",
        }),
      );
      assert.include(error.detail, "HTTP 502: Bad Gateway");
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("refuses an answer to a card that changed after Eric read it", () => {
    const hub = hubWith({
      "GET /api/v1/projects/t3-tracker": () => Response.json({ revision: "rev-1" }),
      "GET /api/projects/t3-tracker": () => Response.json(project(null)),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const error = yield* Effect.flip(
        tracker.answerCard({
          workId: "t3-tracker",
          card: { ...seenLayout, ask: "Choose one" },
          status: "approved",
          comment: "",
        }),
      );

      assert.strictEqual(error.reason, "cardChanged");
      assert.isFalse(hub.sent.some((request) => request.method === "POST"));
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("retries once on a moved revision, then reports the hub's own reason", () => {
    let answers = 0;
    const hub = hubWith({
      "GET /api/v1/projects/t3-tracker": () => Response.json({ revision: `rev-${answers}` }),
      "GET /api/projects/t3-tracker": () => Response.json(project(null)),
      "POST /api/v1/projects/t3-tracker/cards/1/answer": () => {
        answers += 1;
        return answers === 1
          ? Response.json({ error: { code: "stale-revision" } }, { status: 409 })
          : Response.json(
              { error: { code: "question-needs-answer", detail: "a question needs an answer" } },
              { status: 400 },
            );
      },
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const error = yield* Effect.flip(
        tracker.answerCard({ workId: "t3-tracker", card: seenLayout, status: null, comment: "" }),
      );

      const writes = hub.sent.filter((request) => request.method === "POST");
      assert.deepStrictEqual(
        writes.map((request) => (request.body as { expectedRevision: string }).expectedRevision),
        ["rev-0", "rev-1"],
      );
      assert.strictEqual(error.reason, "refused");
      assert.include(error.detail, "a question needs an answer");
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("posts the selected value and stops retrying when the choices change", () => {
    let moved = false;
    const options = [
      { value: "sidebar", label: "Use a sidebar" },
      { value: "drawer", label: "Use a drawer" },
    ];
    const hub = hubWith({
      "GET /api/v1/projects/t3-tracker": () =>
        Response.json({ revision: moved ? "rev-2" : "rev-1" }),
      "GET /api/projects/t3-tracker": () =>
        Response.json({
          ...project(null),
          cards: [
            {
              ...seenLayout,
              kind: "decision",
              options: moved ? [options[0], { value: "inline", label: "Show inline" }] : options,
              optionsHash: moved ? "choices-v2" : "choices-v1",
            },
          ],
        }),
      "POST /api/v1/projects/t3-tracker/cards/1/answer": () => {
        moved = true;
        return Response.json({ error: { code: "stale-revision" } }, { status: 409 });
      },
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const current = yield* tracker.work({ workId: "t3-tracker" });
      assert.deepStrictEqual(current.cards[0]?.options, options);
      const error = yield* Effect.flip(
        tracker.answerCard({
          workId: "t3-tracker",
          card: { ...seenLayout, optionsHash: "choices-v1" },
          option: "drawer",
          comment: "",
        }),
      );
      assert.strictEqual(error.reason, "cardChanged");
      assert.deepStrictEqual(
        hub.sent.filter((request) => request.method === "POST").map((request) => request.body),
        [{ schemaVersion: 1, expectedRevision: "rev-1", option: "drawer" }],
      );
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("refuses Done deciding while a card Eric never saw is waiting", () => {
    const hub = hubWith({
      "GET /api/v1/projects/t3-tracker": () => Response.json({ revision: "rev-1" }),
      "GET /api/projects/t3-tracker": () => Response.json(project(null)),
      "POST /api/v1/projects/t3-tracker/handoff": () => Response.json({ schemaVersion: 1 }),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const error = yield* Effect.flip(
        tracker.doneDeciding({ workId: "t3-tracker", cards: [seenLayout] }),
      );
      assert.strictEqual(error.reason, "cardChanged");

      yield* tracker.doneDeciding({
        workId: "t3-tracker",
        cards: [seenLayout, { id: "2", status: "done", title: "Old", ask: "Chosen", comments: 0 }],
      });
      const writes = hub.sent.filter((request) => request.method === "POST");
      assert.deepStrictEqual(
        writes.map((request) => request.body),
        [{ schemaVersion: 1, expectedRevision: "rev-1" }],
      );
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("starts an agent on this host and waits for the relay to name its thread", () => {
    let posts = 0;
    const hub = hubWith({
      "POST /api/projects/t3-tracker/start": () => {
        posts += 1;
        return Response.json({
          key: "press-1",
          delivery:
            posts === 1
              ? { id: "d1", state: "pending", host: "hwc-laptop" }
              : { id: "d1", state: "delivered", host: "hwc-laptop", threadId: "thread-new" },
        });
      },
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const start = yield* tracker
        .startAgent({
          workId: "t3-tracker",
          key: "press-1",
          request: "Pick up P2",
          model: { instanceId: "codex" as never, model: "gpt-5.4" },
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");

      assert.deepStrictEqual(yield* Fiber.join(start), {
        host: "hwc-laptop",
        threadId: "thread-new",
      });
      const body = {
        schemaVersion: 1,
        app: "t3",
        mode: "direct",
        host: "hwc-laptop",
        key: "press-1",
        request: "Pick up P2",
        model: { instanceId: "codex", model: "gpt-5.4" },
      };
      // The progress read repeats the same key, so the hub starts nothing new.
      assert.deepStrictEqual(
        hub.sent.map((sent) => sent.body),
        [body, body],
      );
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("says in plain words why the hub refused a start", () => {
    const refusedWith = (status: number, error: unknown) =>
      hubWith({
        "POST /api/projects/t3-tracker/start": () => Response.json({ error }, { status }),
      }).layer;
    const start = Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      return yield* Effect.flip(tracker.startAgent({ workId: "t3-tracker", key: "k" }));
    });
    return Effect.gen(function* () {
      for (const [status, code, words] of [
        [409, "agent-start-pending", "Another agent is already starting"],
        [409, "agent-start-unavailable", "No tracker relay on hwc-laptop can start agents"],
        [409, "agent-model-unavailable", "too old to take a model choice"],
        [400, "bad-start", "refused the start as malformed"],
      ] as const) {
        const error = yield* start.pipe(Effect.provide(refusedWith(status, code)));
        assert.strictEqual(error.reason, "refused");
        assert.include(error.detail, words);
      }
      const missing = yield* start.pipe(Effect.provide(hubWith({}).layer));
      assert.strictEqual(missing.reason, "notFound");
      const failed = yield* start.pipe(
        Effect.provide(
          hubWith({
            "POST /api/projects/t3-tracker/start": () =>
              Response.json({ delivery: { state: "failed", reason: "no workspace" } }),
          }).layer,
        ),
      );
      assert.include(failed.detail, "The agent did not start: no workspace.");
    });
  });

  it.effect("names the live record a thread owns, and fails rather than guess", () => {
    const portfolio = {
      projects: {
        done: { id: "done", status: "complete", thread: { host: "hwc-laptop", threadId: "t1" } },
        live: { id: "live", status: "active", thread: { host: "hwc-laptop", threadId: "t1" } },
        away: { id: "away", status: "active", thread: { host: "hwc-work", threadId: "t2" } },
      },
    };
    const owner = (threadId: string) =>
      Effect.gen(function* () {
        const tracker = yield* TrackerHub.TrackerHub;
        return yield* tracker.threadOwner({ threadId: threadId as never });
      });
    const reachable = hubWith({ "GET /api/portfolio": () => Response.json(portfolio) }).layer;
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* owner("t1").pipe(Effect.provide(reachable)), {
        workId: "live",
      });
      // A thread on another host is not this server's thread.
      assert.deepStrictEqual(yield* owner("t2").pipe(Effect.provide(reachable)), {
        workId: null,
      });
      const down = hubWith({ "GET /api/portfolio": () => null }).layer;
      const error = yield* owner("t1").pipe(Effect.flip, Effect.provide(down));
      assert.strictEqual(error.reason, "unreachable");
    });
  });

  it.effect("reports a missing record as not found", () => {
    const hub = hubWith({});
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const error = yield* Effect.flip(tracker.work({ workId: "gone" }));

      assert.strictEqual(error.reason, "notFound");
    }).pipe(Effect.provide(hub.layer));
  });

  it("files placed threads under their subdomain, lists every subdomain, and lets a record win", () => {
    const portfolio = TrackerHub.portfolioFromHub(
      {
        portfolio: {
          domains: [
            { id: "datax", label: "DataX", subdomains: [{ id: "support", label: "Support" }] },
            { id: "hwc", label: "HWC", subdomains: [] },
          ],
          groups: [],
          projects: {
            w: {
              id: "w",
              status: "active",
              domain: "datax",
              subdomain: "support",
              thread: { host: context.host, threadId: "owned" },
            },
          },
          placements: [
            { host: context.host, threadId: "loose", domain: "datax", subdomain: "support" },
            { host: context.host, threadId: "owned", domain: "home", subdomain: "kitchen" },
            { host: "hwc-work", threadId: "elsewhere", domain: "datax", subdomain: "support" },
          ],
        },
        attention: {},
        observations: {},
      },
      context,
    );
    assert.deepStrictEqual(
      portfolio.threads.map((t) => [t.threadId, t.workId, t.domain, t.subdomain]),
      [
        ["owned", "w", "datax", "support"],
        ["loose", null, "datax", "support"],
      ],
    );
    assert.deepStrictEqual(portfolio.catalogue, [
      { id: "datax", label: "DataX", subdomains: [{ id: "support", label: "Support" }] },
    ]);
    // A hub without the placements route offers no destinations.
    const older = TrackerHub.portfolioFromHub(
      {
        portfolio: { domains: [{ id: "datax", label: "DataX", subdomains: [{ id: "support" }] }] },
        attention: {},
        observations: {},
      },
      context,
    );
    assert.strictEqual(older.catalogue, undefined);
  });

  it.effect("places a thread with no record, and moves the record a thread owns instead", () => {
    const hub = hubWith({
      "GET /api/portfolio": () =>
        Response.json({
          projects: {
            // A record with no domain still owns its conversation, so it is the one that moves.
            w: { id: "w", status: "complete", thread: { host: context.host, threadId: "owned" } },
          },
        }),
      "POST /api/v1/placements": () => Response.json({ schemaVersion: 1, placements: [] }),
      "GET /api/v1/projects/w": () => Response.json({ recordRevision: "rev-7" }),
      "POST /api/v1/projects/w/commands": () => Response.json({ schemaVersion: 1 }),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const target = { domain: "datax", subdomain: "support" };
      yield* tracker.placeThread({ threadId: "loose" as never, title: "SR thread", target });
      yield* tracker.placeThread({ threadId: "loose" as never, title: "SR thread", target: null });
      yield* tracker.placeThread({ threadId: "owned" as never, title: "Owned", target });
      const removal = yield* Effect.flip(
        tracker.placeThread({ threadId: "owned" as never, title: "Owned", target: null }),
      );
      const writes = hub.sent.filter((s) => s.method === "POST").map((s) => [s.url, s.body]);
      assert.deepStrictEqual(writes.slice(0, 2), [
        [
          "/api/v1/placements",
          {
            schemaVersion: 1,
            via: "t3",
            command: {
              type: "place",
              host: context.host,
              threadId: "loose",
              title: "SR thread",
              ...target,
            },
          },
        ],
        [
          "/api/v1/placements",
          {
            schemaVersion: 1,
            via: "t3",
            command: { type: "unplace", host: context.host, threadId: "loose" },
          },
        ],
      ]);
      const [url, body] = writes[2] as [string, Record<string, unknown>];
      assert.strictEqual(url, "/api/v1/projects/w/commands");
      assert.deepStrictEqual(
        { ...body, commandId: typeof body.commandId },
        {
          schemaVersion: 1,
          commandId: "string",
          expectedRecordRevision: "rev-7",
          command: { type: "setMetadata", set: target },
        },
      );
      assert.strictEqual(writes.length, 3, "a work item keeps a subdomain, so nothing is sent");
      assert.strictEqual(removal.reason, "refused");
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("moves the record when a link lands between the read and the placement", () => {
    let reads = 0;
    const hub = hubWith({
      "GET /api/portfolio": () => {
        reads += 1;
        return Response.json({
          projects:
            reads === 1
              ? {}
              : {
                  w: {
                    id: "w",
                    status: "active",
                    domain: "home",
                    thread: { host: context.host, threadId: "t" },
                  },
                },
        });
      },
      "POST /api/v1/placements": () =>
        Response.json(
          { schemaVersion: 1, error: { code: "owned-by-record", detail: "w" } },
          { status: 409 },
        ),
      "GET /api/v1/projects/w": () => Response.json({ recordRevision: "rev-1" }),
      "POST /api/v1/projects/w/commands": () => Response.json({ schemaVersion: 1 }),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      yield* tracker.placeThread({
        threadId: "t" as never,
        title: "T",
        target: { domain: "datax", subdomain: "support" },
      });
      assert.deepStrictEqual(
        hub.sent.filter((s) => s.method === "POST").map((s) => s.url),
        ["/api/v1/placements", "/api/v1/projects/w/commands"],
      );
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("adds a subdomain under its label's id, reusing one already listed", () => {
    const hub = hubWith({
      "GET /api/v1/structure": () =>
        Response.json({
          revision: "s1",
          domains: [{ id: "datax", subdomains: [{ id: "support" }] }],
        }),
      "POST /api/v1/structure": () => Response.json({ schemaVersion: 1, revision: "s2" }),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      assert.deepStrictEqual(
        yield* tracker.createSubdomain({ domain: "datax", label: "Support" }),
        { id: "support" },
      );
      assert.deepStrictEqual(
        yield* tracker.createSubdomain({ domain: "datax", label: "Connector Requests!" }),
        { id: "connector-requests" },
      );
      const refused = yield* Effect.flip(tracker.createSubdomain({ domain: "datax", label: "42" }));
      assert.strictEqual(refused.reason, "refused");
      assert.deepStrictEqual(
        hub.sent.filter((s) => s.method === "POST").map((s) => s.body),
        [
          {
            schemaVersion: 1,
            expectedRevision: "s1",
            via: "t3",
            command: {
              type: "createSubdomain",
              domain: "datax",
              id: "connector-requests",
              label: "Connector Requests!",
            },
          },
        ],
      );
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("starts a train, reports one already on its way, and names a refusal", () => {
    let answer = 0;
    const replies = [
      () => Response.json({ schemaVersion: 1, repo: "nixos", requested: true }, { status: 202 }),
      () =>
        Response.json(
          { schemaVersion: 1, error: { code: "train-running", detail: "running" } },
          { status: 423 },
        ),
      () =>
        Response.json(
          { schemaVersion: 1, error: { code: "invalid-command", detail: "no train for web" } },
          { status: 422 },
        ),
    ];
    const hub = hubWith({
      "POST /api/v1/trains/nixos": () => replies[answer++]!(),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      assert.deepStrictEqual(yield* tracker.runTrain({ repo: "nixos" }), { state: "started" });
      assert.deepStrictEqual(yield* tracker.runTrain({ repo: "nixos" }), { state: "running" });
      const refused = yield* Effect.flip(tracker.runTrain({ repo: "nixos" }));
      assert.strictEqual(refused.reason, "refused");
      assert.match(refused.detail, /no train for web/);
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("switches automatic trains and explains a hub that predates the switch", () => {
    const pulseBody = (trainAutoStart: boolean | undefined) => ({
      domain: "infra",
      decisionSurface: "t3",
      orchestrator: "infra-orchestrator",
      target: null,
      hash: "h-1",
      held: [],
      ...(trainAutoStart === undefined ? {} : { trainAutoStart }),
      digest: {
        groupKey: "domain-pulse:infra",
        title: "Infra pulse",
        decisions: [],
        waits: [],
        acknowledgedWaits: [],
        activeProjects: [],
        moved: [],
        watching: [],
      },
      cursor: null,
    });
    let stored: boolean | undefined = true;
    let upgraded = true;
    const hub = hubWith({
      "POST /api/v1/trains/auto": () => {
        if (upgraded) {
          const body = hub.sent.at(-1)?.body as { autoStart?: boolean } | undefined;
          stored = body?.autoStart === true;
          return Response.json({ schemaVersion: 1, autoStart: stored, changed: true });
        }
        return Response.json(
          {
            schemaVersion: 1,
            error: { code: "invalid-command", detail: "ready: trains run for nixos and harness" },
          },
          { status: 422 },
        );
      },
      "GET /api/v1/domains/infra/pulse": () => Response.json(pulseBody(stored)),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const off = yield* tracker.setTrainAutoStart({ domain: "infra", autoStart: false });
      assert.strictEqual(off.trainAutoStart, false);
      const on = yield* tracker.setTrainAutoStart({ domain: "infra", autoStart: true });
      assert.strictEqual(on.trainAutoStart, true);
      assert.deepStrictEqual(
        hub.sent.filter((s) => s.method === "POST").map((s) => [s.url, s.body]),
        [
          ["/api/v1/trains/auto", { autoStart: false }],
          ["/api/v1/trains/auto", { autoStart: true }],
        ],
      );

      upgraded = false;
      stored = undefined;
      const old = yield* tracker.domainPulse({ domain: "infra" });
      assert.strictEqual(old.trainAutoStart, undefined);
      const refused = yield* Effect.flip(
        tracker.setTrainAutoStart({ domain: "infra", autoStart: false }),
      );
      assert.strictEqual(refused.reason, "refused");
      assert.match(refused.detail, /does not have the automatic trains switch/);
    }).pipe(Effect.provide(hub.layer));
  });

  it.effect("attaches pending release approvals from GET /api/v1/releases to domainPulse", () => {
    const hub = hubWith({
      "GET /api/v1/domains/infra/pulse": () =>
        Response.json({
          domain: "infra",
          decisionSurface: "t3",
          orchestrator: "infra-orchestrator",
          target: null,
          hash: "h-rel",
          held: [],
          digest: {
            groupKey: "domain-pulse:infra",
            title: "Infra pulse",
            decisions: [],
            waits: [],
            acknowledgedWaits: [],
            activeProjects: [],
            moved: [],
            watching: [],
          },
          cursor: null,
        }),
      "GET /api/v1/releases": () =>
        Response.json({
          schemaVersion: 1,
          pending: [
            {
              id: "rel-nixos-5283fa04-5504b5cd",
              repo: "nixos",
              commitSha: "5283fa040ff6dfaf1616f92c3903d7971671008f",
              checksHash: "5504b5cd",
              riskyPaths: ["domains/agents/isolation/index.nix", "flake.nix"],
              summary: "Isolate hwc-work agents",
              status: "pending",
              requestedAt: "2026-12-08T10:57:06-07:00",
            },
            {
              id: "rel-nixos-old",
              repo: "nixos",
              commitSha: "1111111111111111",
              checksHash: "22222222",
              riskyPaths: [],
              summary: "Already decided",
              status: "approved",
              requestedAt: "2026-12-08T09:00:00-07:00",
            },
          ],
          recent: [],
        }),
    });
    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const pulse = yield* tracker.domainPulse({ domain: "infra" });
      assert.deepStrictEqual(pulse.pendingReleases, [
        {
          id: "rel-nixos-5283fa04-5504b5cd",
          repo: "nixos",
          commitSha: "5283fa040ff6dfaf1616f92c3903d7971671008f",
          checksHash: "5504b5cd",
          riskyPaths: ["domains/agents/isolation/index.nix", "flake.nix"],
          summary: "Isolate hwc-work agents",
          status: "pending",
          requestedAt: "2026-12-08T10:57:06-07:00",
        },
      ]);
    }).pipe(Effect.provide(hub.layer));
  });

  it("maps loop fields and prefers hub wait.ask over legacy wait.what", () => {
    const work = TrackerHub.workFromHub(
      {
        project: "loop-demo",
        title: "Loop demo",
        domain: "infra",
        goal: "Ship loop",
        status: "active",
        phases: [
          {
            id: "P1",
            title: "Build",
            status: "next",
            gate: "auto",
            check: "cargo test --locked",
            budget: "3 tries",
            detail: "Rust hub changes",
          },
          {
            id: "P2",
            title: "Review",
            status: "waiting",
            gate: "review",
            wait: { on: "eric", since: "2026-12-04", ask: "Check preview", need: "decide" },
            terminal: true,
          },
          {
            id: "P3",
            title: "Legacy",
            status: "waiting",
            wait: { what: "Old wait text" },
          },
        ],
        cards: [],
        briefs: [],
        clock: { progress: { done: 0, total: 3 } },
      },
      context,
    );

    assert.isNotNull(work);
    if (work === null) return;
    assert.strictEqual(work.phases[0]?.gate, "auto");
    assert.strictEqual(work.phases[0]?.check, "cargo test --locked");
    assert.strictEqual(work.phases[0]?.budget, "3 tries");
    assert.strictEqual(work.phases[0]?.detail, "Rust hub changes");
    assert.strictEqual(work.phases[1]?.gate, "review");
    assert.strictEqual(work.phases[1]?.wait, "Check preview");
    assert.strictEqual(work.phases[2]?.wait, "Old wait text");
  });

  it("parses a live domain pulse payload including nullable orchestrator/target/cursor and counts", () => {
    const pulse = TrackerHub.domainPulseFromHub(
      {
        domain: "infra",
        decisionSurface: "t3",
        orchestrator: null,
        target: null,
        hash: "h-1",
        attentionHash: "a-1",
        counts: {
          active: 14,
          running: 5,
          waitingOnEric: 2,
          blocked: 1,
          prWatch: 2,
          hold: 1,
          idle: 3,
        },
        held: [{ project: "p1", askKey: "p1/c1", title: "Held ask" }],
        digest: {
          groupKey: "domain-pulse:infra",
          title: "Infra pulse",
          decisions: [
            {
              key: "p1/c1",
              project: "p1",
              projectTitle: "Project One",
              cardId: "c1",
              title: "Choose mode",
              question: "Which mode?",
              kind: "choice",
              options: [{ id: "a", label: "Mode A", recommended: true }],
              urgency: "blocking",
              version: "v1",
            },
          ],
          waits: [{ key: "wait:p1/P2", project: "p1", on: "eric", text: "Approve" }],
          acknowledgedWaits: [],
          activeProjects: [
            {
              project: "p1",
              title: "Project One",
              state: "running",
              summary: "Working",
              watches: 1,
            },
          ],
          moved: ["Project One started"],
          watching: ["PR #42"],
        },
        cursor: null,
      },
      context,
    );

    assert.isNotNull(pulse);
    if (pulse === null) return;
    assert.strictEqual(pulse.domain, "infra");
    assert.isNull(pulse.orchestrator);
    assert.isNull(pulse.target);
    assert.isNull(pulse.cursor);
    assert.strictEqual(pulse.attentionHash, "a-1");
    assert.strictEqual(pulse.counts?.active, 14);
    assert.strictEqual(pulse.counts?.running, 5);
    assert.lengthOf(pulse.digest.decisions, 1);
    assert.lengthOf(pulse.held, 1);
  });

  it.effect(
    "answers a domain pulse card with revision guard, free-text override, and autoHandoff",
    () => {
      const pulseBody = {
        domain: "infra",
        decisionSurface: "t3",
        orchestrator: "infra-orchestrator",
        target: { host: "hwc-work", threadId: "t-orch" },
        hash: "h-2",
        attentionHash: "a-2",
        held: [],
        digest: {
          groupKey: "domain-pulse:infra",
          title: "Infra pulse",
          decisions: [],
          waits: [],
          acknowledgedWaits: [],
          activeProjects: [],
          moved: [],
          watching: [],
        },
        cursor: null,
      };
      const hub = hubWith({
        "GET /api/v1/projects/infra-orchestrator": () => Response.json({ revision: "rev-3" }),
        "GET /api/projects/infra-orchestrator": () =>
          Response.json({
            ...project(null),
            project: "infra-orchestrator",
            cards: [
              {
                id: "pick",
                kind: "decision",
                title: "Pick targets",
                ask: "Which ones?",
                status: "open",
                options: [
                  { value: "a", label: "A" },
                  { value: "b", label: "B" },
                ],
                optionsHash: "v1",
              },
            ],
          }),
        "POST /api/v1/projects/infra-orchestrator/cards/pick/answer": () =>
          Response.json({
            schemaVersion: 1,
            revision: "rev-4",
            card: { id: "pick", status: "answered", routing: "none" },
          }),
        "POST /api/v1/projects/infra-orchestrator/handoff": () =>
          Response.json({ schemaVersion: 1 }),
        "GET /api/v1/domains/infra/pulse": () => Response.json(pulseBody),
      });

      return Effect.gen(function* () {
        const tracker = yield* TrackerHub.TrackerHub;
        const updated = yield* tracker.answerDomainCard({
          domain: "infra",
          workId: "infra-orchestrator",
          cardId: "pick",
          expectedVersion: "v1",
          expectedTitle: "Pick targets",
          expectedQuestion: "Which ones?",
          expectedKind: "choice",
          status: "answered",
          comment: "all",
          autoHandoff: true,
        });

        assert.strictEqual(updated.hash, "h-2");
        const posts = hub.sent.filter((request) => request.method === "POST");
        assert.deepStrictEqual(
          posts.map((request) => [request.url, request.body]),
          [
            [
              "/api/v1/projects/infra-orchestrator/cards/pick/answer",
              {
                schemaVersion: 1,
                expectedRevision: "rev-3",
                status: "answered",
                comment: "all",
              },
            ],
            [
              "/api/v1/projects/infra-orchestrator/handoff",
              { schemaVersion: 1, expectedRevision: "rev-4" },
            ],
          ],
        );
      }).pipe(Effect.provide(hub.layer));
    },
  );

  it.effect(
    "maps synthetic approved/rejected on legacy cards, guards question wording, and surfaces handoff refusals",
    () => {
      const pulseBody = {
        domain: "infra",
        decisionSurface: "t3",
        orchestrator: "infra-orchestrator",
        target: null,
        hash: "h-legacy",
        held: [],
        digest: {
          groupKey: "domain-pulse:infra",
          title: "Infra pulse",
          decisions: [],
          waits: [],
          acknowledgedWaits: [],
          activeProjects: [],
          moved: [],
          watching: [],
        },
        cursor: null,
      };
      const hub = hubWith({
        "GET /api/v1/projects/alpha": () => Response.json({ revision: "rev-1" }),
        "GET /api/projects/alpha": () =>
          Response.json({
            ...project(null),
            project: "alpha",
            cards: [
              {
                id: "legacy-dec",
                kind: "decision",
                title: "Ship it?",
                ask: "Ready to deploy?",
                status: "open",
              },
              {
                id: "q1",
                kind: "question",
                title: "Pick name",
                ask: "Updated wording?",
                status: "open",
              },
            ],
          }),
        "POST /api/v1/projects/alpha/cards/legacy-dec/answer": () =>
          Response.json({
            schemaVersion: 1,
            revision: "rev-2",
            card: { id: "legacy-dec", status: "approved", routing: "none" },
          }),
        "POST /api/v1/projects/alpha/handoff": () =>
          Response.json({ error: { code: "stale-revision", detail: "moved" } }, { status: 409 }),
        "GET /api/v1/domains/infra/pulse": () => Response.json(pulseBody),
      });

      return Effect.gen(function* () {
        const tracker = yield* TrackerHub.TrackerHub;
        // 1. Legacy decision without options maps synthetic option "approved" -> status "approved".
        const ok = yield* tracker.answerDomainCard({
          domain: "infra",
          workId: "alpha",
          cardId: "legacy-dec",
          expectedVersion: "",
          expectedTitle: "Ship it?",
          expectedQuestion: "Ready to deploy?",
          expectedKind: "choice",
          option: "approved",
          comment: "",
          autoHandoff: false,
        });
        assert.strictEqual(ok.hash, "h-legacy");
        assert.deepStrictEqual(hub.sent.find((r) => r.method === "POST")?.body, {
          schemaVersion: 1,
          expectedRevision: "rev-1",
          status: "approved",
        });

        // 2. Changed question wording (including exact fingerprint mismatch) is refused as cardChanged before posting.
        const changed = yield* Effect.flip(
          tracker.answerDomainCard({
            domain: "infra",
            workId: "alpha",
            cardId: "q1",
            expectedVersion: "",
            expectedFingerprint: "0000000000000000000000000000000000000000000000000000000000000000",
            expectedTitle: "Pick name",
            expectedQuestion: "Updated wording?…",
            expectedKind: "question",
            comment: "Aurora",
          }),
        );
        assert.strictEqual(changed.reason, "cardChanged");

        // 3. Handoff refusal is surfaced clearly instead of silently swallowed.
        const handoffErr = yield* Effect.flip(
          tracker.answerDomainCard({
            domain: "infra",
            workId: "alpha",
            cardId: "legacy-dec",
            expectedVersion: "",
            option: "approved",
            comment: "",
            autoHandoff: true,
          }),
        );
        assert.strictEqual(handoffErr.reason, "refused");
        assert.include(handoffErr.detail, "Your answer was saved, but notifying the agent failed");
      }).pipe(Effect.provide(hub.layer));
    },
  );

  it.effect("acknowledges and unacknowledges domain pulse waits with stale guards", () => {
    const pulseBody = {
      domain: "infra",
      decisionSurface: "t3",
      orchestrator: "infra-orchestrator",
      target: null,
      hash: "h-3",
      held: [],
      digest: {
        groupKey: "domain-pulse:infra",
        title: "Infra pulse",
        decisions: [],
        waits: [],
        acknowledgedWaits: [],
        activeProjects: [],
        moved: [],
        watching: [],
      },
      cursor: null,
    };
    let refused = false;
    const hub = hubWith({
      "POST /api/v1/answers/batch": () =>
        Response.json({
          results: [],
          waitResults: [
            refused
              ? { ok: false, error: { code: "refused", detail: { code: "ack-changed" } } }
              : { ok: true },
          ],
        }),
      "GET /api/v1/domains/infra/pulse": () => Response.json(pulseBody),
    });

    return Effect.gen(function* () {
      const tracker = yield* TrackerHub.TrackerHub;
      const result = yield* tracker.ackDomainWait({
        domain: "infra",
        project: "alpha",
        key: "wait:alpha/P2",
        action: "acknowledge",
        text: "Review preview",
      });

      assert.strictEqual(result.hash, "h-3");
      refused = true;
      const staleError = yield* Effect.flip(
        tracker.ackDomainWait({
          domain: "infra",
          project: "alpha",
          key: "wait:alpha/P2",
          action: "unacknowledge",
          acknowledgedUntil: "2026-12-08T05:30:00Z",
        }),
      );
      assert.strictEqual(staleError.reason, "cardChanged");

      const posts = hub.sent.filter((request) => request.method === "POST");
      assert.deepStrictEqual(
        posts.map((request) => [request.url, request.body]),
        [
          [
            "/api/v1/answers/batch",
            {
              answers: [],
              waitActions: [
                {
                  project: "alpha",
                  key: "wait:alpha/P2",
                  action: "acknowledge",
                  text: "Review preview",
                  comment: null,
                  actionId: "ddw-81d3a43bf92be5b9609bc0932fa8fb5f",
                },
              ],
            },
          ],
          [
            "/api/v1/answers/batch",
            {
              answers: [],
              waitActions: [
                {
                  project: "alpha",
                  key: "wait:alpha/P2",
                  action: "unacknowledge",
                  acknowledgedUntil: "2026-12-08T05:30:00Z",
                  comment: null,
                  actionId: "ddw-3a744f02fb53798ad718909a00b4a732",
                },
              ],
            },
          ],
        ],
      );
    }).pipe(Effect.provide(hub.layer));
  });

  it("keeps valid Pulse views and refuses negative or malformed figures", () => {
    const panel = { title: "Waiting", source: "tickets", filter: "claimed" } as const;
    const outcome = {
      project: "alpha",
      label: "Repair",
      date: "2026-12-13",
      runs: 2,
      retries: 1,
      delegates: 0,
      tokens: 992,
      usd: null,
      partial: true,
    };
    const pulse = TrackerHub.domainPulseFromHub(
      {
        domain: "infra",
        digest: {
          panels: [{ ...panel, source: "html" }, ...Array.from({ length: 6 }, () => panel)],
          outcomes: [{ ...outcome, usd: -2 }, ...Array.from({ length: 12 }, () => outcome)],
        },
      },
      context,
    );
    assert.deepStrictEqual(
      pulse?.digest.panels,
      Array.from({ length: 6 }, () => panel),
    );
    assert.deepStrictEqual(
      pulse?.digest.outcomes,
      Array.from({ length: 12 }, () => outcome),
    );
    assert.strictEqual(pulse?.digest.insightsIncomplete, true);
  });

  it("parses sweepActive and ticketCounts.urgent on domainPulse", () => {
    const pulse = TrackerHub.domainPulseFromHub(
      {
        domain: "datax",
        decisionSurface: "t3",
        orchestrator: "datax-orchestrator",
        target: { host: "hwc-work", threadId: "t-datax" },
        hash: "h-1",
        sweepActive: true,
        tickets: [{ id: "datax-1", status: "open", title: "Urgent defect", urgent: true }],
        ticketCounts: { open: 1, owned: 0, claimed: 0, urgent: 1, total: 1 },
        held: [],
        digest: {
          groupKey: "domain-pulse:datax",
          title: "DataX pulse",
          decisions: [],
          waits: [],
          acknowledgedWaits: [],
          activeProjects: [],
          moved: [],
          watching: [],
        },
        cursor: null,
      },
      context,
    );
    assert.ok(pulse !== null);
    assert.strictEqual(pulse.sweepActive, true);
    assert.strictEqual(pulse.ticketCounts?.urgent, 1);
  });

  it("keeps a finished sweep's start, tally and hold reason, dropping malformed tallies (infra-371)", () => {
    const base = {
      domain: "infra",
      decisionSurface: "t3",
      orchestrator: "infra-orchestrator",
      target: null,
      hash: "h-1",
      held: [],
      digest: {
        groupKey: "domain-pulse:infra",
        title: "Infra pulse",
        decisions: [],
        waits: [],
        acknowledgedWaits: [],
        activeProjects: [],
        moved: [],
        watching: [],
      },
      cursor: null,
    };
    const pulse = TrackerHub.domainPulseFromHub(
      {
        ...base,
        sweepOutcome: {
          status: "completed",
          at: "2026-12-11T08:54:31-07:00",
          startedAt: "2026-12-11T08:54:31-07:00",
          assigned: 3,
          open: 30,
          reason: " Held 30: Codex at weekly quota until Dec 16 ",
        },
      },
      context,
    );
    assert.ok(pulse !== null);
    assert.deepStrictEqual(pulse.sweepOutcome, {
      status: "completed",
      at: "2026-12-11T08:54:31-07:00",
      startedAt: "2026-12-11T08:54:31-07:00",
      assigned: 3,
      open: 30,
      reason: "Held 30: Codex at weekly quota until Dec 16",
    });

    const malformed = TrackerHub.domainPulseFromHub(
      {
        ...base,
        sweepOutcome: {
          status: "delivered",
          at: "2026-12-11T08:54:31-07:00",
          assigned: -1,
          open: "30",
        },
      },
      context,
    );
    assert.deepStrictEqual(malformed?.sweepOutcome, {
      status: "delivered",
      at: "2026-12-11T08:54:31-07:00",
    });

    const running = TrackerHub.domainPulseFromHub(
      {
        ...base,
        sweepActive: true,
        sweepOutcome: { status: "completed", at: "2026-12-11T08:54:31-07:00" },
      },
      context,
    );
    assert.strictEqual(running?.sweepOutcome, undefined);
  });

  it("parses holds and ticket activity, dropping malformed entries", () => {
    const base = {
      domain: "datax",
      decisionSurface: "t3",
      orchestrator: "datax-orchestrator",
      target: null,
      hash: "h-1",
      held: [],
      digest: {
        groupKey: "domain-pulse:datax",
        title: "DataX pulse",
        decisions: [],
        waits: [],
        acknowledgedWaits: [],
        activeProjects: [],
        moved: [],
        watching: [],
      },
      cursor: null,
    };
    const pulse = TrackerHub.domainPulseFromHub(
      {
        ...base,
        tickets: [
          {
            id: "datax-1",
            status: "owned",
            title: "A",
            activity: "working",
            ownerSummary: "On it",
          },
          { id: "datax-2", status: "open", title: "B", activity: "bogus" },
          { id: "datax-3", status: "owned", title: "C", owner: "fix-c", activity: "unknown" },
          { id: "datax-4", status: "owned", title: "D", owner: "fix-d", activity: "queued" },
          { id: "datax-5", status: "blocked", title: "E", activity: "blocked" },
        ],
        sweepActive: true,
        sweepState: "queued",
        ticketCounts: {
          open: 1,
          owned: 3,
          claimed: 0,
          blocked: 1,
          total: 5,
          activity: { working: 1, triaging: 1, unknown: 1, queued: 1, blocked: 1, bogus: "x" },
        },
        holds: {
          watchesTruncated: true,
          trains: [
            {
              repo: "nixos",
              start: "count",
              threshold: 5,
              idleWaitSeconds: 600,
              turnsUnknown: true,
              waiting: 2,
              inFlight: 0,
              items: [
                {
                  state: "waiting",
                  item: "p1",
                  title: "P1",
                  hosts: ["hwc-work", ""],
                  ageSec: 60,
                  since: "2026-12-10T10:00:00Z",
                  ownerTitle: "Fix P1",
                  runId: "fleet-20261210T095900-603",
                  retryOf: {
                    state: "dropped",
                    head: "5265557e1126",
                    reason: "breaks gate",
                    at: null,
                  },
                },
                { state: "waiting", title: "no item" },
              ],
            },
            { items: [] },
          ],
          trainRun: {
            train: "fleet",
            id: "fleet-20261210T095900-603",
            startedAt: "2026-12-10T09:59:00-07:00",
            stage: "gate4-hwc-work",
            stageAt: "",
          },
          trainDrops: [
            {
              state: "dropped",
              item: "p3",
              title: "P3",
              repo: "tracker",
              branch: "fix-p3",
              head: "5265557e1126",
              reason: "breaks tracker-rust-contracts (the tracker gate)",
              runId: "fleet-20261210T091400-111",
              at: "2026-12-10T09:16:00-07:00",
              ageSec: 120,
            },
            { state: "dropped", repo: "tracker" },
          ],
          watches: [
            {
              id: "pr-a-b-1-on-prod-served",
              kind: "pr-deployed",
              item: "datax-orchestrator",
              itemTitle: "DataX Orchestrator",
              repo: "a/b",
              number: 1,
              branch: "prod",
              served: "datax-web",
              note: "Verify served build",
              fromProject: "fix-x",
              ownerTitle: "DataX Orchestrator",
              host: "hwc-work",
              unlinked: true,
              snoozedUntil: null,
            },
            { id: "", kind: "pr-merged", item: "x" },
          ],
          soaks: [
            {
              project: "p2",
              projectTitle: "P2",
              on: "external",
              until: "2026-12-12",
              severity: "red",
              where: "hwc-server",
              next: [
                { id: "P3", title: "Then", status: "next" },
                { id: "P4", status: "waiting", on: "eric", until: "2026-12-20", gate: "eric" },
              ],
            },
            { severity: "amber" },
          ],
        },
      },
      context,
    );
    assert.ok(pulse !== null);
    assert.strictEqual(pulse.tickets?.[0]?.activity, "working");
    assert.strictEqual(pulse.tickets?.[0]?.ownerSummary, "On it");
    assert.strictEqual(pulse.tickets?.[1]?.activity, undefined);
    assert.strictEqual(pulse.tickets?.[2]?.activity, "unknown");
    assert.strictEqual(pulse.tickets?.[3]?.activity, "queued");
    assert.strictEqual(encodePulse(pulse).tickets?.[2]?.activity, "unknown");
    assert.strictEqual(encodePulse(pulse).ticketCounts?.blocked, 1);
    assert.deepStrictEqual(pulse.holds?.trains, [
      {
        repo: "nixos",
        start: "count",
        threshold: 5,
        idleWaitSeconds: 600,
        turnsUnknown: true,
        waiting: 2,
        inFlight: 0,
        items: [
          {
            state: "waiting",
            item: "p1",
            title: "P1",
            hosts: ["hwc-work"],
            ageSec: 60,
            since: "2026-12-10T10:00:00Z",
            ownerTitle: "Fix P1",
            runId: "fleet-20261210T095900-603",
            retryOf: { state: "dropped", head: "5265557e1126", reason: "breaks gate" },
          },
        ],
      },
    ]);
    assert.deepStrictEqual(pulse.holds?.trainRun, {
      train: "fleet",
      id: "fleet-20261210T095900-603",
      startedAt: "2026-12-10T09:59:00-07:00",
      stage: "gate4-hwc-work",
    });
    assert.deepStrictEqual(pulse.holds?.trainDrops, [
      {
        state: "dropped",
        item: "p3",
        title: "P3",
        repo: "tracker",
        branch: "fix-p3",
        head: "5265557e1126",
        reason: "breaks tracker-rust-contracts (the tracker gate)",
        runId: "fleet-20261210T091400-111",
        at: "2026-12-10T09:16:00-07:00",
        ageSec: 120,
      },
    ]);
    assert.deepStrictEqual(pulse.holds?.watches, [
      {
        id: "pr-a-b-1-on-prod-served",
        kind: "pr-deployed",
        item: "datax-orchestrator",
        itemTitle: "DataX Orchestrator",
        repo: "a/b",
        branch: "prod",
        served: "datax-web",
        note: "Verify served build",
        fromProject: "fix-x",
        ownerTitle: "DataX Orchestrator",
        host: "hwc-work",
        unlinked: true,
        number: 1,
      },
    ]);
    assert.strictEqual(pulse.holds?.watchesTruncated, true);
    assert.strictEqual(pulse.sweepState, "queued");
    assert.deepStrictEqual(pulse.ticketCounts?.activity, {
      working: 1,
      triaging: 1,
      unknown: 1,
      queued: 1,
    });
    assert.strictEqual(pulse.holds?.soaks[0]?.where, "hwc-server");
    assert.strictEqual(pulse.holds?.soaks.length, 1);
    assert.strictEqual(pulse.holds?.soaks[0]?.severity, "red");
    assert.deepStrictEqual(pulse.holds?.soaks[0]?.next, [
      { id: "P3", title: "Then", status: "next" },
      { id: "P4", status: "waiting", on: "eric", until: "2026-12-20", gate: "eric" },
    ]);

    const older = TrackerHub.domainPulseFromHub(
      {
        ...base,
        tickets: [{ id: "datax-5", status: "owned", title: "E", owner: "fix-e" }],
        ticketCounts: { open: 0, owned: 1, claimed: 0, total: 1 },
        ticketsTruncated: true,
      },
      context,
    );
    assert.ok(older !== null);
    assert.strictEqual(older.holds, undefined);
    assert.strictEqual(older.tickets?.[0]?.activity, undefined);
    assert.strictEqual(older.ticketCounts?.activity, undefined);
    assert.strictEqual(encodePulse(older).ticketCounts?.blocked, undefined);
    assert.strictEqual(older.ticketsTruncated, true);
  });

  it.effect(
    "investigateTickets maps queued, busy, empty, cooldown, blocked, and 404 outcomes",
    () => {
      const replies: Array<Response> = [
        Response.json({ eligible: true, reason: null, openCount: 4, wake: { key: "w1" } }),
        Response.json({ eligible: false, reason: "orchestrator-delivery-pending", openCount: 4 }),
        Response.json({ eligible: false, reason: "orchestrator-thread-busy", openCount: 4 }),
        Response.json({ eligible: false, reason: "no-open-tickets", openCount: 0 }),
        Response.json({ eligible: false, reason: "wake-cooldown", openCount: 2 }),
        Response.json({ eligible: false, reason: "host-capacity-exhausted", openCount: 3 }),
        Response.json(
          { error: { code: "no-such-domain", detail: "no-such-domain" } },
          { status: 404 },
        ),
        new Response("", { status: 404 }),
      ];
      let index = 0;
      const hub = hubWith({
        "POST /api/v1/domains/scout/tickets/investigate": () => replies[index++]!,
      });

      return Effect.gen(function* () {
        const tracker = yield* TrackerHub.TrackerHub;
        assert.deepStrictEqual(yield* tracker.investigateTickets({ domain: "scout" }), {
          state: "queued",
          reason: null,
          openCount: 4,
        });
        assert.deepStrictEqual(yield* tracker.investigateTickets({ domain: "scout" }), {
          state: "alreadyRunning",
          reason: "orchestrator-delivery-pending",
          openCount: 4,
        });
        assert.deepStrictEqual(yield* tracker.investigateTickets({ domain: "scout" }), {
          state: "alreadyRunning",
          reason: "orchestrator-thread-busy",
          openCount: 4,
        });
        assert.deepStrictEqual(yield* tracker.investigateTickets({ domain: "scout" }), {
          state: "noOpenTickets",
          reason: "no-open-tickets",
          openCount: 0,
        });
        assert.deepStrictEqual(yield* tracker.investigateTickets({ domain: "scout" }), {
          state: "coolingDown",
          reason: "wake-cooldown",
          openCount: 2,
        });
        assert.deepStrictEqual(yield* tracker.investigateTickets({ domain: "scout" }), {
          state: "blocked",
          reason: "host-capacity-exhausted",
          openCount: 3,
        });
        const missingDomain = yield* Effect.flip(tracker.investigateTickets({ domain: "scout" }));
        assert.strictEqual(missingDomain.reason, "notFound");
        const olderHub = yield* Effect.flip(tracker.investigateTickets({ domain: "scout" }));
        assert.strictEqual(olderHub.reason, "refused");
        assert.include(olderHub.detail, "does not support ticket investigation yet");
      }).pipe(Effect.provide(hub.layer));
    },
  );
});

describe("native ticket reads (infra-269)", () => {
  const portfolio = {
    projects: {
      "datax-orchestrator": {
        id: "datax-orchestrator",
        domain: "datax",
        status: "active",
        thread: { host: "hwc-work", threadId: "pinned" },
        backgroundThread: { host: "hwc-work", threadId: "bg-datax" },
      },
      "workbench-fix": {
        id: "workbench-fix",
        domain: "workbench",
        status: "active",
        thread: { host: "hwc-home", threadId: "home-thread" },
      },
      "old-infra": {
        id: "old-infra",
        domain: "infra",
        status: "complete",
        thread: { host: "hwc-work", threadId: "bg-datax" },
      },
    },
  };

  it("finds a thread's domains through its live records, hidden background threads included", () => {
    assert.deepStrictEqual(TrackerHub.threadDomainsFromHub(portfolio, "hwc-work", "bg-datax"), [
      "datax",
    ]);
    assert.deepStrictEqual(TrackerHub.threadDomainsFromHub(portfolio, "hwc-work", "pinned"), [
      "datax",
    ]);
    assert.deepStrictEqual(TrackerHub.threadDomainsFromHub(portfolio, "hwc-home", "home-thread"), [
      "workbench",
    ]);
    // The same thread id on another host is another thread.
    assert.deepStrictEqual(
      TrackerHub.threadDomainsFromHub(portfolio, "hwc-work", "home-thread"),
      [],
    );
  });

  it("redirects retired foreground owners only while unambiguous on this host", () => {
    const active = {
      status: "active",
      thread: { host: "work", threadId: "new", earlier: ["old"] },
    };
    const lookup = (extra: unknown) =>
      TrackerHub.scheduledTaskSuccessorFromHub({ projects: { active, extra } }, "work", "old");
    assert.strictEqual(lookup(null), "new");
    assert.strictEqual(lookup({ thread: { host: "work", threadId: "old" } }), null);
    assert.strictEqual(lookup({ thread: { ...active.thread, threadId: "other" } }), undefined);
  });

  it("names the live background thread that replaced an earlier one, and only that", () => {
    const folio = {
      projects: {
        lane: {
          status: "active",
          backgroundThread: {
            host: "hwc-work",
            threadId: "bg-current",
            earlier: ["bg-first", "bg-second"],
          },
        },
        closed: {
          status: "complete",
          backgroundThread: { host: "hwc-work", threadId: "bg-closed", earlier: ["bg-dead"] },
        },
        plain: { status: "active", backgroundThread: { host: "hwc-work", threadId: "bg-plain" } },
      },
    };
    for (const old of ["bg-first", "bg-second"]) {
      assert.strictEqual(
        TrackerHub.scheduledTaskSuccessorFromHub(folio, "hwc-work", old),
        "bg-current",
      );
    }
    // A known retired thread from a finished record has no live destination.
    assert.strictEqual(
      TrackerHub.scheduledTaskSuccessorFromHub(folio, "hwc-work", "bg-dead"),
      undefined,
    );
    // The current thread, unrelated threads, and other hosts need no redirect.
    for (const [host, threadId] of [
      ["hwc-work", "bg-current"],
      ["hwc-work", "thread:unrelated"],
      ["hwc-work", "bg-plain"],
      ["hwc-home", "bg-first"],
    ] as const) {
      assert.strictEqual(TrackerHub.scheduledTaskSuccessorFromHub(folio, host, threadId), null);
    }

    const bg = (slug: string, n: number) =>
      `tracker-bg-${slug}-00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
    const longPrefix = "dx1-agent-22mx6tqupiur-jy2bzegnljqptur6nucf--7b2";
    const longA = `${longPrefix}8ad01`;
    const longB = `${longPrefix}9be02`;
    const rotated = {
      projects: {
        "datax-orchestrator": {
          id: "datax-orchestrator",
          status: "active",
          backgroundThread: {
            host: "hwc-work",
            threadId: bg("datax-orchestrator", 35),
            earlier: Array.from({ length: 32 }, (_, index) => bg("datax-orchestrator", index + 3)),
          },
        },
        datax: {
          id: "datax",
          status: "active",
          backgroundThread: { host: "hwc-work", threadId: bg("datax", 9) },
        },
        "personal-orchestrator": {
          id: "personal-orchestrator",
          status: "active",
          backgroundThread: {
            host: "hwc-home",
            threadId: bg("personal-orchestrator", 4),
            earlier: [bg("personal-orchestrator", 3)],
          },
        },
        "scout-orchestrator": {
          id: "scout-orchestrator",
          status: "superseded",
          backgroundThread: {
            host: "hwc-work",
            threadId: bg("scout-orchestrator", 40),
            earlier: Array.from({ length: 32 }, (_, index) => bg("scout-orchestrator", index + 8)),
          },
        },
        "unlinked-orchestrator": {
          id: "unlinked-orchestrator",
          status: "active",
          backgroundThread: null,
        },
        [longA]: {
          id: longA,
          status: "active",
          backgroundThread: {
            host: "hwc-work",
            threadId: bg(longPrefix, 50),
            earlier: [bg(longPrefix, 49)],
          },
        },
        [longB]: {
          id: longB,
          status: "complete",
          backgroundThread: null,
        },
      },
    };
    assert.strictEqual(
      TrackerHub.scheduledTaskSuccessorFromHub(rotated, "hwc-work", bg("datax-orchestrator", 0)),
      bg("datax-orchestrator", 35),
    );
    assert.strictEqual(
      TrackerHub.scheduledTaskSuccessorFromHub(rotated, "hwc-work", bg("datax", 0)),
      bg("datax", 9),
    );
    assert.strictEqual(
      TrackerHub.scheduledTaskSuccessorFromHub(rotated, "hwc-work", bg("datax-orchestrator", 35)),
      null,
    );
    assert.strictEqual(
      TrackerHub.scheduledTaskSuccessorFromHub(rotated, "hwc-home", bg("personal-orchestrator", 0)),
      bg("personal-orchestrator", 4),
    );
    assert.strictEqual(
      TrackerHub.scheduledTaskSuccessorFromHub(rotated, "hwc-work", bg(longPrefix, 49)),
      bg(longPrefix, 50),
    );
    for (const retiredWithoutDestination of [
      bg("scout-orchestrator", 0),
      bg("scout-orchestrator", 40),
      bg("personal-orchestrator", 0),
      bg("unlinked-orchestrator", 0),
      bg("missing-orchestrator", 0),
      bg(longPrefix, 0),
    ]) {
      assert.strictEqual(
        TrackerHub.scheduledTaskSuccessorFromHub(rotated, "hwc-work", retiredWithoutDestination),
        undefined,
      );
    }
  });

  it("reads a ticket summary and refuses one without an id, title or domain", () => {
    assert.deepStrictEqual(
      TrackerHub.ticketFromHub({
        schemaVersion: 1,
        ticket: { id: "infra-269", title: "Links", domain: "infra", status: "owned", check: "x" },
      }),
      { id: "infra-269", title: "Links", domain: "infra", status: "owned" },
    );
    assert.strictEqual(
      TrackerHub.ticketFromHub({ ticket: { id: "infra-269", title: "Links" } }),
      null,
    );
  });

  it("decodes pulse permissionGrants with ISO timestamps and optional thread links", () => {
    const pulse = TrackerHub.domainPulseFromHub(
      {
        domain: "infra",
        decisionSurface: "t3",
        orchestrator: "infra-orch",
        target: null,
        hash: "h1",
        held: [],
        permissionGrants: [
          {
            grantId: "pg_1234",
            enforcer: "firestore-broker",
            action: "write",
            resource: "projects/p/databases/(default)/documents/a/b",
            scopeHash: "hash-1",
            ttlSeconds: 300,
            maxUses: 1,
            uses: 0,
            reason: "Smoke test",
            status: "pending",
            threadId: "thread-child",
            host: "hwc-work",
            domain: "infra",
            project: "in-chat-agent-permissions",
            projectTitle: "Approve blocked agent actions in T3 chat",
            threadLink: "t3-thread://v2/env-1/thread-child",
            createdAt: 1796850000,
            approvedAt: null,
            expiresAt: null,
            deniedAt: null,
            revokedAt: null,
            decidedBy: null,
          },
        ],
        digest: {
          groupKey: "infra",
          title: "Infra",
          decisions: [],
          waits: [],
          acknowledgedWaits: [],
          activeProjects: [],
          moved: [],
          watching: [],
        },
        cursor: null,
      },
      context,
    );

    assert.isNotNull(pulse);
    assert.deepStrictEqual(pulse?.permissionGrants, [
      {
        id: "pg_1234",
        enforcer: "firestore-broker",
        action: "write",
        resource: "projects/p/databases/(default)/documents/a/b",
        scopeHash: "hash-1",
        ttlSeconds: 300,
        maxUses: 1,
        uses: 0,
        reason: "Smoke test",
        status: "pending",
        threadId: "thread-child",
        host: "hwc-work",
        domain: "infra",
        project: "in-chat-agent-permissions",
        projectTitle: "Approve blocked agent actions in T3 chat",
        threadLink: "t3-thread://v2/env-1/thread-child",
        createdAt: DateTime.formatIso(DateTime.makeUnsafe(1796850000 * 1000)),
        expiresAt: null,
        decidedBy: null,
        decidedAt: null,
        revokedAt: null,
      },
    ]);
  });
});
