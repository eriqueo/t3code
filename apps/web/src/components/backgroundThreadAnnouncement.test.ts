import { RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type BackgroundThreadMemory,
  type BackgroundThreadSnapshot,
  nextBackgroundThreadAnnouncement,
  resolveBackgroundThreadRunStatus,
} from "./backgroundThreadAnnouncement";

const firstRun = RunId.make("run-1");
const secondRun = RunId.make("run-2");

function thread(
  key: string,
  title: string,
  state: Partial<Omit<BackgroundThreadSnapshot, "key" | "title">> = {},
): BackgroundThreadSnapshot {
  return {
    key,
    title,
    request: null,
    requestId: null,
    runId: firstRun,
    runStatus: "running",
    activeRunId: null,
    snoozed: false,
    ...state,
  };
}
const login = (state?: Partial<BackgroundThreadSnapshot>) =>
  thread("env:login", "Fix login redirect", state);
const docs = (state?: Partial<BackgroundThreadSnapshot>) =>
  thread("env:docs", "Update docs", state);

function speak(
  frames: ReadonlyArray<{
    readonly threads: ReadonlyArray<BackgroundThreadSnapshot>;
    readonly open?: string;
  }>,
) {
  let memory: BackgroundThreadMemory = new Map();
  const spoken: string[] = [];
  for (const frame of frames) {
    const result = nextBackgroundThreadAnnouncement(memory, frame.threads, frame.open ?? null);
    memory = result.memory;
    if (result.announcement !== null) spoken.push(result.announcement);
  }
  return spoken;
}

describe("nextBackgroundThreadAnnouncement", () => {
  it("names the thread with the same words the open thread uses", () => {
    expect(
      speak([
        { threads: [login()] },
        { threads: [login({ request: "approval" })] },
        { threads: [login()] },
        { threads: [login({ request: "input" })] },
        { threads: [login({ runStatus: "completed" })] },
        { threads: [login({ runId: secondRun, runStatus: "failed" })] },
        { threads: [login({ runId: RunId.make("run-3"), runStatus: "interrupted" })] },
      ]),
    ).toEqual([
      "Needs approval: Fix login redirect",
      "Needs your input: Fix login redirect",
      "Done: Fix login redirect",
      "Failed: Fix login redirect",
      "Stopped: Fix login redirect",
    ]);
  });

  it("announces each run's ending once", () => {
    expect(
      speak([
        { threads: [login()] },
        { threads: [login({ runStatus: "completed" })] },
        // Marking the thread unread or renaming it changes nothing about the run.
        { threads: [login({ runStatus: "completed", title: "Fix the login redirect" })] },
        // The next run can finish between two updates, so it never looks busy here.
        { threads: [login({ runId: secondRun, runStatus: "completed" })] },
        { threads: [login({ runId: RunId.make("run-3"), runStatus: "rolled_back" })] },
      ]),
    ).toEqual(["Done: Fix login redirect", "Done: Fix login redirect"]);
  });

  it("stays quiet for threads it sees for the first time, like on launch or reconnect", () => {
    expect(
      speak([
        { threads: [login({ runStatus: "completed" }), docs({ request: "approval" })] },
        { threads: [login({ runStatus: "completed" }), docs({ request: "approval" })] },
        // The environment drops out while it resyncs, then comes back changed.
        { threads: [] },
        {
          threads: [
            login({ runId: secondRun, runStatus: "failed" }),
            docs({ runStatus: "completed" }),
          ],
        },
      ]),
    ).toEqual([]);
  });
});

describe("resolveBackgroundThreadRunStatus", () => {
  const threadStatus = (overrides?: {
    readonly status?: "completed" | "failed" | "interrupted";
    readonly pendingBackgroundTasks?: ReadonlyArray<{
      readonly taskId: string;
      readonly kind: "command" | "monitor" | "subagent" | "background_task";
      readonly awaited?: true;
    }>;
    readonly latestRunBackgroundWake?: boolean;
    readonly latestRunStopRequested?: boolean;
    readonly latestRunQuiet?: boolean;
  }) => {
    const pendingBackgroundTasks = overrides?.pendingBackgroundTasks ?? [];
    return resolveBackgroundThreadRunStatus({
      latestRun: { status: overrides?.status ?? "completed" },
      pendingBackgroundTasks,
      source: {
        pendingBackgroundTasks,
        latestRunBackgroundWake: overrides?.latestRunBackgroundWake ?? false,
        latestRunStopRequested: overrides?.latestRunStopRequested ?? false,
        ...(overrides?.latestRunQuiet === undefined
          ? {}
          : { latestRunQuiet: overrides.latestRunQuiet }),
      },
    });
  };

  it("suppresses Done while awaited background work or a monitor wake holds completion, or when stop was requested", () => {
    const heldCases = [
      { latestRunStopRequested: true },
      { latestRunQuiet: true },
      { pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" as const }] },
      {
        pendingBackgroundTasks: [
          { taskId: "cmd-1", kind: "command" as const, awaited: true as const },
        ],
      },
      {
        latestRunBackgroundWake: true,
        pendingBackgroundTasks: [{ taskId: "mon-1", kind: "monitor" as const }],
      },
    ];
    for (const input of heldCases) {
      expect(threadStatus(input)).toBeNull();
    }
  });

  it("still announces a quiet run's failure", () => {
    expect(threadStatus({ status: "failed", latestRunQuiet: true })).toBe("failed");
  });

  it("keeps Done for unawaited background work and keeps non-completed outcomes", () => {
    expect(
      threadStatus({
        pendingBackgroundTasks: [{ taskId: "cmd-1", kind: "command" }],
      }),
    ).toBe("completed");
    expect(
      threadStatus({
        latestRunBackgroundWake: false,
        pendingBackgroundTasks: [{ taskId: "mon-1", kind: "monitor" }],
      }),
    ).toBe("completed");
    expect(
      threadStatus({
        status: "failed",
        pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
      }),
    ).toBe("failed");
    expect(
      threadStatus({
        status: "interrupted",
        latestRunStopRequested: true,
      }),
    ).toBe("interrupted");
  });
});
