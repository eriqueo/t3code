import { EnvironmentId, type TrackerWorkDetail } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { TrackerWorkView } from "./TrackerWorkView";

vi.mock("~/state/entities", () => ({ useThreadShell: () => null }));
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
  },
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => command }));
vi.mock("@effect/atom-react", async (original) => ({
  ...(await original<typeof import("@effect/atom-react")>()),
  useAtomValue: () => true,
}));
vi.mock("~/state/tracker", () => ({ errorText: String }));
// Cancel asks first; the test answers yes.
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: async () => true }));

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

it("starts a close-out agent that runs the project-closeout skill", async () => {
  startAgent.mockClear();
  await using screen = await render(
    <TrackerWorkView
      environmentId={EnvironmentId.make("local")}
      work={baseWork}
      density="page"
      domainColour={null}
      domainLabel={null}
    />,
  );
  await screen.getByRole("button", { name: "Close Out" }).click();

  await vi.waitFor(() =>
    expect(startAgent).toHaveBeenCalledWith("local", {
      workId: "work-1",
      key: expect.any(String),
      request: expect.stringContaining("project-closeout skill"),
      model: { instanceId: "codex", model: "gpt-5.4" },
    }),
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
  await expect.element(page.getByText(/Watching · checked every 15 minutes/)).toBeVisible();
  await expect.element(page.getByText(/then run the live test/)).toBeVisible();
  // Eric snoozes the conversation itself; the watch offers only Cancel.
  await expect.element(page.getByRole("button", { name: /Snooze/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Cancel" }).click();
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
    thread: { host: "hwc-laptop", threadId: "t1", title: "Chat", linkedAt: null },
    cards: [
      {
        id: "c1",
        kind: "decision",
        title: "Ship the sidebar",
        ask: "Release it today?",
        status: "open",
        phase: "P3",
        context: "Built and checked.",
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
  await screen.getByRole("textbox", { name: "Comment on Ship the sidebar" }).fill("Go ahead");
  await screen.getByRole("button", { name: "Approve" }).click();

  expect(command).toHaveBeenCalledWith({
    environmentId: "local",
    input: {
      workId: "work-1",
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
