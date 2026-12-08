import { EnvironmentId, type TrackerDomainPulse } from "@t3tools/contracts";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { DomainPulsePanel } from "./DomainPulsePanel";

const state = vi.hoisted(() => ({
  pulse: null as TrackerDomainPulse | null,
  error: null as string | null,
  ownerWorkId: "infra-orchestrator" as string | null,
  commands: [] as Array<unknown>,
  sentMessages: [] as Array<string>,
  answerCmd: { tag: "answer" },
  ackCmd: { tag: "ack" },
  ownerCmd: { tag: "owner" },
  trainCmd: { tag: "train" },
}));

vi.mock("~/state/tracker", () => ({
  useTrackerDomainPulse: () => ({
    value: state.pulse,
    error: state.error,
    loading: state.pulse === null,
    refresh: vi.fn(),
    refreshing: false,
  }),
  errorText: String,
}));

vi.mock("~/state/server", async (original) => {
  const server = await original<typeof import("~/state/server")>();
  return {
    ...server,
    serverEnvironment: {
      ...server.serverEnvironment,
      trackerAnswerDomainCard: { ...state.answerCmd, permissionAtom: () => null },
      trackerAckDomainWait: { ...state.ackCmd, permissionAtom: () => null },
      trackerThreadOwner: state.ownerCmd,
      trackerSetTrainAutoStart: { ...state.trainCmd, permissionAtom: () => null },
    },
  };
});

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (cmd: unknown) => async (payload: unknown) => {
    if (cmd === state.ownerCmd) {
      return { _tag: "Success", value: { workId: state.ownerWorkId } };
    }
    state.commands.push(payload);
    if ((cmd as { tag?: string }).tag === "train") {
      const autoStart = (payload as { input: { autoStart: boolean } }).input.autoStart;
      state.pulse = {
        ...state.pulse!,
        trainAutoStart: autoStart,
        fetchedAt: "2026-12-07T12:06:00Z",
      };
      return { _tag: "Success", value: state.pulse };
    }
    return {
      _tag: "Success",
      value: {
        ...state.pulse!,
        fetchedAt: "2026-12-07T12:05:00Z",
        digest: {
          ...state.pulse!.digest,
          decisions: [],
        },
      },
    };
  },
}));

vi.mock("@effect/atom-react", async (original) => ({
  ...(await original<typeof import("@effect/atom-react")>()),
  useAtomValue: () => true,
}));

const environmentId = EnvironmentId.make("environment:test");

const samplePulse = (): TrackerDomainPulse => ({
  host: "hwc-work",
  hubUrl: "http://hwc-work:8765",
  fetchedAt: "2026-12-07T12:00:00Z",
  domain: "infra",
  decisionSurface: "t3",
  orchestrator: "infra-orchestrator",
  target: { host: "hwc-work", threadId: "t-orch" },
  hash: "hash-1",
  attentionHash: "attn-1",
  counts: {
    active: 14,
    running: 5,
    waitingOnEric: 2,
    blocked: 1,
    prWatch: 2,
    hold: 1,
    idle: 3,
  },
  held: [{ project: "p-held", askKey: "p-held/c1", title: "Held ask" }],
  digest: {
    groupKey: "domain-pulse:infra",
    title: "Infra pulse",
    decisions: [
      {
        key: "alpha/pick",
        project: "alpha",
        projectTitle: "Alpha",
        cardId: "pick",
        title: "Choose rollout targets",
        question: "Which hosts?",
        kind: "choice",
        options: [
          { id: "work", label: "Workstation", consequence: "Fastest check", recommended: true },
          { id: "laptop", label: "Laptop" },
        ],
        urgency: "blocking",
        version: "v1",
      },
    ],
    waits: [
      {
        key: "wait:alpha/P2",
        project: "alpha",
        projectTitle: "Alpha",
        on: "eric",
        text: "Approve restart",
        due: "2026-12-08",
        severity: "amber",
      },
      {
        key: "wait:beta/P1",
        project: "beta",
        projectTitle: "Beta",
        on: "vendor",
        text: "External vendor reply",
      },
    ],
    acknowledgedWaits: [
      {
        key: "wait:gamma/P1",
        project: "gamma",
        projectTitle: "Gamma",
        on: "eric",
        text: "Shelved wait",
        acknowledgedUntil: "2026-12-09T09:00:00Z",
      },
    ],
    activeProjects: [
      {
        project: "alpha",
        title: "Alpha",
        state: "waiting-on-eric",
        summary: "Waiting for host choice",
        watches: 1,
      },
    ],
    moved: ["Alpha completed phase P1"],
    watching: ["PR #42 checks"],
  },
  cursor: {
    lastPushedAt: "2026-12-07T11:55:00Z",
    lastDigestId: "infra-1",
    lastThreadId: "t-orch",
    generation: 3,
    lastError: null,
  },
});

it("navigates Pulse, Projects and Trains with live counts and answers decisions in place including free-text overrides", async () => {
  state.pulse = samplePulse();
  state.commands = [];
  state.sentMessages = [];

  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={async (text) => {
        state.sentMessages.push(text);
      }}
    />,
  );

  // Header shows live uncapped counts.
  await expect.element(screen.getByText("14 active")).toBeVisible();
  await expect.element(screen.getByText("5 running")).toBeVisible();
  await expect.element(screen.getByText("2 waiting")).toBeVisible();
  await expect.element(screen.getByText("1 blocked")).toBeVisible();

  const pulseTab = screen.getByRole("tab", { name: /^Pulse/ });
  const projectsTab = screen.getByRole("tab", { name: /^Projects/ });
  await expect.element(pulseTab).toHaveAttribute("aria-selected", "true");
  expect(pulseTab.element().textContent).toBe("Pulse2");
  expect(projectsTab.element().textContent).toBe("Projects14");
  await expect.element(screen.getByText("Choose rollout targets")).toBeVisible();
  await expect.element(screen.getByText("Waiting for host choice")).not.toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Hub" }))
    .toHaveAttribute("href", "https://projects.hwc.iheartwoodcraft.com/?domain=infra");

  await projectsTab.click();
  await expect.element(screen.getByText("Waiting for host choice")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Alpha", exact: true }))
    .toHaveAttribute("href", "https://projects.hwc.iheartwoodcraft.com/p/alpha");
  await expect.element(screen.getByText("Choose rollout targets")).not.toBeVisible();
  await expect.element(screen.getByText("External vendor reply")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Alpha completed phase P1")).not.toBeInTheDocument();

  await screen.getByRole("button", { name: /Waiting, Watching & Held/ }).click();
  await expect.element(screen.getByText("External vendor reply")).toBeVisible();
  await expect.element(screen.getByText("PR #42 checks")).toBeVisible();
  await expect.element(screen.getByText(/Held ask/)).toBeVisible();

  await screen.getByRole("button", { name: /Recent Movement & Acknowledged/ }).click();
  await expect.element(screen.getByText("Alpha completed phase P1")).toBeVisible();
  await expect.element(screen.getByText("Shelved wait")).toBeVisible();

  await pulseTab.click();
  // Typing a free-text override on a choice card submits via trackerAnswerDomainCard without an option.
  await screen.getByRole("textbox", { name: "Comment on Choose rollout targets" }).fill("all");
  await screen.getByRole("button", { name: "Send Custom Answer" }).click();

  expect(state.commands).toEqual([
    {
      environmentId,
      input: {
        domain: "infra",
        workId: "alpha",
        cardId: "pick",
        expectedVersion: "v1",
        expectedTitle: "Choose rollout targets",
        expectedQuestion: "Which hosts?",
        expectedKind: "choice",
        status: "answered",
        comment: "all",
        autoHandoff: false,
      },
    },
  ]);

  // Acknowledge wait calls trackerAckDomainWait with text stale guard.
  await screen.getByRole("button", { name: "Acknowledge" }).click();
  expect(state.commands[1]).toEqual({
    environmentId,
    input: {
      domain: "infra",
      project: "alpha",
      key: "wait:alpha/P2",
      action: "acknowledge",
      text: "Approve restart",
    },
  });

  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  await screen.getByRole("textbox", { name: "Your reply" }).fill("Restart after lunch");
  await screen.getByRole("button", { name: "Send Reply" }).click();
  await expect.element(screen.getByText("Sent: Reply")).toBeVisible();
  expect(state.commands[2]).toMatchObject({
    environmentId,
    input: {
      domain: "infra",
      project: "alpha",
      key: "wait:alpha/P2",
      action: "reply",
      text: "Approve restart",
      comment: "Restart after lunch",
    },
  });
  expect(state.sentMessages).toHaveLength(0);

  // Sending a project Steer shows a receipt while keeping controls available for follow-up actions.
  await projectsTab.click();
  state.ownerWorkId = "infra-orchestrator";
  await screen.getByRole("button", { name: "Actions for Alpha" }).click();
  await screen.getByRole("button", { name: "Steer" }).click();
  await screen.getByRole("textbox", { name: "Instruction for Alpha" }).fill("Rebase first");
  await screen.getByRole("button", { name: "Send Steer" }).click();
  await expect.element(screen.getByText("Sent: Steer")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Actions for Alpha" })).toBeVisible();
  expect(state.sentMessages).toHaveLength(1);

  // If the orchestrator was relinked between render and click, dispatch verifies live owner and refuses to send.
  state.ownerWorkId = null;
  await screen.getByRole("button", { name: "Actions for Alpha" }).click();
  await screen.getByRole("button", { name: "Close" }).click();
  await screen.getByRole("button", { name: "Send Close" }).click();
  expect(state.sentMessages).toHaveLength(1);
});

it("hides conversation-sending controls when browsing an unlinked or moved orchestrator", async () => {
  state.pulse = samplePulse();
  state.commands = [];
  state.sentMessages = [];

  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-old-moved-thread"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={async (text) => {
        state.sentMessages.push(text);
      }}
    />,
  );

  // Even if onSendToConversation is defined, pulse.target mismatch hides conversation-sending controls.
  await expect.element(screen.getByRole("button", { name: "Acknowledge" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Accept" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Reply" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Actions for Alpha" }))
    .not.toBeInTheDocument();
});

it("switches automatic trains for every domain from the Trains tab", async () => {
  state.pulse = { ...samplePulse(), trainAutoStart: true };
  state.commands = [];

  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={undefined}
    />,
  );

  await screen.getByRole("tab", { name: "Trains" }).click();
  const toggle = screen.getByRole("switch", { name: "Auto-run trains" });
  await expect.element(toggle).toBeChecked();
  await expect.element(toggle).toBeEnabled();
  await expect
    .element(screen.getByText("On for every domain: ready work ships by itself."))
    .toBeVisible();

  await toggle.click();
  expect(state.commands).toEqual([{ environmentId, input: { domain: "infra", autoStart: false } }]);
  await expect.element(toggle).not.toBeChecked();
  await expect
    .element(screen.getByText("Off for every domain: only Run train starts a train."))
    .toBeVisible();
  // The sidebar offers no Run train of its own; the hub page and work view keep that.
  await expect.element(screen.getByRole("button", { name: /Run train/ })).not.toBeInTheDocument();
});

it("disables the automatic trains switch on a hub that predates it", async () => {
  state.pulse = samplePulse();
  state.commands = [];

  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={undefined}
    />,
  );

  await screen.getByRole("tab", { name: "Trains" }).click();
  const toggle = screen.getByRole("switch", { name: "Auto-run trains" });
  await expect.element(toggle).toBeDisabled();
  await expect
    .element(screen.getByText("This tracker hub has no switch yet. Update the hub to use it."))
    .toBeVisible();
  expect(state.commands).toEqual([]);
});

it("keeps Pulse readable at desktop sidebar and phone widths in dark mode", async () => {
  const original = { width: window.innerWidth, height: window.innerHeight };
  const wasDark = document.documentElement.classList.contains("dark");
  onTestFinished(async () => {
    state.error = null;
    document.documentElement.classList.toggle("dark", wasDark);
    await page.viewport(original.width, original.height);
  });
  document.documentElement.classList.add("dark");
  state.pulse = samplePulse();
  state.error = "Connection timed out";
  await using screen = await render(
    <div className="mx-auto w-full max-w-sm bg-background p-3 text-foreground">
      <DomainPulsePanel
        environmentId={environmentId}
        threadId="t-orch"
        domainId="infra"
        domainLabel="Infra"
        domainColour={null}
        onSendToConversation={undefined}
      />
    </div>,
  );

  for (const width of [1360, 390]) {
    await page.viewport(width, 900);
    const sidebar = screen.container.querySelector<HTMLElement>("[data-domain-pulse]")!;
    expect(sidebar.scrollWidth).toBeLessThanOrEqual(sidebar.clientWidth);
    const notice = screen.getByRole("alert");
    await expect.element(notice).toBeVisible();
    const surface = getComputedStyle(sidebar.parentElement!);
    expect(getComputedStyle(notice.element()).backgroundColor).toBe(surface.backgroundColor);
    const description = notice.element().querySelector("[data-slot=alert-description]")!;
    expect(getComputedStyle(description).color).toBe(surface.color);
    await expect.element(screen.getByRole("tab", { name: /^Pulse/ })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Acknowledge" })).toBeVisible();
    if (width === 390) {
      await expect
        .element(screen.getByRole("button", { name: "Refresh", exact: true }))
        .toBeVisible();
      expect(
        screen.getByRole("button", { name: "Acknowledge" }).element().getBoundingClientRect()
          .height,
      ).toBeGreaterThanOrEqual(44);
    }
  }
});
