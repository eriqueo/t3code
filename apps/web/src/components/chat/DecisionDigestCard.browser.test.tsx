import {
  EnvironmentId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ submitted: [] as Array<unknown> }));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => async (value: unknown) => {
    state.submitted.push(value);
    return AsyncResult.success(undefined);
  }) as never,
}));

vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: (() => true) as never,
}));

vi.mock(import("./MarkdownThreadLink"), () => ({
  MarkdownThreadLink: ((props: { readonly label: string }) => (
    <a href="#thread">{props.label}</a>
  )) as never,
}));

import "~/index.css";
import { render } from "../../../test/render";
import { DecisionDigestCard } from "./DecisionDigestCard";

type DigestItem = Extract<OrchestrationV2TurnItem, { readonly type: "decision_digest" }>;
const now = DateTime.makeUnsafe("2026-12-05T08:00:00.000Z");
const environmentId = EnvironmentId.make("environment:test");

const card = (overrides: Partial<DigestItem> = {}): DigestItem => ({
  id: TurnItemId.make("turn-item:decision-digest:one"),
  threadId: ThreadId.make("thread:orchestrator"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "waiting",
  title: "Build — morning",
  startedAt: now,
  completedAt: null,
  updatedAt: now,
  type: "decision_digest",
  digestStatus: "current",
  answers: [],
  digest: {
    groupKey: "domain:build",
    digestId: "digest-1",
    generation: 1,
    title: "Build — morning",
    generatedAt: "2026-12-05 08:00",
    decisions: [
      {
        key: "alpha/c1",
        project: "alpha",
        projectTitle: "Alpha",
        cardId: "c1",
        title: "Pick a database",
        question: "Which one?",
        kind: "choice",
        options: [
          { id: "pg", label: "Postgres", recommended: true },
          { id: "sqlite", label: "SQLite" },
        ],
        urgency: "blocking",
        version: "v1",
        link: "t3-thread://v2/environment:test/thread:alpha",
      },
      {
        key: "beta/c2",
        project: "beta",
        projectTitle: "Beta",
        cardId: "c2",
        title: "Name the release",
        question: "What should it be called?",
        kind: "question",
        options: [],
        urgency: "normal",
        version: "",
      },
      {
        key: "gamma/c3",
        project: "gamma",
        projectTitle: "Gamma",
        cardId: "c3",
        title: "Review the contract",
        question: "Read it on the hub.",
        kind: "hub",
        options: [],
        urgency: "normal",
        version: "v3",
        url: "https://hub.example/cards/c3",
      },
    ],
    waits: [{ text: "Supplier quote", on: "external" }],
    moved: ["Alpha merged the schema"],
    activeProjects: [
      { project: "alpha", title: "Alpha", state: "blocked", summary: "Needs D1", watches: 0 },
    ],
    watching: ["PR 12 checks"],
  },
  ...overrides,
});

it("pre-selects the recommended option and submits only the decisions that are ready", async () => {
  state.submitted = [];
  const phone = document.createElement("div");
  phone.style.width = "360px";
  await using screen = await render(
    <DecisionDigestCard environmentId={environmentId} item={card()} />,
    { container: phone },
  );
  await expect.element(screen.getByText("Needs you")).toBeVisible();
  await expect.element(screen.getByText("Blocking")).toBeVisible();
  await expect.element(screen.getByRole("radio", { name: "Postgres (Recommended)" })).toBeChecked();
  await expect
    .element(screen.getByRole("link", { name: "Answer on the hub" }))
    .toHaveAttribute("href", "https://hub.example/cards/c3");
  await expect.element(screen.getByRole("link", { name: "Alpha" }).first()).toBeVisible();
  await expect.element(screen.getByText("Watching: PR 12 checks")).toBeVisible();
  const section = screen.container.querySelector("section")!;
  expect(section.scrollWidth).toBeLessThanOrEqual(section.clientWidth);

  // The question has no answer yet, so only D1 goes.
  await screen.getByRole("radio", { name: "SQLite" }).click();
  await screen.getByRole("button", { name: "Submit 1 answer" }).click();
  expect(state.submitted).toEqual([
    {
      environmentId,
      input: {
        threadId: "thread:orchestrator",
        itemId: "turn-item:decision-digest:one",
        answers: [{ key: "alpha/c1", optionId: "sqlite" }],
      },
    },
  ]);
});

it("shows submitted answers read-only and a superseded card as one line", async () => {
  const answered = card({
    answers: [
      {
        key: "alpha/c1",
        optionId: "sqlite",
        label: "SQLite",
        comment: "Keep it small",
        answerId: "dd-1",
        submittedAt: "2026-12-05T08:05:00Z",
      },
    ],
  });
  await using screen = await render(
    <DecisionDigestCard environmentId={environmentId} item={answered} />,
  );
  await expect.element(screen.getByText("SQLite", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Keep it small")).toBeVisible();
  await expect.element(screen.getByRole("radio", { name: "SQLite" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Submit", exact: true })).toBeDisabled();

  await screen.rerender(
    <DecisionDigestCard
      environmentId={environmentId}
      item={card({ digestStatus: "superseded", status: "cancelled" })}
    />,
  );
  await expect
    .element(screen.getByText("Build — morning · replaced by a newer digest"))
    .toBeVisible();
  expect(screen.container.querySelectorAll("button, input, textarea")).toHaveLength(0);
});
