import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, type TrackerV2WorkPanelResult } from "@t3tools/contracts";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { trackerV2Environment } from "~/state/trackerV2";
import { render } from "../../../test/render";
import { TrackerV2Inspector } from "./TrackerV2Inspector";

const environmentId = EnvironmentId.make("env-1");
const work: TrackerV2WorkPanelResult["work"] = {
  id: "work-1",
  domainId: "infra",
  title: "Rebuild the panel",
  tag: "tool",
  status: "active",
  summary: "The panel is built.",
  parentId: null,
  session: null,
  openAskCount: 1,
  hasPlan: true,
  createdAt: "2026-01-01T12:00:00Z",
  updatedAt: "2026-01-03T12:00:00Z",
};
const outcome = (id: number, day: string, headline: string) => ({
  id,
  at: `2026-01-${day}T12:00:00Z`,
  kind: "result",
  state: null,
  headline,
  detail: `${headline} in detail`,
  refs: [],
  own: false,
});

const panel: TrackerV2WorkPanelResult = {
  schemaVersion: 2,
  work,
  now: "The panel is built.",
  nowAt: work.updatedAt,
  next: { text: "Release it.", source: "set", who: "agent" },
  needs: "Waiting on Eric to pick a release time.",
  needsNote: null,
  asks: [],
  grants: [],
  waiting: [
    { workId: "work-2", title: "Other work", ask: "Which name?", createdAt: work.createdAt },
  ],
  results: [
    { ...outcome(31, "03", "You chose: ship it"), own: true },
    outcome(30, "03", "Third result"),
    outcome(20, "02", "Second result"),
  ],
  resultCount: 4,
  eventCount: 9,
  planUpdatedAt: work.updatedAt,
  seen: { eventId: 20, at: "2026-01-02T13:00:00Z" },
};
/** The same work once the hub has recorded this visit, with the older result included. */
const afterVisit: TrackerV2WorkPanelResult = {
  ...panel,
  results: [...panel.results, outcome(10, "01", "First result")],
  seen: { eventId: 31, at: "2026-01-03T13:00:00Z" },
};

it("answers what needs Eric, what is true, what is new and what is next before loading the log", async () => {
  const { workPanel, workDetail } = trackerV2Environment;
  const panelQuery = (limit: number) => workPanel({ environmentId, input: { id: work.id, limit } });
  const detailQuery = workDetail({ environmentId, input: { id: work.id, log: "full" } });
  const registry = AtomRegistry.make({
    initialValues: [
      [panelQuery(10), AsyncResult.success(panel)],
      [panelQuery(30), AsyncResult.success(afterVisit)],
      [
        detailQuery,
        AsyncResult.success({
          schemaVersion: 2,
          work: { ...work, plan: "Written plan text" },
          asks: [],
          events: [],
        }),
      ],
    ],
  });
  // The registry drops an answer nobody reads, so hold the two that are read later.
  registry.mount(panelQuery(30));
  registry.mount(detailQuery);
  using detailRequests = vi.spyOn(trackerV2Environment, "workDetail");
  const onOpenWork = vi.fn();
  await using screen = await render(
    <RegistryContext value={registry}>
      <TrackerV2Inspector environmentId={environmentId} workId={work.id} onOpenWork={onOpenWork} />
    </RegistryContext>,
  );

  await expect.element(screen.getByText("Needs you (2)")).toBeVisible();
  await expect.element(screen.getByText(/pick a release time/)).toBeVisible();
  expect(
    [...screen.container.querySelectorAll("h2, h3")].map((heading) =>
      heading.textContent.replace(/updated.*/, "").trim(),
    ),
  ).toEqual([
    "Rebuild the panel",
    "Needs you (2)",
    "Now",
    "What changed",
    "Next",
    "Plan",
    "Full log (9)",
  ]);

  // Opening the panel moves the hub's mark; what was new on arrival must stay marked.
  await screen.getByRole("button", { name: "Show 1 earlier" }).click();
  await expect.element(screen.getByRole("button", { name: /First result/ })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /^New.*Third result/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /^New/ }).elements()).toHaveLength(1);

  await screen.getByRole("button", { name: /Third result/ }).click();
  await expect.element(screen.getByText("Third result in detail")).toBeVisible();
  await screen.getByRole("button", { name: /Which name/ }).click();
  expect(onOpenWork).toHaveBeenCalledWith("work-2");

  expect(detailRequests).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: /^Plan/ }).click();
  await expect.element(screen.getByText("Written plan text")).toBeVisible();
});
