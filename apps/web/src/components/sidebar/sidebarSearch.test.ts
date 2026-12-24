import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { searchSidebarThreads } from "./sidebarSearch";

const localEnvironmentId = EnvironmentId.make("environment-local");

describe("searchSidebarThreads", () => {
  const searchThread = (id: string, title: string, latestUserMessageAt: string) => ({
    environmentId: localEnvironmentId,
    id: ThreadId.make(id),
    title,
    branch: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: latestUserMessageAt,
    latestUserMessageAt,
    opens: null,
  });
  const threads = [
    searchThread("thread-1", "Fix workspace search", "2026-10-20T00:00:00.000Z"),
    searchThread("thread-2", "Review providers", "2026-10-22T00:00:00.000Z"),
    searchThread("thread-3", "WORKTREE cleanup", "2026-09-01T00:00:00.000Z"),
    searchThread("thread-4", "Homework notes", "2026-10-22T00:00:00.000Z"),
  ];
  const now = Date.parse("2026-10-23T00:00:00.000Z");
  const contentKeys = (...ids: ReadonlyArray<string>) =>
    new Set(
      ids.map((id) =>
        threadSearchMatchKey({ environmentId: localEnvironmentId, threadId: ThreadId.make(id) }),
      ),
    );

  it("finds a tracked row by its sidebar title and internal ID", () => {
    const tv = searchThread("tv", "fix-infra-361-tv-selfcheck", "2026-10-20T00:00:00.000Z");
    const other = searchThread(
      "other",
      "Notes on how to restore the nightly TV playback check",
      "2026-10-22T00:00:00.000Z",
    );
    const label = (thread: typeof tv) =>
      thread === tv ? "Restore the nightly TV playback check" : undefined;
    expect(
      searchSidebarThreads(
        [other, tv],
        "Restore the nightly TV playback check",
        contentKeys(),
        now,
        label,
      ).titleMatches[0],
    ).toBe(tv);
    for (const query of ["TV playback", "infra-361"]) {
      expect(searchSidebarThreads([tv], query, contentKeys(), now, label).titleMatches).toEqual([
        tv,
      ]);
    }
  });

  it("ranks word matches by recent use, then lists message matches once", () => {
    expect(searchSidebarThreads(threads, "work", contentKeys("thread-1", "thread-2"), now)).toEqual(
      {
        titleMatches: [threads[0], threads[2], threads[3]],
        contentMatches: [threads[1]],
      },
    );
  });
});
