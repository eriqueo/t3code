import type { TrackerV2WorkSummary } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { pickThreadWork } from "./trackerV2";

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
