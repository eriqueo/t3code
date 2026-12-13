import { ThreadId, EnvironmentId, type TrackerWorkDetail } from "@t3tools/contracts";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ChatProjectBrief } from "./ChatProjectBrief";
import { TrackerWorkView } from "./TrackerWorkView";

vi.mock("~/state/entities", () => ({ useThreadShell: () => null }));
const confirmDialog = vi.hoisted(() => vi.fn(async () => true));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: confirmDialog }));
const proxyOrigin = vi.hoisted(() => ({ protocol: "http:" }));
vi.mock("./trackerEricProxy", async (original) => {
  const { withTrackerEricProxy } = await original<typeof import("./trackerEricProxy")>();
  return {
    withTrackerEricProxy: (
      operation: Parameters<typeof withTrackerEricProxy>[0],
      options: Parameters<typeof withTrackerEricProxy>[1],
    ) => withTrackerEricProxy(operation, { ...options, protocol: proxyOrigin.protocol }),
  };
});
const command = vi.hoisted(() => vi.fn(async () => ({ _tag: "Success", value: null })));
const startAgent = vi.hoisted(() => vi.fn(async () => true));
vi.mock("./useTrackerAgentStart", () => ({
  useTrackerAgentStart: () => startAgent,
  useTrackerModelChoice: () => ({
    selection: { instanceId: "codex", model: "gpt-5.4" },
    picker: null,
  }),
}));
vi.mock("~/state/server", () => ({
  serverEnvironment: {
    trackerStartAgent: { permissionAtom: () => null },
    trackerAnswerCard: { permissionAtom: () => null },
    trackerDoneDeciding: {},
    trackerUpdateWatch: {},
    trackerRunTrain: { permissionAtom: () => null },
  },
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => command }));
vi.mock("@effect/atom-react", async (original) => ({
  ...(await original<typeof import("@effect/atom-react")>()),
  useAtomValue: () => true,
}));
vi.mock("~/state/tracker", async (original) => ({
  ...(await original<typeof import("~/state/tracker")>()),
  errorText: String,
  useTrackerThreadProject: () => ({ id: audit.id, folder: null }),
  useTrackerWork: () => ({
    value: { ...audit, thread: { threadId: "owner", host: audit.host } },
    error: null,
  }),
}));
// Cancel asks first; the test answers yes.

const baseWork: TrackerWorkDetail = {
  host: "hwc-laptop",
  hubUrl: "https://hub.test",
  fetchedAt: "",
  id: "work-1",
  title: "Work",
  goal: "",
  tagline: "",
  domain: null,
  status: "active",
  updated: null,
  lastWork: null,
  waitingOnYou: false,
  progress: { done: 0, total: 0 },
  phases: [],
  cards: [],
  briefs: [],
  docs: [],
  needsReview: null,
  trains: [],
  watches: [],
  thread: null,
  closeRefusal: null,
  handoff: { waiting: false, at: null, delivery: null, reason: null },
};

it("asks the hub to start an agent with Eric's note and the chosen model", async () => {
  startAgent.mockClear();
  const work = baseWork;
  await using screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={work}
      density="page"
      domainColour={null}
      domainLabel={null}
    />,
  );
  // Tracker K6: the header names no task or project kind.
  await expect.element(page.getByText(/^(task|project)$/i)).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Launch Agent" }).click();
  await page.getByRole("textbox", { name: "Note for the agent" }).fill("Pick up P2");
  await page.getByRole("button", { name: "Start Agent" }).click();

  await vi.waitFor(() =>
    expect(startAgent).toHaveBeenCalledWith("local", {
      workId: "work-1",
      key: expect.any(String),
      request: "Pick up P2",
      model: { instanceId: "codex", model: "gpt-5.4" },
    }),
  );
});

it("starts an agent with the hub's Update Roadmap or Close Out message when none is linked", async () => {
  startAgent.mockClear();
  confirmDialog.mockClear();
  const action = (id: string, label: string, confirmText: string | null = null) => ({
    id,
    label,
    confirm: confirmText,
    message: `Use project-tracker: sidebar action \`${id}\` on record \`work-1\` from the tracker page.`,
  });
  const work: TrackerWorkDetail = {
    ...baseWork,
    actions: [
      action("next-step", "Next Step"),
      action("update-roadmap", "Update Roadmap"),
      action("close-out", "Close Out", "Close Out closes the work item Work."),
    ],
  };
  await using screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={work}
      density="page"
      domainColour={null}
      domainLabel={null}
    />,
  );
  // Only the actions that make sense with no agent start one from the page.
  await expect.element(page.getByRole("button", { name: "Next Step" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Update Roadmap" }).click();
  await vi.waitFor(() =>
    expect(startAgent).toHaveBeenLastCalledWith("local", {
      workId: "work-1",
      key: expect.any(String),
      request: action("update-roadmap", "").message,
      model: { instanceId: "codex", model: "gpt-5.4" },
    }),
  );
  await screen.getByRole("button", { name: "Close Out" }).click();
  await vi.waitFor(() =>
    expect(startAgent).toHaveBeenLastCalledWith(
      "local",
      expect.objectContaining({
        request: action("close-out", "").message,
      }),
    ),
  );
  expect(confirmDialog).toHaveBeenCalledWith("Close Out closes the work item Work.", {
    variant: "destructive",
  });
});

it("leaves Update Roadmap and Close Out to a linked conversation's own panel", async () => {
  await using _screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={{
        ...baseWork,
        thread: { host: "hwc-laptop", threadId: "t1", title: "Chat", linkedAt: null },
        actions: [{ id: "update-roadmap", label: "Update Roadmap", confirm: null, message: "m" }],
      }}
      density="page"
      domainColour={null}
      domainLabel={null}
    />,
  );
  await expect
    .element(page.getByRole("button", { name: "Update Roadmap" }))
    .not.toBeInTheDocument();
});

const audit: TrackerWorkDetail = {
  ...baseWork,
  title: "Infrastructure audits",
  tagline: "Keep assignments from getting lost.",
  goal: "Complete five audits.",
  briefs: [
    {
      id: "repair",
      kind: "work",
      title: "Audit review",
      date: null,
      summary: "",
      wrong: [],
      fixed: [
        {
          title: "Retries are safe",
          detail: "Retrying cannot duplicate a job. Principle 14, infra-400.",
        },
      ],
    },
  ],
  statusState: "waiting",
  statusSummary: "Nine fixes verified. Infra is preparing isolated tests.",
  progress: { done: 1, total: 5 },
  phases: [
    {
      id: "P2",
      title: "Compare agent instructions",
      status: "next",
      planned: null,
      done: null,
      terminal: false,
      wait: null,
    },
  ],
  docs: [
    { path: "handoff.md", label: "Handoff" },
    { path: "plan.md", label: "Five-stage audit plan" },
    { path: "baseline.md", label: "Versions" },
  ],
  watches: [
    {
      id: "ticket-infra-412",
      kind: "ticket-resolved",
      ticket: "infra-412",
      ticketTitle: "Agents need a test without access to local files",
      ticketOwner: "infra-orchestrator",
      repo: "",
      number: 0,
      note: "",
      snoozedUntil: null,
      delivery: null,
    },
  ],
};

it("orients the linked chat and never shows a previous conversation's brief", async () => {
  const environmentId = EnvironmentId.make("local");
  await using screen = await render(
    <ChatProjectBrief
      threadRef={{ environmentId, threadId: ThreadId.make("owner") }}
      panelOpen={false}
    />,
  );
  await expect.element(page.getByText(audit.title)).toBeVisible();
  await expect.element(page.getByText(audit.statusSummary!)).toBeVisible();
  await screen.getByText(audit.title).click();
  await expect.element(page.getByText(audit.tagline)).toBeVisible();
  await screen.rerender(
    <ChatProjectBrief
      threadRef={{ environmentId, threadId: ThreadId.make("other") }}
      panelOpen={false}
    />,
  );
  expect(screen.container.textContent).not.toContain(audit.title);
});

it("leads with the project brief and separates the plan from supporting files", async () => {
  await using screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={audit}
      density="panel"
      domainColour={null}
      domainLabel="Infra"
    />,
  );
  await expect.element(page.getByText(audit.statusSummary!)).toBeVisible();
  await expect.element(page.getByText(audit.tagline)).toBeVisible();
  await expect.element(page.getByText("No decision pending")).toBeVisible();
  expect(screen.container.textContent).not.toMatch(/#0|On track|Looping|every 15 minutes/);
  await expect.element(page.getByRole("link", { name: /Five-stage audit plan/ })).toBeVisible();
  await expect.element(page.getByText("Versions")).not.toBeVisible();
  await screen.getByText(/^Files/).click();
  await expect.element(page.getByText("Versions")).toBeVisible();
  await expect.element(page.getByText(audit.goal)).toBeVisible();
  expect(screen.container.textContent).not.toContain("Now");
  await expect.element(page.getByText(/Principle 14, infra-400/)).toBeVisible();
  await expect.element(page.getByText(/infra-orchestrator/)).toBeVisible();
  await screen.getByText(/Agents need a test/).click();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(confirmDialog.mock.calls.at(-1)?.at(0)).toContain("infra-412");
});

it("uses a newer result, shows a failed delivery and recognizes an external wait", async () => {
  const work: TrackerWorkDetail = {
    ...audit,
    statusState: "",
    statusAt: "2026-12-10T22:10:00Z",
    briefs: [
      {
        id: "result",
        kind: "work",
        title: "Trials postponed",
        summary: "",
        date: "2026-12-12",
        wrong: [],
      },
    ],
    handoff: { waiting: true, at: null, delivery: "failed", reason: "relay unavailable" },
  };
  await using screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={work}
      density="panel"
      domainColour={null}
      domainLabel="Infra"
    />,
  );
  expect(screen.container.textContent).toContain("Trials postponed");
  expect(screen.container.textContent).not.toContain("Nine fixes verified");
  expect(screen.container.textContent).toContain("relay unavailable");
  expect(screen.container.textContent).not.toMatch(/No decision pending|In progress|Looping/);
});

it("keeps a personal wait visible above the roadmap", async () => {
  const work = {
    ...audit,
    waitingOnYou: true,
    phases: [{ ...audit.phases[0]!, status: "waiting", wait: "Choose a review date" }],
  };
  await using screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={work}
      density="panel"
      domainColour={null}
      domainLabel="Infra"
    />,
  );
  expect(screen.container.textContent).not.toContain("No decision pending");
  await expect.element(page.getByText(/Choose a review date/).first()).toBeVisible();
});

it("keeps the id and folder in project details", async () => {
  await using _screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={{ ...baseWork, folder: "/home/eric/800_agents/projects/work-1" }}
      density="panel"
      domainColour={null}
      domainLabel={null}
    />,
  );
  await page.getByText("Details", { exact: true }).click();
  await expect.element(page.getByText("work-1", { exact: true })).toBeVisible();
  await expect.element(page.getByText("~/800_agents/projects/work-1")).toBeVisible();
});

it("starts the release train the work waits for", async () => {
  command.mockClear();
  command.mockResolvedValueOnce({ _tag: "Success", value: { state: "started" } } as never);
  await using screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={{ ...baseWork, trains: [{ repo: "nixos", check: "true", waiting: 1 }] }}
      density="panel"
      domainColour={null}
      domainLabel={null}
    />,
  );
  await screen.getByRole("button", { name: "Run nixos Train" }).click();
  await vi.waitFor(() =>
    expect(command).toHaveBeenCalledWith({ environmentId: "local", input: { repo: "nixos" } }),
  );
});

it("says which release train the work waits for, with its check (tracker K8)", async () => {
  const work: TrackerWorkDetail = {
    ...baseWork,
    trains: [{ repo: "nixos", check: "systemctl is-active hwc-tracker", waiting: 2 }],
  };
  await using _screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={work}
      density="panel"
      domainColour={null}
      domainLabel={null}
    />,
  );
  await expect.element(page.getByText("Waiting for the train: nixos (2 waiting)")).toBeVisible();
  await expect.element(page.getByText("systemctl is-active hwc-tracker")).toBeVisible();
});

it("lists what the agent waits for and cancels a watch, with no second snooze", async () => {
  command.mockClear();
  const work: TrackerWorkDetail = {
    ...baseWork,
    watches: [
      {
        id: "pr-acme-widgets-7",
        repo: "Acme/widgets",
        number: 7,
        note: "then run the live test",
        snoozedUntil: null,
        delivery: null,
      },
      {
        id: "pr-acme-widgets-8-on-prod",
        repo: "Acme/widgets",
        number: 8,
        branch: "prod",
        note: "",
        snoozedUntil: null,
        delivery: "pending",
      },
    ],
  };
  await using screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={work}
      density="panel"
      domainColour={null}
      domainLabel={null}
    />,
  );
  await expect.element(page.getByText(/^Acme\/widgets#7 to merge/)).toBeVisible();
  // A deploy watch waits for the merge to reach its branch, not for the merge.
  await expect.element(page.getByText(/^Acme\/widgets#8 to reach prod/)).toBeVisible();
  await expect.element(page.getByText(/Watching · checked every 15 minutes/)).toBeVisible();
  await expect.element(page.getByText(/then run the live test/)).not.toBeVisible();
  await page.getByText("Technical details").click();
  await expect.element(page.getByText(/then run the live test/)).toBeVisible();
  // Eric snoozes the conversation itself; the watch offers only Cancel.
  await expect.element(page.getByRole("button", { name: /Snooze/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Cancel" }).first().click();
  await vi.waitFor(() =>
    expect(command).toHaveBeenCalledWith({
      environmentId: "local",
      input: { workId: "work-1", watch: "pr-acme-widgets-7", action: "cancel" },
    }),
  );
});

it("answers a decision in T3, naming the card as Eric read it", async () => {
  command.mockClear();
  const work: TrackerWorkDetail = {
    ...baseWork,
    id: "work.1",
    thread: { host: "hwc-laptop", threadId: "t1", title: "Chat", linkedAt: null },
    cards: [
      {
        id: "c1",
        kind: "decision",
        title: "Ship the sidebar",
        ask: "Release it today?",
        status: "open",
        phase: "P3",
        context: "Built and checked.\nBlast Radius: high\nScreenshot: evidence/sidebar.png",
        plan: "It goes to every machine.",
        risk: "",
        recommend: "Approve",
        decidedAt: null,
        comments: [],
        answerable: true,
      },
    ],
  };
  await using screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={work}
      density="page"
      domainColour={null}
      domainLabel={null}
    />,
  );
  await expect.element(screen.getByText("High", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Screenshot" }))
    .toHaveAttribute(
      "href",
      "https://projects.hwc.iheartwoodcraft.com/files/work.1/evidence/sidebar.png",
    );
  await screen.getByRole("textbox", { name: "Comment on Ship the sidebar" }).fill("Go ahead");
  await screen.getByRole("button", { name: "Approve" }).click();

  expect(command).toHaveBeenCalledWith({
    environmentId: "local",
    input: {
      workId: "work.1",
      card: {
        id: "c1",
        status: "open",
        title: "Ship the sidebar",
        ask: "Release it today?",
        comments: 0,
      },
      status: "approved",
      comment: "Go ahead",
    },
  });
});

it("submits the named option and the choices Eric saw", async () => {
  command.mockClear();
  await using screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={{
        ...baseWork,
        cards: [
          {
            id: "layout",
            kind: "decision",
            title: "Choose a layout",
            ask: "How should we display the details?",
            status: "open",
            phase: "",
            context: "",
            plan: "",
            risk: "",
            recommend: "",
            decidedAt: null,
            comments: [],
            answerable: true,
            options: [
              { label: "Use a sidebar", value: "sidebar" },
              { label: "Use a drawer", value: "drawer" },
            ],
            optionsHash: "layout-v1",
          },
        ],
      }}
      density="page"
      domainColour={null}
      domainLabel={null}
    />,
  );

  await screen.getByRole("textbox", { name: "Comment on Choose a layout" }).fill("Keep it compact");
  await screen.getByRole("button", { name: "Use a drawer" }).click();
  await expect.element(screen.getByRole("button", { name: "Approve" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Reject" })).not.toBeInTheDocument();
  expect(command).toHaveBeenCalledExactlyOnceWith({
    environmentId: "local",
    input: {
      workId: "work-1",
      card: {
        id: "layout",
        status: "open",
        title: "Choose a layout",
        ask: "How should we display the details?",
        comments: 0,
        optionsHash: "layout-v1",
      },
      option: "drawer",
      comment: "Keep it compact",
    },
  });
});

it("submits a free-text custom answer on an option card without selecting an option", async () => {
  command.mockClear();
  await using screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={{
        ...baseWork,
        cards: [
          {
            id: "targets",
            kind: "decision",
            title: "Choose rollout targets",
            ask: "Which hosts should receive the update?",
            status: "open",
            phase: "",
            context: "",
            plan: "",
            risk: "",
            recommend: "",
            decidedAt: null,
            comments: [],
            answerable: true,
            options: [
              { label: "Workstation only", value: "work" },
              { label: "Laptop only", value: "laptop" },
            ],
            optionsHash: "targets-v1",
          },
        ],
      }}
      density="page"
      domainColour={null}
      domainLabel={null}
    />,
  );

  await screen.getByRole("textbox", { name: "Comment on Choose rollout targets" }).fill("all");
  await screen.getByRole("button", { name: "Send Custom Answer" }).click();
  expect(command).toHaveBeenCalledExactlyOnceWith({
    environmentId: "local",
    input: {
      workId: "work-1",
      card: {
        id: "targets",
        status: "open",
        title: "Choose rollout targets",
        ask: "Which hosts should receive the update?",
        comments: 0,
        optionsHash: "targets-v1",
      },
      status: "answered",
      comment: "all",
    },
  });
});

it("answers a project decision over the HTTPS proxy and refreshes the work", async () => {
  command.mockClear();
  proxyOrigin.protocol = "https:";
  const originalFetch = window.fetch;
  const rawCard = {
    id: "rollout",
    title: "Ship rollout",
    ask: "Ship now?",
    status: "open",
    phase: "",
    kind: "decision",
    answerable: true,
    comments: [],
    context: "",
    plan: "",
    risk: "",
    recommend: "",
    decidedAt: null,
  };
  const posted = vi.fn();
  window.fetch = async (url, init) => {
    switch (url) {
      case "/api/tracker-eric/v1/projects/work-1":
        return Response.json({ revision: "fresh" });
      case "/api/tracker-eric/projects/work-1":
        return Response.json({ cards: [rawCard] });
      case "/api/tracker-eric/v1/projects/work-1/cards/rollout/answer":
        posted(init);
        return Response.json({ revision: "saved" });
      default:
        return originalFetch(url, init);
    }
  };
  onTestFinished(() => {
    proxyOrigin.protocol = "http:";
    window.fetch = originalFetch;
  });
  const refresh = vi.fn();
  await using screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={{ ...baseWork, cards: [rawCard] }}
      density="page"
      onDecisionSaved={refresh}
      domainColour={null}
      domainLabel={null}
    />,
  );
  await screen.getByRole("button", { name: "Approve" }).click();
  await expect.poll(() => refresh).toHaveBeenCalledTimes(1);
  expect(posted).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      method: "POST",
      credentials: "same-origin",
      body: JSON.stringify({ schemaVersion: 1, expectedRevision: "fresh", status: "approved" }),
    }),
  );
  expect(command).not.toHaveBeenCalled();
});
