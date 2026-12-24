import type { TrackerV2WorkSummary } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { newWorkId, searchWork } from "../components/tracker-v2/trackerV2.logic";
import { pickThreadWork, resolveThreadWork } from "./trackerV2";

const work = (id: string, fields: Partial<TrackerV2WorkSummary>): TrackerV2WorkSummary => ({
  id,
  domainId: "datax",
  title: id,
  tag: "Bug",
  status: "active",
  summary: "",
  parentId: null,
  session: { surface: "t3", host: "hwc-work", id: "thread-1" },
  openAskCount: 0,
  hasPlan: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  ...fields,
});

it("shows a conversation its own latest unfinished work item", () => {
  const items = [
    work("finished", { status: "done", updatedAt: "2026-01-09T00:00:00Z" }),
    work("parked", { status: "parked", updatedAt: "2026-01-10T00:00:00Z" }),
    work("older", {}),
    work("latest", { updatedAt: "2026-01-02T00:00:00Z" }),
    work("other-thread", {
      session: { surface: "t3", host: "hwc-work", id: "thread-2" },
      updatedAt: "2026-01-08T00:00:00Z",
    }),
    work("other-surface", {
      session: { surface: "cli", host: "hwc-work", id: "thread-1" },
      updatedAt: "2026-01-08T00:00:00Z",
    }),
  ];
  expect(pickThreadWork(items, "thread-1")?.id).toBe("latest");
  expect(pickThreadWork(items.slice(0, 1), "thread-1")?.id).toBe("finished");
  expect(pickThreadWork(items, "thread-3")).toBeNull();
});

it("offers to link a conversation unless the hub itself is out of reach", () => {
  const answered = { items: [work("mine", {})], error: null };
  const failed = { items: null, error: "Tracker took too long to answer." };
  expect(resolveThreadWork("available", answered, "thread-1")).toEqual({
    status: "linked",
    workId: "mine",
  });
  expect(resolveThreadWork("available", answered, "thread-3")).toEqual({ status: "unlinked" });
  expect(resolveThreadWork("available", failed, "thread-1")).toEqual({
    status: "failed",
    error: failed.error,
  });
  expect(resolveThreadWork("unavailable", failed, "thread-1")).toEqual({ status: "unavailable" });
});

it("finds work by any words and gives new work an id the hub accepts", () => {
  const items = [work("a", { title: "Inventory reservations" }), work("b", { title: "Inventory" })];
  expect(searchWork(items, " reserv  INVENTORY ").map((item) => item.id)).toEqual(["a"]);
  expect(newWorkId("Fix café / sync?", "1a2b3c")).toBe("fix-cafe-sync-1a2b3c");
  expect(newWorkId("修正", "1a2b3c")).toBe("work-1a2b3c");
});
