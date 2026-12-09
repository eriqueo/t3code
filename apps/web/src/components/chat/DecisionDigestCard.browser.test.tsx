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

const state = vi.hoisted(() => ({ submitted: [] as Array<unknown>, protocol: "http:" }));

vi.mock(import("../tracker/trackerEricProxy"), async (importOriginal) => {
  const proxy = await importOriginal();
  return {
    ...proxy,
    withTrackerEricProxy: (
      operation: Parameters<typeof proxy.withTrackerEricProxy>[0],
      options: Parameters<typeof proxy.withTrackerEricProxy>[1],
    ) => proxy.withTrackerEricProxy(operation, { ...options, protocol: state.protocol }),
  } as typeof proxy;
});

function mockTrackerProxy(response: Response) {
  state.protocol = "https:";
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetch);
  return {
    fetch,
    [Symbol.dispose]() {
      state.protocol = "http:";
      vi.unstubAllGlobals();
    },
  };
}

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

it("shows the digest at phone width without ambient sections and submits ready decisions", async () => {
  state.submitted = [];
  const size = { width: window.innerWidth, height: window.innerHeight };
  onTestFinished(() => page.viewport(size.width, size.height));
  await page.viewport(390, 844);
  await using screen = await render(
    <DecisionDigestCard environmentId={environmentId} item={card()} />,
  );
  await expect.element(screen.getByText("Needs you")).toBeVisible();
  await expect.element(screen.getByText("Blocking")).toBeVisible();
  // Recommended option is highlighted, not pre-selected, so typing a free-text override works directly.
  await expect
    .element(screen.getByRole("radio", { name: "Postgres (Recommended)" }))
    .not.toBeChecked();
  await expect
    .element(screen.getByRole("link", { name: "Answer on the hub" }))
    .toHaveAttribute("href", "https://hub.example/cards/c3");
  await expect.element(screen.getByRole("link", { name: "Alpha" }).first()).toBeVisible();
  // Ambient status lives in the Tracker sidebar, not chat digest cards.
  await expect.element(screen.getByText("Watching: PR 12 checks")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Alpha merged the schema")).not.toBeInTheDocument();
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

it("sends decisions and Eric waits in one same-origin batch before recording receipts", async () => {
  state.submitted = [];
  using proxy = mockTrackerProxy(
    Response.json({
      results: [{ ok: true }],
      waitResults: [{ ok: true }, { ok: true }],
    }),
  );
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
  // External waits and active projects stay out of chat cards (they live in the sidebar).
  await expect.element(screen.getByText("Supplier quote")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Needs D1")).not.toBeInTheDocument();
  expect(screen.container.querySelectorAll("[data-wait-key]")).toHaveLength(2);
  // Nothing is chosen for a wait until Eric picks; Later is gone, Acknowledge is present.
  await expect.element(screen.getByRole("radio", { name: "Accept" }).first()).not.toBeChecked();
  await expect.element(screen.getByRole("radio", { name: "Acknowledge" }).first()).toBeVisible();
  await expect.element(screen.getByRole("radio", { name: "Later" })).not.toBeInTheDocument();
  // Nothing is pre-selected; select Postgres, Accept on W1, Reply on W2.
  await expect.element(screen.getByRole("button", { name: "Submit", exact: true })).toBeDisabled();
  await screen.getByRole("radio", { name: "Postgres (Recommended)" }).click();
  await expect.element(screen.getByRole("button", { name: "Submit 1 answer" })).toBeVisible();

  await screen.getByRole("radio", { name: "Accept" }).first().click();
  await screen.getByRole("radio", { name: "Reply" }).nth(1).click();
  // A reply with no text is not ready.
  await expect.element(screen.getByRole("button", { name: "Submit 2 items" })).toBeVisible();
  await screen.getByPlaceholder("Your reply").fill("Not until Monday");
  const section = screen.container.querySelector("section")!;
  expect(section.scrollWidth).toBeLessThanOrEqual(section.clientWidth);

  await screen.getByRole("button", { name: "Submit 3 items" }).click();
  await expect
    .poll(() => state.submitted)
    .toEqual([
      {
        environmentId,
        input: {
          threadId: "thread:orchestrator",
          itemId: "turn-item:decision-digest:one",
          trackerWrite: "client-confirmed",
          answers: [{ key: "alpha/c1", optionId: "pg" }],
          waitActions: [
            { key: "wait:alpha/p2", action: "done" },
            { key: "wait:beta/wait", action: "reply", comment: "Not until Monday" },
          ],
          projectActions: [],
        },
      },
    ]);
  expect(proxy.fetch).toHaveBeenCalledExactlyOnceWith(
    "/api/tracker-eric/v1/answers/batch",
    expect.objectContaining({ method: "POST", credentials: "same-origin", redirect: "error" }),
  );
  expect(JSON.parse(String(proxy.fetch.mock.calls[0]?.[1]?.body))).toEqual({
    answers: [
      {
        project: "alpha",
        cardId: "c1",
        optionId: "pg",
        comment: null,
        version: "v1",
        answerId: "dd-8f410dcf30871f407afa46b0f6704328",
      },
    ],
    waitActions: [
      {
        key: "wait:alpha/p2",
        project: "alpha",
        phase: "p2",
        text: "Review the deck",
        action: "done",
        comment: null,
        actionId: "ddw-f72075337d58e77ef51183c7f196e8f5",
      },
      {
        key: "wait:beta/wait",
        project: "beta",
        phase: null,
        text: "Sign the lease",
        action: "reply",
        comment: "Not until Monday",
        actionId: "ddw-53a48ac8177381f1c417ba97edaab189",
      },
    ],
  });
});

it("shows an HTTP refusal without recording a receipt or clearing the draft", async () => {
  state.submitted = [];
  using _proxy = mockTrackerProxy(
    Response.json({ error: { code: "forbidden", detail: "Eric caller denied" } }, { status: 403 }),
  );
  await using screen = await render(
    <DecisionDigestCard environmentId={environmentId} item={card()} />,
  );
  await screen.getByRole("radio", { name: "SQLite" }).click();
  await screen.getByRole("button", { name: "Submit 1 answer" }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("HTTP 403: Eric caller denied");
  await expect.element(screen.getByRole("radio", { name: "SQLite" })).toBeChecked();
  expect(state.submitted).toEqual([]);
});

it("submits a free-text override directly on a choice card with a recommendation without touching radios", async () => {
  state.submitted = [];
  await using screen = await render(
    <DecisionDigestCard environmentId={environmentId} item={card()} />,
  );
  // Type "all" directly and submit — must NOT attach the recommended optionId.
  await expect.element(screen.getByRole("button", { name: "Submit", exact: true })).toBeDisabled();
  await screen.getByRole("textbox", { name: "Comment (optional)" }).first().fill("all");
  await screen.getByRole("button", { name: "Submit 1 answer" }).click();
  expect(state.submitted).toEqual([
    {
      environmentId,
      input: {
        threadId: "thread:orchestrator",
        itemId: "turn-item:decision-digest:one",
        answers: [{ key: "alpha/c1", comment: "all" }],
        waitActions: [],
        projectActions: [],
      },
    },
  ]);
});

it("renders nothing for an empty ambient-only digest", async () => {
  await using screen = await render(
    <DecisionDigestCard
      environmentId={environmentId}
      item={withActions({
        decisions: [],
        waits: [{ text: "External vendor", on: "external" }],
        acknowledgedWaits: [],
        activeProjects: projects,
      })}
    />,
  );
  expect(screen.container.innerHTML).toBe("");
});

it("shows submitted wait actions read-only", async () => {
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
        },
      )}
    />,
  );
  await expect.element(screen.getByText("Sent: Accept")).toBeVisible();
  expect(screen.getByRole("radio", { name: "Accept" }).all()).toHaveLength(1);
  await screen.getByRole("radio", { name: "Accept" }).click();
  await expect.element(screen.getByRole("button", { name: "Submit all" })).toBeEnabled();
});

it("shows submitted answers read-only and suppresses superseded tombstones completely", async () => {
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
  expect(screen.container.innerHTML).toBe("");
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
  await expect.element(screen.getByText(/hwc-train/)).not.toBeInTheDocument();
  await expect.element(screen.getByText("Vendor approval")).not.toBeInTheDocument();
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

it("hides the full digest when its only Eric wait is already acknowledged", async () => {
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
  await expect.element(screen.getByText("Nothing waiting on you")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Agent merge conflict")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Review the deck")).not.toBeInTheDocument();
  expect(state.submitted).toEqual([]);
});

it("never renders a domain-pulse digest even with open decisions and Eric waits", async () => {
  state.submitted = [];
  const actionable = withActions({
    waits: [deckWait],
    activeProjects: [],
  });
  await using screen = await render(
    <DecisionDigestCard
      environmentId={environmentId}
      item={{
        ...actionable,
        digest: {
          ...actionable.digest,
          groupKey: "domain-pulse:infra",
        },
      }}
    />,
  );
  await expect.element(screen.getByText("Build — morning")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Needs you")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Pick a database")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Review the deck")).not.toBeInTheDocument();
});
