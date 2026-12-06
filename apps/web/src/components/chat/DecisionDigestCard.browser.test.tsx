import {
  EnvironmentId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as DateTime from "effect/DateTime";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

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
  waitActions: [],
  projectActions: [],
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
    acknowledgedWaits: [],
    moved: ["Alpha merged the schema"],
    activeProjects: [
      { project: "alpha", title: "Alpha", state: "blocked", summary: "Needs D1", watches: 0 },
    ],
    watching: ["PR 12 checks"],
  },
  ...overrides,
});

it("shows the digest at phone width and submits only the decisions that are ready", async () => {
  state.submitted = [];
  const size = { width: window.innerWidth, height: window.innerHeight };
  onTestFinished(() => page.viewport(size.width, size.height));
  await page.viewport(390, 844);
  await using screen = await render(
    <DecisionDigestCard environmentId={environmentId} item={card()} />,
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
  await screen.getByRole("textbox", { name: "Comment (optional)" }).first().fill("Use SQLite.");
  await screen.getByRole("button", { name: "Submit 1 answer" }).click();
  expect(state.submitted).toEqual([
    {
      environmentId,
      input: {
        threadId: "thread:orchestrator",
        itemId: "turn-item:decision-digest:one",
        answers: [{ key: "alpha/c1", optionId: "sqlite", comment: "Use SQLite." }],
        waitActions: [],
        projectActions: [],
      },
    },
  ]);
});

type Digest = DigestItem["digest"];
const deckWait: Digest["waits"][number] = {
  text: "Review the deck",
  key: "wait:alpha/p2",
  project: "alpha",
  projectTitle: "Alpha",
  phase: "p2",
  on: "eric",
};
const leaseWait: Digest["waits"][number] = {
  text: "Sign the lease",
  key: "wait:beta/wait",
  project: "beta",
  projectTitle: "Beta",
  on: "eric",
};
const projects: Digest["activeProjects"] = [
  { project: "alpha", title: "Alpha", state: "blocked", summary: "Needs D1", watches: 0 },
  {
    project: "closeout",
    title: "Closeout automation for orchestrator wakeups",
    state: "running",
    summary: "Shipping the tracker fix",
    watches: 0,
  },
];
const withActions = (digest: Partial<Digest>, overrides: Partial<DigestItem> = {}) => {
  const base = card();
  return card({ ...overrides, digest: { ...base.digest, ...digest } });
};

it("acts on waits and project rows with the decisions under one submit", async () => {
  state.submitted = [];
  const phone = document.createElement("div");
  phone.style.width = "360px";
  await using screen = await render(
    <DecisionDigestCard
      environmentId={environmentId}
      item={withActions({
        generatedAt: "2026-12-05T15:53:12.123456789-07:00",
        waits: [deckWait, leaseWait, { text: "Supplier quote", on: "external" }],
        activeProjects: projects,
      })}
    />,
    { container: phone },
  );
  const time = screen.container.querySelector("time")!;
  expect(time.getAttribute("datetime")).toBe("2026-12-05T15:53:12.123456789-07:00");
  expect(time.textContent).toMatch(/^Dec \d{1,2}, \d{1,2}:\d{2}\s[AP]M$/);
  await expect.element(screen.getByText("W1")).toBeVisible();
  await expect.element(screen.getByText("W2")).toBeVisible();
  // External waits stay collapsed outside Needs you until expanded.
  await expect.element(screen.getByText("Supplier quote")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /Waiting on others \(1\)/ }).click();
  await expect.element(screen.getByText("Supplier quote")).toBeVisible();
  expect(screen.container.querySelectorAll("[data-wait-key]")).toHaveLength(2);
  // Nothing is chosen for a wait until Eric picks; Later is gone, Acknowledge is present.
  await expect.element(screen.getByRole("radio", { name: "Accept" }).first()).not.toBeChecked();
  await expect.element(screen.getByRole("radio", { name: "Acknowledge" }).first()).toBeVisible();
  await expect.element(screen.getByRole("radio", { name: "Later" })).not.toBeInTheDocument();
  // D1's recommended option is ready already.
  await expect.element(screen.getByRole("button", { name: "Submit 1 answer" })).toBeVisible();

  await screen.getByRole("radio", { name: "Accept" }).first().click();
  await screen.getByRole("radio", { name: "Reply" }).nth(1).click();
  // A reply with no text is not ready.
  await expect.element(screen.getByRole("button", { name: "Submit 2 items" })).toBeVisible();
  await screen.getByPlaceholder("Your reply").fill("Not until Monday");

  // Active projects starts collapsed; expanding reveals rows and drawers.
  await expect.element(screen.getByText("Needs D1")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /Active projects \(2\)/ }).click();
  // Clicking the row opens its drawer; the chevron opens another.
  await screen.getByText("Needs D1").click();
  await screen.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(screen.getByText("Close staged")).toBeVisible();
  await screen
    .getByRole("button", { name: "Act on Closeout automation for orchestrator wakeups" })
    .click();
  expect(screen.container.querySelectorAll("[data-project-drawer]")).toHaveLength(2);
  await screen.getByPlaceholder("Note for the project").fill("Rebase first");
  await expect.element(screen.getByText("Steer staged")).toBeVisible();
  const section = screen.container.querySelector("section")!;
  expect(section.scrollWidth).toBeLessThanOrEqual(section.clientWidth);

  await screen.getByRole("button", { name: "Submit 5 items" }).click();
  expect(state.submitted).toEqual([
    {
      environmentId,
      input: {
        threadId: "thread:orchestrator",
        itemId: "turn-item:decision-digest:one",
        answers: [{ key: "alpha/c1", optionId: "pg" }],
        waitActions: [
          { key: "wait:alpha/p2", action: "done" },
          { key: "wait:beta/wait", action: "reply", comment: "Not until Monday" },
        ],
        projectActions: [
          { project: "alpha", action: "close" },
          { project: "closeout", action: "steer", comment: "Rebase first" },
        ],
      },
    },
  ]);
});

it("submits a staged project alone and clears a staged one", async () => {
  state.submitted = [];
  await using screen = await render(
    <DecisionDigestCard
      environmentId={environmentId}
      item={withActions({ decisions: [], waits: [], activeProjects: projects })}
    />,
  );
  await expect.element(screen.getByText("Nothing waiting on you")).toBeVisible();
  // No footer until something is staged.
  await expect.element(screen.getByRole("button", { name: /^Submit/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /Active projects \(2\)/ }).click();
  await screen.getByText("Needs D1").click();
  await screen.getByRole("button", { name: "Park" }).click();
  await expect.element(screen.getByText("Park staged")).toBeVisible();
  await screen.getByRole("button", { name: "Clear" }).click();
  await expect.element(screen.getByText("Park staged")).not.toBeInTheDocument();
  // Clicking the row again closes its drawer.
  await screen.getByText("Needs D1").click();
  expect(screen.container.querySelectorAll("[data-project-drawer]")).toHaveLength(0);

  await screen.getByText("Shipping the tracker fix").click();
  await screen.getByRole("button", { name: "Park" }).click();
  await screen.getByRole("button", { name: "Submit 1 item" }).click();
  expect(state.submitted).toEqual([
    {
      environmentId,
      input: {
        threadId: "thread:orchestrator",
        itemId: "turn-item:decision-digest:one",
        answers: [],
        waitActions: [],
        projectActions: [{ project: "closeout", action: "park" }],
      },
    },
  ]);
});

it("shows submitted wait and project actions read-only", async () => {
  await using screen = await render(
    <DecisionDigestCard
      environmentId={environmentId}
      item={withActions(
        { decisions: [], waits: [deckWait, leaseWait], activeProjects: projects },
        {
          waitActions: [
            {
              key: "wait:alpha/p2",
              action: "done",
              actionId: "ddw-1",
              submittedAt: "2026-12-05T08:05:00Z",
            },
          ],
          projectActions: [
            {
              project: "alpha",
              action: "close",
              actionId: "ddp-1",
              submittedAt: "2026-12-05T08:05:00Z",
            },
          ],
        },
      )}
    />,
  );
  await expect.element(screen.getByText("Sent: Accept")).toBeVisible();
  await screen.getByRole("button", { name: /Active projects \(2\)/ }).click();
  await expect.element(screen.getByText("Sent: Close")).toBeVisible();
  // Only the open wait offers choices, and the acted project has no drawer.
  expect(screen.getByRole("radio", { name: "Accept" }).all()).toHaveLength(1);
  await expect
    .element(screen.getByRole("button", { name: "Act on Alpha" }))
    .not.toBeInTheDocument();
  await screen.getByText("Needs D1").click();
  expect(screen.container.querySelectorAll("[data-project-drawer]")).toHaveLength(0);
  await screen.getByRole("radio", { name: "Accept" }).click();
  await expect.element(screen.getByRole("button", { name: "Submit all" })).toBeEnabled();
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

it("replaces no-op Later with real Acknowledge and drops agent/external waits from Needs you", async () => {
  state.submitted = [];
  await using screen = await render(
    <DecisionDigestCard
      environmentId={environmentId}
      item={withActions({
        decisions: [],
        waits: [
          { ...deckWait, due: "2026-12-08", severity: "amber" },
          {
            text: "Train failed /home/eric/.local/state/hwc-train/log",
            on: "agent",
            key: "wait:alpha/train",
            project: "alpha",
            projectTitle: "Alpha",
          },
          {
            text: "Vendor approval",
            on: "external",
            key: "wait:beta/vendor",
            project: "beta",
            projectTitle: "Beta",
            due: "2026-12-06",
            severity: "amber",
          },
        ],
        activeProjects: [],
      })}
    />,
  );
  await expect.element(screen.getByText("Needs you")).toBeVisible();
  // Agent waits are completely absent from the human pulse surface.
  await expect.element(screen.getByText(/hwc-train/)).not.toBeInTheDocument();
  // External waits are collapsed outside Needs you with due-soon summary.
  await expect
    .element(screen.getByRole("button", { name: /Waiting on others \(1 · 1 due soon\)/ }))
    .toBeVisible();
  // Acknowledge enables Submit and sends a real acknowledge action.
  await expect.element(screen.getByRole("button", { name: "Submit", exact: true })).toBeDisabled();
  await screen.getByRole("radio", { name: "Acknowledge" }).click();
  await screen.getByRole("button", { name: "Submit all" }).click();
  expect(state.submitted).toEqual([
    {
      environmentId,
      input: {
        threadId: "thread:orchestrator",
        itemId: "turn-item:decision-digest:one",
        answers: [],
        waitActions: [{ key: "wait:alpha/p2", action: "acknowledge" }],
        projectActions: [],
      },
    },
  ]);
});

it("gates Needs you strictly and allows Unacknowledge on a shelf-only card", async () => {
  state.submitted = [];
  await using screen = await render(
    <DecisionDigestCard
      environmentId={environmentId}
      item={withActions({
        decisions: [],
        waits: [{ text: "Agent merge conflict", on: "agent", key: "wait:alpha/merge" }],
        acknowledgedWaits: [
          {
            ...deckWait,
            acknowledgedUntil: "2026-12-08T05:30:00-07:00",
          },
        ],
        activeProjects: [],
      })}
    />,
  );
  // Agent-only waits never trigger Needs you.
  await expect.element(screen.getByText("Nothing waiting on you")).toBeVisible();
  await expect.element(screen.getByText("Agent merge conflict")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /^Submit/ })).not.toBeInTheDocument();

  // Expand acknowledged shelf, stage Unacknowledge, and submit.
  await screen.getByRole("button", { name: /1 acknowledged until due or worse/ }).click();
  await expect.element(screen.getByText("Review the deck")).toBeVisible();
  await screen.getByRole("button", { name: "Unacknowledge" }).click();
  await screen.getByRole("button", { name: "Submit 1 item" }).click();
  expect(state.submitted).toEqual([
    {
      environmentId,
      input: {
        threadId: "thread:orchestrator",
        itemId: "turn-item:decision-digest:one",
        answers: [],
        waitActions: [{ key: "wait:alpha/p2", action: "unacknowledge" }],
        projectActions: [],
      },
    },
  ]);
});
