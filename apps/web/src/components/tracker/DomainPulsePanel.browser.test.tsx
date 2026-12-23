import { EnvironmentId, type TrackerDomainPulse } from "@t3tools/contracts";
import { Cause } from "effect";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { toastManager } from "../ui/toast";
import { DomainPulsePanel } from "./DomainPulsePanel";

const state = vi.hoisted(() => ({
  protocol: "http:",
  pulse: null as TrackerDomainPulse | null,
  error: null as string | null,
  ownerWorkId: "infra-orchestrator" as string | null,
  commands: [] as Array<unknown>,
  sentMessages: [] as Array<string>,
  scheduledTasks: [] as Array<unknown>,
  scheduledTasksError: null as unknown,
  threadShells: [] as Array<unknown>,
  navigate: vi.fn(),
  refresh: vi.fn(),
  answerCmd: { tag: "answer" },
  ackCmd: { tag: "ack" },
  ownerCmd: { tag: "owner" },
  trainCmd: { tag: "train" },
  investigateCmd: { tag: "investigate" },
  investigateResult: {
    state: "queued" as "queued" | "alreadyRunning" | "noOpenTickets" | "coolingDown" | "blocked",
    reason: null as string | null,
    openCount: 2,
  },
  investigateFailure: null as Error | null,
  permitted: true,
}));

vi.mock("./trackerEricProxy", async (original) => {
  const proxy = await original<typeof import("./trackerEricProxy")>();
  const { withTrackerEricProxy } = proxy;
  return {
    ...proxy,
    withTrackerEricProxy: (
      operation: Parameters<typeof withTrackerEricProxy>[0],
      options: Parameters<typeof withTrackerEricProxy>[1],
    ) => withTrackerEricProxy(operation, { ...options, protocol: state.protocol }),
  };
});

vi.mock("~/state/tracker", () => ({
  useTrackerDomainPulse: () => ({
    value: state.pulse,
    error: state.error,
    loading: state.pulse === null,
    refresh: state.refresh,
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
      trackerInvestigateTickets: { ...state.investigateCmd, permissionAtom: () => null },
    },
  };
});

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (cmd: unknown) => async (payload: unknown) => {
    if (cmd === state.ownerCmd) {
      return { _tag: "Success", value: { workId: state.ownerWorkId } };
    }
    state.commands.push(payload);
    if ((cmd as { tag?: string }).tag === "investigate") {
      if (state.investigateFailure !== null) {
        return { _tag: "Failure", cause: Cause.fail(state.investigateFailure) };
      }
      return { _tag: "Success", value: state.investigateResult };
    }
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

vi.mock("~/state/query", async (original) => ({
  ...(await original<typeof import("~/state/query")>()),
  useEnvironmentQuery: () =>
    state.scheduledTasksError !== null
      ? { data: null, error: state.scheduledTasksError }
      : { data: { tasks: state.scheduledTasks, timeZone: "America/Denver" }, error: null },
}));

vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  useThreadShells: () => state.threadShells,
}));

// The real chip resolves threads through environment atoms this file stubs out; keep its label
// markup so the sidebar's wrapping rule is tested against the real ellipsis classes.
vi.mock("../chat/MarkdownThreadLink", async () => {
  const { ContextChip, ContextChipLabel } = await import("../ContextChip");
  return {
    MarkdownThreadLink: (props: { readonly label?: string }) => (
      <ContextChip kind="thread">
        <ContextChipLabel>{props.label}</ContextChipLabel>
      </ContextChip>
    ),
  };
});

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => state.navigate,
}));

vi.mock("@effect/atom-react", async (original) => ({
  ...(await original<typeof import("@effect/atom-react")>()),
  useAtomValue: () => state.permitted,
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

function renderSampleDomain(pulse = samplePulse()) {
  state.pulse = pulse;
  state.commands = [];
  state.sentMessages = [];

  return render(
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
}

it("shows reported evidence, requests a review without answering and filters domain panels", async () => {
  const pulse = samplePulse();
  state.ownerWorkId = "infra-orchestrator";
  await using screen = await renderSampleDomain({
    ...pulse,
    cardHashes: { "alpha/pick": "a".repeat(64) },
    digest: {
      ...pulse.digest,
      decisions: pulse.digest.decisions.map((d) => ({
        ...d,
        context:
          "Production rollout\nBlast radius: high\nTested: 22 checks passed\nScreenshot: evidence/layout.png",
      })),
      panels: [{ title: "Deployment calls", source: "decisions", filter: "rollout" }],
      outcomes: [
        {
          project: "alpha",
          label: "Rollout rehearsal",
          date: "2026-12-13",
          runs: 3,
          retries: 1,
          delegates: 2,
          tokens: 2000,
          usd: null,
          partial: true,
        },
      ],
    },
  });
  await expect.element(screen.getByText("22 checks passed")).toBeVisible();
  await expect.element(screen.getByText("High", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Screenshot" }))
    .toHaveAttribute(
      "href",
      "https://projects.hwc.iheartwoodcraft.com/files/alpha/evidence/layout.png",
    );
  const review = screen.getByRole("button", { name: "Request independent review" });
  state.ownerWorkId = null;
  await review.click();
  expect(state.sentMessages).toHaveLength(0);
  state.ownerWorkId = "infra-orchestrator";
  await review.click();
  expect(state.sentMessages).toHaveLength(1);
  expect(state.sentMessages[0]).toContain("alpha/pick");
  expect(state.sentMessages[0]).not.toContain("Production rollout");
  expect(state.commands).toHaveLength(0);
  await screen.getByText("Deployment calls", { exact: true }).click();
  const search = screen.getByRole("searchbox", { name: "Deployment calls" });
  await expect.element(search).toHaveValue("rollout");
  await search.fill("not present");
  await expect.element(screen.getByText("No matching rows")).toBeVisible();
  await screen.getByText("Outcome costs", { exact: true }).click();
  await expect.element(screen.getByText("Cost unknown")).toBeVisible();
  await expect.element(screen.getByText("Rollout rehearsal")).toBeVisible();
});

it("keeps unsafe evidence inert and distinguishes missing tickets from no matches", async () => {
  const pulse = samplePulse();
  await using screen = await renderSampleDomain({
    ...pulse,
    ticketsUnavailable: true,
    digest: {
      ...pulse.digest,
      insightsIncomplete: true,
      decisions: pulse.digest.decisions.map((d) => ({
        ...d,
        context:
          "Screenshot: evidence/../other.png\nScreenshot: https://example.org/a.png\nVerified: independent\nSensitivity: none",
      })),
      panels: [{ title: "Pending fixes", source: "tickets", filter: "claimed" }],
    },
  });
  expect(screen.getByRole("link", { name: "Screenshot" }).query()).toBeNull();
  expect(screen.getByText("Agent report").query()).toBeNull();
  expect(screen.getByRole("button", { name: "Request independent review" }).query()).toBeNull();
  await expect
    .element(screen.getByText("Some dashboard or cost data could not be shown."))
    .toBeVisible();
  await screen.getByText("Pending fixes").click();
  await expect.element(screen.getByText("Tickets unavailable")).toBeVisible();
  expect(screen.getByText("No matching rows").query()).toBeNull();
});

it("navigates Pulse and Projects with live counts", async () => {
  await using screen = await renderSampleDomain();
  // Header shows live uncapped counts.
  await expect.element(screen.getByText("14 active")).toBeVisible();
  await expect.element(screen.getByText("5 running")).toBeVisible();
  await expect.element(screen.getByText("2 waiting")).toBeVisible();
  await expect.element(screen.getByText("1 blocked")).toBeVisible();

  const pulseTab = screen.getByRole("tab", { name: /^Pulse/ });
  const projectsTab = screen.getByRole("tab", { name: /^Projects/ });
  await expect.element(pulseTab).toHaveAttribute("aria-selected", "true");
  expect(pulseTab.element().textContent).toBe("Pulse2");
  // The Projects tab says how many are running right now.
  expect(projectsTab.element().textContent).toBe("Projects145 live");
  await expect.element(screen.getByText("Choose rollout targets")).toBeVisible();
  await expect.element(screen.getByText("Waiting for host choice")).not.toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Hub" }))
    .toHaveAttribute("href", "https://projects.hwc.iheartwoodcraft.com/d/infra");

  await projectsTab.click();
  await expect.element(screen.getByText("Waiting for host choice")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Alpha", exact: true }))
    .toHaveAttribute("href", "https://projects.hwc.iheartwoodcraft.com/p/alpha");
  await expect.element(screen.getByText("Choose rollout targets")).not.toBeVisible();
  await expect.element(screen.getByText("External vendor reply")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Alpha completed phase P1")).not.toBeInTheDocument();

  await screen.getByRole("button", { name: /^Waiting & Held/ }).click();
  await expect.element(screen.getByText("External vendor reply")).toBeVisible();
  await expect.element(screen.getByText("PR #42 checks")).toBeVisible();
  await expect.element(screen.getByText(/Held ask/)).toBeVisible();

  await screen.getByRole("button", { name: /^Recent & Acked/ }).click();
  await expect.element(screen.getByText("Alpha completed phase P1")).toBeVisible();
  await expect.element(screen.getByText("Shelved wait")).toBeVisible();

  await pulseTab.click();
  await expect.element(screen.getByText("Choose rollout targets")).toBeVisible();
});

it("answers a decision with free text, acknowledges a wait and replies", async () => {
  await using screen = await renderSampleDomain();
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
});

it("sends a steer and refuses to send after the orchestrator is relinked", async () => {
  await using screen = await renderSampleDomain();
  const projectsTab = screen.getByRole("tab", { name: /^Projects/ });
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

  await screen.getByRole("tab", { name: /^Trains/ }).click();
  const toggle = screen.getByRole("switch", { name: "Auto-run trains" });
  await expect.element(toggle).toBeChecked();
  await expect.element(toggle).toBeEnabled();
  await expect
    .element(
      screen.getByText(
        "On for every domain: ready work ships by itself. Run train ships all waiting repos (including T3 if queued).",
      ),
    )
    .toBeVisible();

  await toggle.click();
  expect(state.commands).toEqual([{ environmentId, input: { domain: "infra", autoStart: false } }]);
  await expect.element(toggle).not.toBeChecked();
  await expect
    .element(
      screen.getByText(
        "Off for every domain: Run train ships all waiting repos (including T3 if queued).",
      ),
    )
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

  await screen.getByRole("tab", { name: /^Trains/ }).click();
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

it("renders pending release approvals in Pulse and Trains, approves via Caddy proxy, and handles fallback outside Caddy", async () => {
  const originalFetch = window.fetch;
  const fetchCalls: Array<{ readonly url: string; readonly method: string }> = [];
  let nextStatus = 200;
  let nextBody: unknown = { status: "approved" };
  window.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("/api/tracker-eric/")) {
      return originalFetch(input, init);
    }
    fetchCalls.push({ url, method: init?.method ?? "GET" });
    return new Response(JSON.stringify(nextBody), {
      status: nextStatus,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof window.fetch;
  onTestFinished(() => {
    window.fetch = originalFetch;
  });

  state.refresh.mockClear();
  state.pulse = {
    ...samplePulse(),
    pendingReleases: [
      {
        id: "rel-nixos-5283fa04-5504b5cd",
        repo: "nixos",
        commitSha: "5283fa040ff6dfaf1616f92c3903d7971671008f",
        checksHash: "5504b5cd",
        riskyPaths: ["domains/agents/isolation/index.nix", "flake.nix"],
        summary: "Isolate hwc-work agents, Fix T3 updater",
        status: "pending",
        requestedAt: "2026-12-08T10:57:06-07:00",
      },
    ],
  };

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

  // Pulse tab count includes the pending release (1 release + 1 decision + 1 wait = 3).
  const pulseTab = screen.getByRole("tab", { name: /^Pulse/ });
  const trainsTab = screen.getByRole("tab", { name: /^Trains/ });
  expect(pulseTab.element().textContent).toBe("Pulse3");
  expect(trainsTab.element().textContent).toBe("Trains1");

  // Pending release card shows repo, short SHA, risky paths count, and summary at top of Pulse.
  await expect.element(screen.getByText("5283fa04").first()).toBeVisible();
  await expect.element(screen.getByText("2 risky paths").first()).toBeVisible();
  await expect
    .element(screen.getByText("Isolate hwc-work agents, Fix T3 updater").first())
    .toBeVisible();

  // Outside Caddy (404): shows honest fallback message and link to Projects hub.
  nextStatus = 404;
  nextBody = { error: "not found" };
  await screen.getByRole("button", { name: "Approve release" }).first().click();
  await expect.poll(() => fetchCalls.length).toBe(1);
  expect(fetchCalls[0]).toEqual({
    url: "/api/tracker-eric/v1/releases/rel-nixos-5283fa04-5504b5cd/approve",
    method: "POST",
  });
  await expect
    .element(
      screen.getByText(/Direct release approval requires T3 Code over HTTPS via Caddy/).first(),
    )
    .toBeVisible();
  expect(state.refresh).not.toHaveBeenCalled();

  // Over Caddy (200): succeeds, shows receipt, and immediately refreshes the pulse.
  nextStatus = 200;
  nextBody = { status: "approved" };
  await screen.getByRole("button", { name: "Approve release" }).first().click();
  await expect.poll(() => fetchCalls.length).toBe(2);
  expect(fetchCalls[1]).toEqual({
    url: "/api/tracker-eric/v1/releases/rel-nixos-5283fa04-5504b5cd/approve",
    method: "POST",
  });
  await expect.element(screen.getByText("Release approved").first()).toBeVisible();
  await expect.poll(() => state.refresh.mock.calls.length).toBe(1);

  // Trains tab also reflects the approved receipt for the same release.
  await trainsTab.click();
  await expect.element(screen.getByText("Release approved").nth(1)).toBeVisible();
});

it("uses the HTTPS proxy for domain decisions and waits and reports Tracker refusals", async () => {
  state.pulse = samplePulse();
  state.ownerWorkId = "infra-orchestrator";
  state.protocol = "https:";
  state.commands.length = 0;
  state.refresh.mockClear();
  const originalFetch = window.fetch;
  const post = vi.fn();
  const toast = vi.spyOn(toastManager, "add");
  window.fetch = async (url, init) => {
    switch (url) {
      case "/api/tracker-eric/v1/projects/alpha":
        return Response.json({ revision: "alpha-fresh" });
      case "/api/tracker-eric/projects/alpha":
        return Response.json({
          cards: [
            {
              id: "pick",
              title: "Choose rollout targets",
              ask: "Which hosts?",
              kind: "decision",
              status: "open",
              optionsHash: "v1",
              options: [{ value: "work", label: "Workstation" }],
            },
          ],
        });
      case "/api/tracker-eric/v1/projects/alpha/cards/pick/answer":
        post(url, JSON.parse(String(init?.body)));
        return Response.json({ revision: "alpha-saved" });
      case "/api/tracker-eric/v1/answers/batch": {
        const body = JSON.parse(String(init?.body));
        post(url, body);
        return body.waitActions[0].action === "acknowledge"
          ? Response.json({ results: [], waitResults: [{ ok: true }] })
          : Response.json(
              { code: "unauthorized", reason: "valid Eric caller key required" },
              { status: 401 },
            );
      }
      default:
        return originalFetch(url, init);
    }
  };
  onTestFinished(() => {
    window.fetch = originalFetch;
    state.protocol = "http:";
    toast.mockRestore();
  });
  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={async () => {}}
    />,
  );

  await screen.getByRole("textbox", { name: "Comment on Choose rollout targets" }).fill("all");
  await screen.getByRole("button", { name: "Send Custom Answer" }).click();
  await expect
    .poll(() => toast)
    .toHaveBeenCalledWith(
      expect.objectContaining({ title: "Saved answer for Choose rollout targets" }),
    );
  expect(post).toHaveBeenNthCalledWith(1, "/api/tracker-eric/v1/projects/alpha/cards/pick/answer", {
    schemaVersion: 1,
    expectedRevision: "alpha-fresh",
    status: "answered",
    comment: "all",
  });
  await screen.getByRole("button", { name: "Acknowledge" }).click();
  await expect
    .poll(() => toast)
    .toHaveBeenCalledWith(expect.objectContaining({ title: "Acknowledged wait" }));
  expect(post).toHaveBeenNthCalledWith(2, "/api/tracker-eric/v1/answers/batch", {
    answers: [],
    waitActions: [
      {
        project: "alpha",
        key: "wait:alpha/P2",
        action: "acknowledge",
        text: "Approve restart",
        comment: null,
        actionId: expect.stringMatching(/^ddw-[0-9a-f]{32}$/),
      },
    ],
  });
  expect(state.refresh).toHaveBeenCalledTimes(2);

  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  await screen.getByRole("textbox", { name: "Your reply" }).fill("Restart after lunch");
  await screen.getByRole("button", { name: "Send Reply" }).click();
  await expect
    .poll(() => toast)
    .toHaveBeenCalledWith(
      expect.objectContaining({
        description: expect.stringContaining("HTTP 401: valid Eric caller key required"),
      }),
    );
  expect(state.commands).toHaveLength(0);
});

it("renders self-contained waits with drill-down, Tickets tab, compact Standing badge, and header actions menu", async () => {
  const pulse = samplePulse();
  state.pulse = {
    ...pulse,
    tickets: [
      {
        id: "infra-212",
        status: "open",
        kind: "bug",
        title: "Caddy X-Real-IP includes client port",
        anchor: "domains/networking/reverseProxy/index.nix:98",
        check: "rg -c 'X-Real-IP' /etc/caddy/caddy_config prints 0",
        host: "hwc-work",
      },
      {
        id: "infra-168",
        status: "owned",
        kind: "bug",
        title: "Agent UID can read gauntlets Firestore private key",
        anchor: "domains/secrets/declarations/generated.nix",
        check: "As UID 1001: test ! -r /run/agenix/sr-gauntlet-firestore",
        owner: "datax-firestore-readonly-broker",
        host: "hwc-work",
        urgent: true,
      },
    ],
    ticketCounts: { open: 1, owned: 1, claimed: 0 },
    digest: {
      ...pulse.digest,
      decisions: [
        {
          ...pulse.digest.decisions[0]!,
          context: "Detailed background for inline drill-down.",
        },
      ],
      waits: [
        {
          key: "wait:broker/P1",
          project: "broker",
          projectTitle: "Firestore Broker",
          phase: "P1",
          on: "eric",
          need: "in-person",
          where: "hwc-work terminal",
          text: "Run staging wizard on hwc-work",
          action: {
            kind: "terminal",
            why: "Locks the Firestore key to root so interactive agents cannot read it.",
            command: "bash /var/tmp/stage-wizard.sh",
            url: "https://console.firebase.google.com/project/demo/settings",
            steps: ["Open Service Accounts", "Click Generate new private key"],
            context: "Agent UID 1001 is sandboxed out of sudo and GCP admin.",
          },
          due: "2026-12-16",
          severity: "amber",
          url: "https://projects.hwc.iheartwoodcraft.com/p/broker/roadmap",
        },
      ],
    },
  };
  const onSend = vi.fn(async () => {});
  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId={pulse.target!.threadId}
      domainId="infra"
      domainLabel="Infra"
      domainColour="#7e94a8"
      standingReason="infra-orchestrator is standing, so it cannot be closed."
      headerMenu={<button type="button">Actions</button>}
      onSendToConversation={onSend}
      agentActions={<div>Legacy bottom actions should not render</div>}
    />,
  );

  // Compact standing badge + header menu present, legacy bottom pile suppressed.
  await expect.element(screen.getByText("Standing")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Actions" })).toBeVisible();
  expect(screen.getByText("Legacy bottom actions should not render").query()).toBeNull();

  // Self-contained wait renders why, command, URL, numbered steps, and inline drill-down.
  await expect
    .element(
      screen.getByText("Locks the Firestore key to root so interactive agents cannot read it."),
    )
    .toBeVisible();
  await expect.element(screen.getByText("bash /var/tmp/stage-wizard.sh")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: /console\.firebase\.google\.com/ }))
    .toBeVisible();
  // Numbered steps sit under the wait's collapsed Details, with its background.
  expect(screen.getByText("Open Service Accounts").element().checkVisibility()).toBe(false);
  const waitDetails = screen.container.querySelector<HTMLElement>("[data-wait-drilldown] summary")!;
  waitDetails.click();
  await expect.element(screen.getByText("Open Service Accounts")).toBeVisible();
  await expect
    .element(screen.getByText("Agent UID 1001 is sandboxed out of sudo and GCP admin."))
    .toBeVisible();

  // Decision card inline drill-down renders context.
  screen.container.querySelector<HTMLElement>("[data-card-details] summary")!.click();
  await expect
    .element(screen.getByText("Detailed background for inline drill-down."))
    .toBeVisible();

  // Tickets tab groups Needs Triage before In Progress, expands inline, and asks orchestrator.
  const ticketsTab = screen.getByRole("tab", { name: /^Tickets/ });
  expect(ticketsTab.element().textContent).toBe("Tickets21 need owner");
  await ticketsTab.click();
  const rows = [...document.querySelectorAll("[data-ticket-id]")].map((el) =>
    el.getAttribute("data-ticket-id"),
  );
  expect(rows).toEqual(["infra-212", "infra-168"]);
  await screen.getByText("Inspect ticket").nth(1).click();
  await expect
    .element(screen.getByText("domains/secrets/declarations/generated.nix"))
    .toBeVisible();
  await screen.getByRole("button", { name: "Ask orchestrator" }).first().click();
  expect(onSend).toHaveBeenCalledWith(expect.stringContaining("infra-168"));
});

it("groups, filters, collapses, investigates, and live-updates tickets across any domain", async () => {
  const pulse = samplePulse();
  state.commands = [];
  state.refresh.mockClear();
  state.investigateResult = { state: "queued", reason: null, openCount: 2 };
  state.pulse = {
    ...pulse,
    domain: "datax",
    orchestrator: "datax-orchestrator",
    tickets: [
      {
        id: "datax-10",
        status: "open",
        title: "Open ingestion stall",
        anchor: "src/ingest.ts",
        check: "npm test",
        host: "hwc-work",
        urgent: true,
      },
      {
        id: "datax-11",
        status: "reopened",
        title: "Reopened retry mismatch",
        anchor: "src/retry.ts",
        check: "npm test",
        host: "hwc-xps",
      },
      {
        id: "datax-12",
        status: "owned",
        title: "Owned billing worker",
        owner: "delegate:fix-billing",
        host: "hwc-work",
      },
      {
        id: "datax-13",
        status: "claimed",
        title: "Claimed cache fix",
        owner: "delegate:fix-cache",
        revision: "deadbeef1234",
        host: "hwc-xps",
      },
    ],
    ticketCounts: { open: 1, reopened: 1, owned: 1, claimed: 1, urgent: 1, total: 4 },
  };

  const renderPanel = () => (
    <DomainPulsePanel
      environmentId={environmentId}
      threadId={pulse.target!.threadId}
      domainId="datax"
      domainLabel="DataX"
      domainColour="#81a1c1"
      headerMenu={<button type="button">Actions</button>}
      onSendToConversation={async () => {}}
    />
  );

  await using screen = await render(renderPanel());
  await screen.getByRole("tab", { name: /^Tickets/ }).click();

  // Groups render with accurate headings and counts, controlled by toggleable filter pills (no dropdowns).
  expect(screen.container.querySelector('[data-ticket-group="triage"]')?.textContent).toContain(
    "Needs triage2",
  );
  expect(
    screen.container.querySelector('[data-ticket-group="in-progress"]')?.textContent,
  ).toContain("In progress1");
  expect(
    screen.container.querySelector('[data-ticket-group="ready-to-verify"]')?.textContent,
  ).toContain("Fix ready · verifying1");

  // Toggling the Triage pill off hides triage tickets while keeping other groups visible.
  const triagePill = screen.container.querySelector<HTMLButtonElement>(
    '[data-ticket-filter="open"]',
  )!;
  expect(triagePill.getAttribute("aria-pressed")).toBe("true");
  triagePill.click();
  await expect.poll(() => triagePill.getAttribute("aria-pressed")).toBe("false");
  expect(document.querySelector('[data-ticket-id="datax-10"]')).toBeNull();
  expect(document.querySelector('[data-ticket-id="datax-12"]')).not.toBeNull();
  triagePill.click();
  await expect.poll(() => triagePill.getAttribute("aria-pressed")).toBe("true");

  // Urgent + Host + Search filters work cleanly.
  const urgentPill = screen.container.querySelector<HTMLButtonElement>(
    '[data-ticket-filter="urgent"]',
  )!;
  urgentPill.click();
  await expect.poll(() => urgentPill.getAttribute("aria-pressed")).toBe("true");
  expect(
    [...document.querySelectorAll("[data-ticket-id]")].map((el) =>
      el.getAttribute("data-ticket-id"),
    ),
  ).toEqual(["datax-10"]);

  urgentPill.click();
  await expect.poll(() => urgentPill.getAttribute("aria-pressed")).toBe("false");
  await screen.getByRole("combobox", { name: "Filter by host" }).selectOptions("hwc-xps");
  expect(
    [...document.querySelectorAll("[data-ticket-id]")].map((el) =>
      el.getAttribute("data-ticket-id"),
    ),
  ).toEqual(["datax-11", "datax-13"]);

  await screen.getByRole("searchbox", { name: "Search tickets" }).fill("cache");
  expect(
    [...document.querySelectorAll("[data-ticket-id]")].map((el) =>
      el.getAttribute("data-ticket-id"),
    ),
  ).toEqual(["datax-13"]);

  await screen.getByRole("button", { name: "Clear filters" }).click();
  expect(document.querySelectorAll("[data-ticket-id]").length).toBe(4);

  // Investigate tickets button shows unassigned triage count, invokes RPC, refreshes pulse, and stays disabled until refreshed.
  const investigateBtn = screen.getByRole("button", { name: "Investigate tickets (2)" });
  await expect.element(investigateBtn).toBeEnabled();
  await investigateBtn.click();
  expect(state.commands).toEqual([{ environmentId, input: { domain: "datax" } }]);
  expect(state.refresh).toHaveBeenCalledTimes(1);
  await expect.element(screen.getByRole("button", { name: "Investigating…" })).toBeDisabled();
  await expect.element(screen.getByText(/Started ticket investigation on DataX/)).toBeVisible();

  // Live poll update: sweepActive keeps button disabled with Investigating… and ticket transitions reflect live.
  state.pulse = {
    ...state.pulse,
    fetchedAt: "2026-12-07T12:05:00Z",
    sweepActive: true,
    tickets: [
      {
        id: "datax-10",
        status: "owned",
        title: "Open ingestion stall",
        owner: "delegate:fix-ingest",
        host: "hwc-work",
        urgent: true,
      },
      {
        id: "datax-12",
        status: "claimed",
        title: "Owned billing worker",
        owner: "delegate:fix-billing",
        revision: "cafebabe",
        host: "hwc-work",
      },
    ],
    ticketCounts: { open: 0, reopened: 0, owned: 1, claimed: 1, urgent: 1, total: 2 },
  };
  await screen.rerender(renderPanel());

  await expect.element(screen.getByRole("button", { name: "Investigating…" })).toBeDisabled();
  await expect.element(screen.getByText(/Sweep active on DataX orchestrator/)).toBeVisible();
  expect(document.querySelector('[data-ticket-group="triage"]')).toBeNull();
  expect(
    [...document.querySelectorAll('[data-ticket-group="in-progress"] [data-ticket-id]')].map((el) =>
      el.getAttribute("data-ticket-id"),
    ),
  ).toEqual(["datax-10"]);
  expect(
    [...document.querySelectorAll('[data-ticket-group="ready-to-verify"] [data-ticket-id]')].map(
      (el) => el.getAttribute("data-ticket-id"),
    ),
  ).toEqual(["datax-12"]);

  // Once the sweep finishes (sweepActive clears on a newer poll), the stale "Started" notice is gone.
  state.pulse = {
    ...state.pulse,
    fetchedAt: "2026-12-07T12:06:00Z",
    sweepActive: false,
  };
  await screen.rerender(renderPanel());
  expect(screen.getByText(/Started ticket investigation on DataX/).query()).toBeNull();
});

it("keeps Tickets cards, titles, owners, filters, and expanded details within a narrow 378px desktop sidebar without horizontal overflow", async () => {
  await page.viewport(1360, 900);
  const pulse = samplePulse();
  state.pulse = {
    ...pulse,
    tickets: [
      {
        id: "infra-168",
        status: "open",
        kind: "bug",
        title: "Security: hwc-work agent UID can read the gauntlets’ Firestore private key",
        anchor: "domains/secrets/declarations/generated.nix: sr-gauntlet-firestore",
        check: "As UID 1001 on hwc-work, test ! -r /run/agenix/sr-gauntlet-firestore exits 0",
        host: "hwc-work",
        urgent: true,
        updatedAt: "2026-12-09T12:02:29-07:00",
      },
      {
        id: "infra-220",
        status: "owned",
        kind: "bug",
        title: "SR gauntlet runner rejects the protected DataX source checkout",
        anchor: "domains/automation/sr-gauntlet/index.nix",
        check: "sr-gauntlet runs cleanly",
        owner: "delegate:fix-gauntlet-protected-repos-extra-long-unbroken-name",
        host: "hwc-work",
        urgent: true,
        updatedAt: "2026-12-09T12:37:00-07:00",
      },
      {
        id: "infra-195",
        status: "claimed",
        kind: "bug",
        title: "hwc-work nightly BorgBackup fails (worker-failed) after T3 isolation",
        anchor:
          "/var/lib/borg/hwc-work/very-long-unbroken-segment-with-no-spaces-whatsoever-1234567890",
        check: "systemctl start borgbackup-job-hwc-work",
        owner: "delegate:fix-hwc-work-borg-t3-isolation",
        revision: "abcdef1234567890",
        host: "hwc-work",
        updatedAt: "2026-12-09T12:15:00-07:00",
      },
    ],
    ticketCounts: { open: 1, owned: 1, claimed: 1, urgent: 2, total: 3 },
  };
  await using screen = await render(
    <div style={{ width: 378, height: 878 }} className="flex min-h-0 flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-right-panel-surface-content>
        <div
          data-testid="tracker-scrollport"
          className="scrollbar-gutter-both h-full min-h-0 min-w-0 overflow-y-auto"
        >
          <div className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-4 p-4">
            <DomainPulsePanel
              environmentId={environmentId}
              threadId={pulse.target!.threadId}
              domainId="infra"
              domainLabel="Infra"
              domainColour="#7e94a8"
              headerMenu={<button type="button">Actions</button>}
              onSendToConversation={async () => {}}
            />
          </div>
        </div>
      </div>
    </div>,
  );
  await screen.getByRole("tab", { name: /^Tickets/ }).click();
  // Expand the ticket with the long unbroken anchor path too.
  await screen.getByText("Inspect ticket").nth(2).click();

  const scrollport = screen.container.querySelector<HTMLElement>(
    '[data-testid="tracker-scrollport"]',
  )!;
  const viewportRect = scrollport.getBoundingClientRect();
  const cards = [...screen.container.querySelectorAll<HTMLElement>("[data-ticket-id]")];
  const titles = [...screen.container.querySelectorAll<HTMLElement>("[data-ticket-id] > p")];
  const tabs = [...screen.container.querySelectorAll<HTMLElement>('[role="tab"]')];
  const diagnostics = {
    scrollWidth: scrollport.scrollWidth,
    clientWidth: scrollport.clientWidth,
    viewportRight: viewportRect.right,
    maxCardRight: Math.max(...cards.map((c) => c.getBoundingClientRect().right)),
    maxTitleRight: Math.max(...titles.map((t) => t.getBoundingClientRect().right)),
    maxTabRight: Math.max(...tabs.map((t) => t.getBoundingClientRect().right)),
  };
  expect(diagnostics.scrollWidth, JSON.stringify(diagnostics)).toBeLessThanOrEqual(
    diagnostics.clientWidth + 1,
  );
  expect(diagnostics.maxCardRight, JSON.stringify(diagnostics)).toBeLessThanOrEqual(
    diagnostics.viewportRight + 1,
  );
  expect(diagnostics.maxTitleRight, JSON.stringify(diagnostics)).toBeLessThanOrEqual(
    diagnostics.viewportRight + 1,
  );
  expect(diagnostics.maxTabRight, JSON.stringify(diagnostics)).toBeLessThanOrEqual(
    diagnostics.viewportRight + 1,
  );
  for (const title of titles) {
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth + 1);
  }
});

const sampleHolds = (): NonNullable<TrackerDomainPulse["holds"]> => ({
  trains: [
    {
      repo: "nixos",
      start: "count",
      threshold: 5,
      maxWaitHours: 8,
      autoStart: true,
      oldestAt: "2026-12-10T11:00:00-07:00",
      waiting: 3,
      inFlight: 1,
      items: [
        {
          state: "in-flight",
          item: "fix-fwupd",
          title: "Fix laptop firmware refresh",
          branch: "fix-infra-275-fwupd-switch-race",
          head: "abcdef1234567890",
          check: "systemctl is-active -q fwupd-refresh.timer",
          hosts: ["hwc-xps"],
          at: "2026-12-10T11:00:00-07:00",
          ageSec: 420,
        },
        {
          state: "waiting",
          item: "soak-work",
          title: "Soak work",
          branch: "soak-work",
          check: "true",
          at: "2026-12-10T11:30:00-07:00",
          ageSec: 7500,
        },
      ],
    },
  ],
  watches: [
    {
      id: "pr-contractorcto-datax-1856-on-prod-served",
      kind: "pr-deployed",
      item: "datax-orchestrator",
      itemTitle: "DataX Orchestrator",
      repo: "ContractorCTO/datax",
      number: 1856,
      branch: "prod",
      served: "datax-web",
      note: "After datax-web reports a build containing the merge on prod, record the build ID from https://datax.to/api/version/with/a/very-long-unbroken-path-segment-that-must-wrap-1234567890.\nThen compare counts. No writes.",
      fromProject: "fix-datax-57-sync-health-count",
      at: "2026-12-10T10:57:18-07:00",
      url: "https://github.com/ContractorCTO/datax/pull/1856",
    },
    {
      id: "pr-contractorcto-dx-mcp-217",
      kind: "pr-merged",
      item: "datax-orchestrator",
      itemTitle: "DataX Orchestrator",
      repo: "ContractorCTO/dx-mcp",
      number: 217,
      at: "2026-12-03T22:34:19-07:00",
      fired: "pending",
      url: "https://github.com/ContractorCTO/dx-mcp/pull/217",
    },
    {
      id: "ticket-infra-7",
      kind: "ticket-resolved",
      item: "infra-orchestrator",
      itemTitle: "Infra Orchestrator",
      ticket: "infra-7",
      note: "Re-run the storage audit once infra-7 is verified.",
      at: "2026-12-09T10:00:00-07:00",
    },
  ],
  soaks: [
    {
      project: "decouple-policy",
      projectTitle: "Decouple mutable policy from the immutable agent isolation boundary",
      link: "t3-thread://v2/env-1/t-decouple",
      on: "external",
      phase: "P6",
      phaseTitle: "Revisit open branches",
      ask: "Revisit after the four open branches land.",
      since: "2026-12-01",
      until: "2026-12-09",
      severity: "red",
      check: "No branch still edits isolation/index.nix.",
      next: [
        { id: "P7", title: "Move runner scripts", status: "next", check: "Runner reads policy" },
        {
          id: "P8",
          title: "Eric signs off",
          status: "waiting",
          on: "eric",
          until: "2026-12-20",
          gate: "eric",
        },
      ],
    },
    {
      project: "dax-provider-migration",
      projectTitle: "Migrate DX2 inference to Dax",
      on: "agent",
      phase: "P1",
      phaseTitle: "Confirm the live Dax contract",
      until: "2026-12-17",
      severity: "amber",
    },
  ],
});

const sampleTimer = {
  id: "task-soak-check",
  title: "Nightly soak check",
  prompt: "Read the journal for restarts since the deploy and report the count.",
  enabled: true,
  schedule: { kind: "interval", everyMinutes: 1440 },
  projectId: "project-1",
  threadId: "t-orch",
  workspaceStrategy: { kind: "project-root" },
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  nextRunAt: "2026-12-11T05:30:00Z",
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

it("classifies trains, PR waits, soaks, timers and dependencies with drill-down follow-ups in the Trains tab", async () => {
  state.pulse = { ...samplePulse(), trainAutoStart: true, holds: sampleHolds() };
  state.scheduledTasks = [sampleTimer, { ...sampleTimer, id: "other", threadId: "t-other" }];
  onTestFinished(() => {
    state.scheduledTasks = [];
  });

  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={async () => {}}
    />,
  );

  // 2 train items + 2 PR waits + 2 soaks + 1 timer (only the domain's threads) + 1 dependency;
  // the overdue soak and the shipping train both show on the tab itself.
  const trainsTab = screen.getByRole("tab", { name: /^Trains/ });
  expect(trainsTab.element().textContent).toBe("Trains81 overdue1 live");
  await trainsTab.click();

  const section = (id: string) =>
    screen.container.querySelector<HTMLElement>(`[data-hold-section="${id}"]`)!;
  expect(section("trains").textContent).toContain("Release Trains2");
  expect(section("pr").textContent).toContain("PR & Deploy Waits2");
  expect(section("soaks").textContent).toContain("Timers & Waits3");
  expect(section("deps").textContent).toContain("Dependency Watches1");

  // Compact CEO-grade Release Trains rows: status badge, title, repo and branch, start time and
  // age; no boilerplate or raw commands until Details opens.
  await expect.element(screen.getByText("Shipping", { exact: true })).toBeVisible();
  expect(section("trains").textContent).toContain("Waiting");
  const trainRow = (id: string) =>
    screen.container.querySelector<HTMLElement>(`[data-hold-train-item="nixos/${id}"]`)!;
  expect(trainRow("fix-fwupd").textContent).toContain("fix-infra-275-fwupd-switch-race");
  expect(trainRow("fix-fwupd").querySelector("[data-hold-train-timing]")!.textContent).toMatch(
    /^started .+ · 7m$/,
  );
  expect(trainRow("soak-work").querySelector("[data-hold-train-timing]")!.textContent).toMatch(
    /^queued .+ · 2h 5m$/,
  );
  await expect.element(screen.getByText("1 shipping · 3 waiting")).toBeVisible();
  expect(section("trains").textContent).not.toContain("Starts by itself");
  expect(section("trains").textContent).not.toContain("When the train lands");
  expect(section("trains").textContent).not.toContain("queued by ");
  const trainDetails = section("trains").querySelectorAll("details");
  expect(trainDetails.length).toBe(2);
  expect(trainDetails[0]!.open).toBe(false);
  // Expanding Details reveals branch/commit/live check on demand.
  trainDetails[0]!.querySelector("summary")!.click();
  await expect.poll(() => trainDetails[0]!.open).toBe(true);
  await expect
    .element(screen.getByText("systemctl is-active -q fwupd-refresh.timer"))
    .toBeVisible();
  await expect
    .element(screen.getByText("datax#1856 to reach prod and be served by datax-web"))
    .toBeVisible();
  await expect
    .element(screen.getByText("handed over by fix-datax-57-sync-health-count"))
    .toBeVisible();
  await expect.element(screen.getByText("dx-mcp#217 to merge or close")).toBeVisible();
  await expect.element(screen.getByText("Fired · waking")).toBeVisible();
  await expect.element(screen.getByText("Due 2026-12-09 · overdue")).toBeVisible();
  await expect.element(screen.getByText("Until 2026-12-17")).toBeVisible();
  await expect.element(screen.getByText("Nightly soak check")).toBeVisible();
  await expect.element(screen.getByText("Ticket infra-7 to be verified or dropped")).toBeVisible();
  // A later step that waits again says on whom, until when, and who gates it.
  const overdueSoak = screen.container.querySelector<HTMLElement>(
    '[data-hold-soak="decouple-policy/P6"]',
  );
  overdueSoak?.querySelector<HTMLElement>("summary")?.click();
  await expect.element(screen.getByText("Then waits on eric until 2026-12-20")).toBeVisible();
  await expect.element(screen.getByText("Gate: eric")).toBeVisible();
  // Train controls stay with the trains.
  await expect.element(screen.getByRole("switch", { name: "Auto-run trains" })).toBeChecked();

  // Drill into the served-build watch: its follow-up note and links.
  const servedRow = screen.container.querySelector<HTMLElement>(
    '[data-hold-watch="pr-contractorcto-datax-1856-on-prod-served"]',
  )!;
  servedRow.querySelector("summary")!.click();
  await expect.element(screen.getByText(/record the build ID from/)).toBeVisible();
  const prLink = [...servedRow.querySelectorAll("a")].find((a) => a.textContent === "Open PR")!;
  expect(prLink.getAttribute("href")).toBe("https://github.com/ContractorCTO/datax/pull/1856");
  // A watch with no recorded follow-up says so rather than looking complete.
  const bare = screen.container.querySelector<HTMLElement>(
    '[data-hold-watch="pr-contractorcto-dx-mcp-217"]',
  )!;
  bare.querySelector("summary")!.click();
  await expect
    .element(screen.getByText("No follow-up recorded. Add a note so this wait is not lost."))
    .toBeVisible();
  // Sibling drill-downs share one group: opening one closes the other.
  expect(servedRow.querySelector("details")!.open).toBe(false);

  // Soak drill-down shows the pass check and the phases after it.
  const soakRow = screen.container.querySelector<HTMLElement>(
    '[data-hold-soak="decouple-policy/P6"]',
  )!;
  soakRow.querySelector("summary")!.click();
  await expect
    .element(screen.getByText("No branch still edits isolation/index.nix."))
    .toBeVisible();
  await expect.element(screen.getByText("Move runner scripts")).toBeVisible();

  // Toggle pills hide/show individual hold classes directly.
  const trainsPill = screen.container.querySelector<HTMLButtonElement>(
    '[data-hold-filter="trains"]',
  )!;
  const soaksPill = screen.container.querySelector<HTMLButtonElement>(
    '[data-hold-filter="soaks"]',
  )!;
  expect(trainsPill.getAttribute("aria-pressed")).toBe("true");
  trainsPill.click();
  await expect.poll(() => trainsPill.getAttribute("aria-pressed")).toBe("false");
  expect(section("trains")).toBeNull();
  expect(section("pr")).not.toBeNull();
  soaksPill.click();
  await expect.poll(() => soaksPill.getAttribute("aria-pressed")).toBe("false");
  expect(section("soaks")).toBeNull();
  trainsPill.click();
  soaksPill.click();
  await expect.poll(() => trainsPill.getAttribute("aria-pressed")).toBe("true");
  expect(section("trains")).not.toBeNull();
  expect(section("soaks")).not.toBeNull();
});

it("says when the hub predates holds and lists the domain's timers from any conversation", async () => {
  state.pulse = samplePulse();
  state.scheduledTasks = [
    sampleTimer,
    { ...sampleTimer, id: "unrelated", title: "Someone else's timer", threadId: "t-other" },
    {
      ...sampleTimer,
      id: "blocked",
      title: "Blocked soak check",
      blockedByPolicy: "Scheduled tasks are off on this host",
    },
  ];
  onTestFinished(() => {
    state.scheduledTasks = [];
  });
  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-somewhere-else"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={undefined}
    />,
  );
  await screen.getByRole("tab", { name: /^Trains/ }).click();
  await expect
    .element(
      screen.getByText(
        "This tracker hub does not report PR waits or timers yet. Update the hub to see them.",
      ),
    )
    .toBeVisible();
  // Viewed from another conversation, the orchestrator's timers still show, and say what they wake.
  await expect.element(screen.getByText("Nightly soak check")).toBeVisible();
  await expect.element(screen.getByText("Someone else's timer")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Blocked by policy")).toBeVisible();
  const blocked = screen.container.querySelector<HTMLElement>('[data-hold-timer="blocked"]')!;
  expect(blocked.textContent).toContain("wakes Infra orchestrator");
  expect(blocked.textContent).toContain("Scheduled tasks are off on this host");
});

it("says the timers could not be read instead of showing none", async () => {
  state.pulse = { ...samplePulse(), holds: { ...sampleHolds(), soaks: [], soaksTruncated: true } };
  state.scheduledTasksError = new Error("scheduler offline");
  onTestFinished(() => {
    state.scheduledTasksError = null;
  });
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
  await screen.getByRole("tab", { name: /^Trains/ }).click();
  await expect
    .element(screen.getByText("Timers could not be read from this T3 server, so none are listed."))
    .toBeVisible();
  await expect
    .element(screen.getByText("No timers or dated waits. Timers could not be read."))
    .toBeVisible();
  await expect
    .element(
      screen.getByText(
        "Only the newest waits are listed here. Open the domain on the tracker hub for the full list.",
      ),
    )
    .toBeVisible();
});

it("keeps the Trains tab and its open drill-downs inside a 378px sidebar without clipping", async () => {
  await page.viewport(1360, 900);
  state.pulse = { ...samplePulse(), holds: sampleHolds() };
  await using screen = await render(
    <div style={{ width: 378, height: 878 }} className="flex min-h-0 flex-col">
      <div
        data-testid="tracker-scrollport"
        className="scrollbar-gutter-both h-full min-h-0 min-w-0 overflow-y-auto"
      >
        <div className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-4 p-4">
          <DomainPulsePanel
            environmentId={environmentId}
            threadId="t-orch"
            domainId="infra"
            domainLabel="Infra"
            domainColour={null}
            onSendToConversation={async () => {}}
          />
        </div>
      </div>
    </div>,
  );
  await screen.getByRole("tab", { name: /^Trains/ }).click();
  screen.container
    .querySelector<HTMLElement>(
      '[data-hold-watch="pr-contractorcto-datax-1856-on-prod-served"] summary',
    )!
    .click();
  await expect.element(screen.getByText(/record the build ID from/)).toBeVisible();

  const scrollport = screen.container.querySelector<HTMLElement>(
    '[data-testid="tracker-scrollport"]',
  )!;
  const right = scrollport.getBoundingClientRect().right;
  const rows = [
    ...screen.container.querySelectorAll<HTMLElement>(
      "[data-hold-watch], [data-hold-soak], [data-hold-train-item], [data-hold-follow-up] p",
    ),
  ];
  const diagnostics = {
    scrollWidth: scrollport.scrollWidth,
    clientWidth: scrollport.clientWidth,
    right,
    maxRowRight: Math.max(...rows.map((row) => row.getBoundingClientRect().right)),
  };
  expect(diagnostics.scrollWidth, JSON.stringify(diagnostics)).toBeLessThanOrEqual(
    diagnostics.clientWidth + 1,
  );
  expect(diagnostics.maxRowRight, JSON.stringify(diagnostics)).toBeLessThanOrEqual(right + 1);
  // Thread-link titles wrap in full rather than ellipsizing at the edge.
  const labels = [
    ...screen.container.querySelectorAll<HTMLElement>(
      "[data-domain-holds] [data-slot=context-chip-label]",
    ),
  ];
  expect(labels.length).toBeGreaterThan(0);
  for (const label of labels) {
    expect(label.scrollWidth, label.textContent ?? "").toBeLessThanOrEqual(label.clientWidth + 1);
  }
});

it("names the running train, each change's branch and start, and recent drops in a 280px sidebar without Details or clipping", async () => {
  await page.viewport(1360, 900);
  // A fixed clock, so the run strip's "2m ago" does not depend on runner load.
  const now = Date.parse("2026-12-14T13:30:00Z");
  vi.setSystemTime(now);
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();
  const runId = "fleet-20261214T131419-603";
  const holds = sampleHolds();
  state.pulse = {
    ...samplePulse(),
    holds: {
      ...holds,
      trainRun: {
        train: "fleet",
        id: runId,
        startedAt: ago(20 * 60),
        stage: "gate4-hwc-work",
        stageAt: ago(120),
      },
      trains: [
        {
          repo: "tracker",
          start: "rides-with",
          waiting: 1,
          inFlight: 1,
          items: [
            {
              state: "in-flight",
              item: "trains-sidebar-visibility",
              title: "Trains sidebar shows run status",
              branch: "trains-sidebar-visibility-with-a-very-long-unbroken-branch-name-1234567890",
              head: "827bff1a2b3c4d5e",
              at: ago(30 * 60),
              since: ago(20 * 60),
              ageSec: 20 * 60,
              runId,
            },
            {
              state: "waiting",
              item: "infra-orchestrator",
              title: "Infra Domain Orchestrator",
              branch: "fix-infra-501-grants-in-pulse",
              at: ago(5 * 60),
              ageSec: 5 * 60,
              retryOf: {
                state: "dropped",
                head: "5265557e1126",
                reason: "tracker 5265557e1126 breaks tracker-rust-contracts (the tracker gate)",
                runId: "fleet-20261214T125017-444",
                at: ago(40 * 60),
              },
            },
          ],
        },
      ],
      trainDrops: [
        {
          state: "dropped",
          item: "grants-in-pulse",
          title: "Grants in Pulse",
          repo: "tracker",
          branch: "fix-infra-501-grants-in-pulse",
          head: "5265557e1126",
          reason:
            "tracker 5265557e1126 breaks tracker-rust-contracts (the tracker gate): hosts_admission::investigate_tickets_endpoint_and_pulse_sweep_active_end_to_end",
          runId,
          at: ago(16 * 60),
          ageSec: 16 * 60,
        },
        {
          state: "live-but-failing",
          item: "domain-workspace-unification",
          title: "Unify domains and workspaces",
          repo: "nixos",
          branch: "main",
          reason: "check failed on hwc-work: exit 4",
          at: ago(15 * 60),
          ageSec: 15 * 60,
        },
      ],
    },
  };
  await using screen = await render(
    <div style={{ width: 280, height: 878 }} className="flex min-h-0 flex-col">
      <div
        data-testid="tracker-scrollport"
        className="scrollbar-gutter-both h-full min-h-0 min-w-0 overflow-y-auto"
      >
        <div className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-4 p-4">
          <DomainPulsePanel
            environmentId={environmentId}
            threadId="t-orch"
            domainId="infra"
            domainLabel="Infra"
            domainColour={null}
            onSendToConversation={async () => {}}
          />
        </div>
      </div>
    </div>,
  );
  await screen.getByRole("tab", { name: /^Trains/ }).click();
  const section = screen.container.querySelector<HTMLElement>('[data-hold-section="trains"]')!;
  // Two queued entries and two drops count on the section.
  expect(section.textContent).toContain("Release Trains4");

  // The run: which train, since when, the gate it is on and its id.
  const run = section.querySelector<HTMLElement>(`[data-train-run="${runId}"]`)!;
  expect(run.textContent).toMatch(/Running/);
  expect(run.textContent).toMatch(/fleet train since \S/);
  expect(run.querySelector("[data-train-run-stage]")!.textContent).toBe(
    "Now at Gate 4 · hwc-work · 2m ago",
  );
  expect(run.textContent).toContain(runId);

  // Every collapsed row names its change and start without opening Details.
  for (const details of section.querySelectorAll("details")) expect(details.open).toBe(false);
  const shipping = section.querySelector<HTMLElement>(
    '[data-hold-train-item="tracker/trains-sidebar-visibility"]',
  )!;
  expect(shipping.querySelector("[data-hold-train-change]")!.textContent).toBe(
    "trackertrains-sidebar-visibility-with-a-very-long-unbroken-branch-name-1234567890",
  );
  expect(shipping.querySelector("[data-hold-train-timing]")!.textContent).toMatch(
    /^started \S.* · 20m$/,
  );
  // A requeued change keeps the drop it retries in view.
  const retry = section.querySelector<HTMLElement>(
    '[data-hold-train-item="tracker/infra-orchestrator"] [data-hold-train-retry]',
  )!;
  expect(retry.textContent).toMatch(
    /^Retry after a drop at \S.*: tracker 5265557e1126 breaks tracker-rust-contracts \(the tracker gate\)$/,
  );

  // Dropped and failing entries are listed with their gate and reason.
  const drops = section.querySelector<HTMLElement>("[data-hold-train-drops]")!;
  expect(drops.textContent).toContain("Dropped in the last day");
  const dropped = drops.querySelector<HTMLElement>(
    '[data-hold-train-drop="tracker/grants-in-pulse"]',
  )!;
  expect(dropped.textContent).toContain("Dropped");
  expect(dropped.textContent).toContain("fix-infra-501-grants-in-pulse");
  expect(dropped.querySelector("[data-hold-train-drop-reason]")!.textContent).toContain(
    "breaks tracker-rust-contracts (the tracker gate)",
  );
  expect(dropped.textContent).toMatch(/16m ago/);
  expect(
    drops.querySelector('[data-hold-train-drop="nixos/domain-workspace-unification"]')!.textContent,
  ).toContain("Live, check failing");
  // The run that dropped it is one tap away.
  dropped.querySelector<HTMLElement>("summary")!.click();
  await expect.poll(() => dropped.querySelector("details")!.open).toBe(true);
  expect(dropped.querySelector("details")!.textContent).toContain(runId);

  // Nothing clips at 280px, collapsed or with every drill-down open.
  const scrollport = screen.container.querySelector<HTMLElement>(
    '[data-testid="tracker-scrollport"]',
  )!;
  for (const open of [false, true]) {
    for (const details of section.querySelectorAll("details")) details.open = open;
    const right = scrollport.getBoundingClientRect().right;
    const worst = [...section.querySelectorAll<HTMLElement>("*")]
      .filter((element) => element.getClientRects().length > 0)
      .reduce(
        (acc, element) => {
          const edge = element.getBoundingClientRect().right;
          return edge > acc.edge ? { edge, text: (element.textContent ?? "").slice(0, 60) } : acc;
        },
        { edge: 0, text: "" },
      );
    const diagnostics = {
      open,
      scrollWidth: scrollport.scrollWidth,
      clientWidth: scrollport.clientWidth,
      right,
      worst,
    };
    expect(diagnostics.scrollWidth, JSON.stringify(diagnostics)).toBeLessThanOrEqual(
      diagnostics.clientWidth + 1,
    );
    expect(worst.edge, JSON.stringify(diagnostics)).toBeLessThanOrEqual(right + 1);
  }
});

it("counts live tickets from the hub's full tally and says when triage is queued", async () => {
  state.pulse = {
    ...samplePulse(),
    sweepActive: true,
    sweepState: "queued",
    tickets: [
      {
        id: "infra-1",
        status: "owned",
        title: "Worked ticket",
        owner: "fix-1",
        activity: "working",
      },
      {
        id: "infra-2",
        status: "owned",
        title: "Assigned ticket with no activity observation",
        owner: "fix-2",
        activity: "unknown",
      },
    ],
    ticketsTruncated: true,
    ticketCounts: {
      open: 60,
      owned: 6,
      claimed: 0,
      total: 66,
      activity: { working: 2, triaging: 60, queued: 1, unknown: 3 },
    },
  };
  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={async () => {}}
    />,
  );
  const ticketsTab = screen.getByRole("tab", { name: /^Tickets/ });
  expect(ticketsTab.element().textContent).toBe("Tickets6662 live");
  await ticketsTab.click();
  const ribbon = screen.container.querySelector<HTMLElement>("[data-ticket-activity-ribbon]")!;
  expect(ribbon.textContent).toContain("Orchestrator triage: queued, starting soon");
  expect(ribbon.querySelector('[data-ticket-activity-count="triaging"]')?.textContent ?? null).toBe(
    "60 Triage running",
  );
  expect(ribbon.querySelector('[data-ticket-activity-count="unknown"]')?.textContent).toBe(
    "3 Assigned · activity unknown",
  );
  expect(
    screen.container.querySelector('[data-ticket-id="infra-2"] [data-ticket-activity="unknown"]')
      ?.textContent,
  ).toBe("Assigned · activity unknown");
});

it.each([false, true])("uses older-hub activity fallback (truncated: %s)", async (truncated) => {
  state.pulse = {
    ...samplePulse(),
    sweepActive: false,
    tickets: [
      {
        id: "infra-1",
        status: "owned",
        title: "Worked ticket",
        owner: "fix-1",
        activity: "working",
        ownerSummary: "Reproducing the race",
      },
      {
        id: "infra-2",
        status: "owned",
        title: "Parked owner",
        owner: "delegate:review",
        activity: "queued",
        ownerSummary: "T3 worker completed. Ticket still assigned.",
      },
      { id: "infra-3", status: "claimed", title: "Cache fix", activity: "verifying" },
      { id: "infra-4", status: "open", title: "Nobody yet", activity: "unassigned" },
      { id: "infra-5", status: "open", title: "Old hub ticket" },
      { id: "infra-6", status: "owned", title: "Old hub assignment", owner: "fix-6" },
    ],
    ticketsTruncated: truncated,
    ticketCounts: truncated
      ? { open: 12, owned: 3, claimed: 1, total: 16 }
      : { open: 2, owned: 3, claimed: 1, total: 6 },
  };
  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={async () => {}}
    />,
  );
  const ticketsTab = screen.getByRole("tab", { name: /^Tickets/ });
  expect(ticketsTab.element().textContent).toBe(
    truncated ? "Tickets16" : "Tickets61 live2 need owner",
  );
  await ticketsTab.click();

  const ribbon = screen.container.querySelector<HTMLElement>("[data-ticket-activity-ribbon]")!;
  expect(ribbon.textContent).toContain("Orchestrator triage: not running");
  const tally = (id: string) =>
    ribbon.querySelector(`[data-ticket-activity-count="${id}"]`)?.textContent ?? null;
  if (truncated) {
    expect(ribbon.querySelector("[data-ticket-activity-count]")).toBeNull();
  } else {
    expect(tally("working")).toBe("1 Being worked now");
    expect(tally("queued")).toBe("1 Assigned · not running now");
    expect(tally("verifying")).toBe("1 Fix ready · verifying");
    expect(tally("unassigned")).toBe("2 Unassigned · nobody on it");
    expect(tally("unknown")).toBe("1 Assigned · activity unknown");
  }
  await expect.element(screen.getByText("Owner says: Reproducing the race")).toBeVisible();
  await expect
    .element(screen.getByText("T3 worker completed. Ticket still assigned.", { exact: true }))
    .toBeVisible();
  const badge = (id: string) =>
    screen.container.querySelector(`[data-ticket-id="${id}"] [data-ticket-activity]`);
  expect(badge("infra-1")?.getAttribute("data-ticket-activity")).toBe("working");
  expect(badge("infra-2")?.textContent).toBe("Assigned · not running now");
  expect(badge("infra-5")?.getAttribute("data-ticket-activity")).toBe("unassigned");
  expect(badge("infra-6")?.getAttribute("data-ticket-activity")).toBe("unknown");
  expect(badge("infra-6")?.textContent).toBe("Assigned · activity unknown");

  // Status words are plain English with a tooltip; no raw Tracker status reaches the screen.
  const status = (id: string) =>
    screen.container.querySelector<HTMLElement>(`[data-ticket-id="${id}"] [data-ticket-status]`);
  expect(status("infra-3")?.textContent).toBe("Fix ready · verifying");
  expect(status("infra-3")?.title).toMatch(/independent check/);
  expect(status("infra-2")?.textContent).toBe("In progress");
  expect(status("infra-6")?.title).toBe("A project is assigned to this ticket.");
  expect(status("infra-4")?.textContent).toBe("Needs triage");
  const list = screen.container.querySelector<HTMLElement>("[data-domain-tickets]")!;
  expect(list.innerText).not.toMatch(/\b(claimed|owned|Claimed|Owned)\b/);
});

it("keeps Pulse cards short: ID badge, plain one-line headline, the command once, details folded", async () => {
  const command =
    "d=$(mktemp -d) && hwc-tracker file fetch apple-closing --out $d && open $d/eric-checklist.md";
  state.threadShells = [
    {
      id: "t-alpha",
      hasPendingApprovals: true,
      hasPendingUserInput: false,
      pendingSubagentRequest: null,
    },
    { id: "t-elsewhere", hasPendingApprovals: true, hasPendingUserInput: false },
  ];
  onTestFinished(() => {
    state.threadShells = [];
  });
  const base = samplePulse();
  state.pulse = {
    ...base,
    digest: {
      ...base.digest,
      activeProjects: base.digest.activeProjects.map((project) => ({
        ...project,
        link: "t3-thread://v2/env-1/t-alpha",
      })),
      decisions: [
        {
          ...base.digest.decisions[0]!,
          cardId: "C1",
          title:
            "Ship the Apple closing emails now. Run d=$(mktemp -d) && hwc-tracker file fetch apple-closing first, then review both drafts against the checklist before sending anything",
          question:
            "Both drafts are ready. Sending closes enrollment this week. The checklist has six sections covering signing, team ID, bundle IDs, the review notes and the reply-to address; read each one before you choose.",
          context: "Drafted from the Apple thread on 2026-12-09.",
        },
      ],
      waits: [
        {
          key: "wait:apple/P5",
          project: "alpha",
          projectTitle: "Alpha",
          phase: "P5",
          on: "eric",
          text: `Send the two Apple closing emails. Fetch them with ${command} and paste each into Mail.`,
          action: {
            kind: "terminal",
            command,
            why: "Apple closes the enrollment once both emails arrive.",
            steps: [
              `Run ${command}`,
              "hwc-tracker file fetch apple-closing --out $d",
              "Open eric-checklist.md",
              "Paste each draft into Mail and send",
            ],
          },
        },
      ],
    },
  };
  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={async () => {}}
    />,
  );

  // A conversation stopped on an approval is called out first, and on its project.
  const frozen = screen.container.querySelector<HTMLElement>("[data-pulse-frozen]")!;
  expect(frozen.textContent).toContain("1 conversation is stopped until you answer it");
  expect(frozen.textContent).toContain("Needs approval");
  expect(frozen.querySelectorAll("[data-frozen-thread]")).toHaveLength(1);

  // The card names the ID Eric is told to answer, and the decision sits above the manual wait.
  const card = screen.container.querySelector<HTMLElement>('[data-tracker-card="alpha/pick"]')!;
  expect(card.querySelector("[data-card-id-badge]")?.textContent).toBe("C1 · Decision");
  const headline = card.querySelector<HTMLElement>("[data-card-headline]")!.textContent ?? "";
  expect(headline).toBe("Ship the Apple closing emails now");
  const sections = [...screen.container.querySelectorAll("[data-pulse-section]")].map((el) =>
    el.getAttribute("data-pulse-section"),
  );
  expect(sections).toEqual(["decide", "by-hand"]);
  // One or two sentences on the face; the rest and the full title are under Details.
  expect(card.innerText).toContain("Both drafts are ready. Sending closes enrollment this week.");
  expect(card.innerText).not.toContain("six sections");
  expect(card.innerText).not.toContain("mktemp");
  card.querySelector<HTMLElement>("[data-card-details] summary")!.click();
  await expect.element(screen.getByText(/six sections covering signing/)).toBeVisible();

  // The manual wait: plain headline, its phase badge, and the command shown exactly once.
  const wait = screen.container.querySelector<HTMLElement>(
    '[data-pulse-wait-key="wait:apple/P5"]',
  )!;
  expect(wait.querySelector("[data-card-id-badge]")?.textContent).toBe("P5 · Action");
  const waitHeadline = wait.querySelector<HTMLElement>("[data-card-headline]")!.textContent ?? "";
  expect(waitHeadline).toBe("Send the two Apple closing emails");
  expect(waitHeadline).not.toMatch(/mktemp|\$\(|&&/);
  const visibleCommandCount = () =>
    [...wait.querySelectorAll<HTMLElement>("code, li, p, span")]
      .filter((el) => el.children.length === 0 && el.checkVisibility())
      .filter((el) => el.textContent?.includes("mktemp")).length;
  expect(visibleCommandCount()).toBe(1);
  expect(wait.querySelector("[data-wait-ui-steps]")).toBeNull();
  wait.querySelector<HTMLElement>("[data-wait-drilldown] summary")!.click();
  await expect.element(screen.getByText("Paste each draft into Mail and send")).toBeVisible();
  // Steps that only restate the command are dropped, so opening Details adds no copy of it
  // beyond the wait's own full wording.
  const steps = [...wait.querySelectorAll("[data-wait-detail-steps] li")].map(
    (li) => li.textContent,
  );
  expect(steps).toEqual(["Open eric-checklist.md", "Paste each draft into Mail and send"]);

  // The Projects tab flags the stopped conversation on its project row.
  await screen.getByRole("tab", { name: /^Projects/ }).click();
  expect(
    screen.container.querySelector('[data-pulse-project="alpha"] [data-project-frozen]')
      ?.textContent,
  ).toBe("Stopped · needs approval");
});

it("opens a T3 thread link from Pulse inside the app instead of a browser tab", async () => {
  await page.viewport(1360, 900);
  state.navigate.mockClear();
  const pulse = samplePulse();
  state.pulse = {
    ...pulse,
    digest: {
      ...pulse.digest,
      decisions: [],
      waits: [
        {
          key: "wait:alpha/P3",
          project: "alpha",
          projectTitle: "Alpha",
          phase: "P3",
          on: "eric",
          text: "Read the release thread and approve the rollout.",
          action: {
            kind: "browser",
            why: "The rollout waits on your approval.",
            url: "https://t3.hwc.iheartwoodcraft.com/env-work/thread-release",
            steps: ["Read the summary", "Approve"],
          },
        },
        {
          key: "wait:beta/P1",
          project: "beta",
          projectTitle: "Beta",
          phase: "P1",
          on: "eric",
          text: "Check the vendor dashboard.",
          action: {
            kind: "browser",
            why: "The vendor owns the fix.",
            url: "https://vendor.example.com/status",
            steps: ["Look"],
          },
        },
      ],
    },
  };
  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={async () => {}}
    />,
  );
  for (const details of screen.container.querySelectorAll("details")) details.open = true;
  await expect
    .poll(() => screen.container.querySelector("[data-tracker-thread-link]"))
    .not.toBeNull();
  const link = screen.container.querySelector<HTMLAnchorElement>("[data-tracker-thread-link]")!;
  expect(link.getAttribute("target")).toBeNull();
  expect(link.getAttribute("href")).toBe("/env-work/thread-release");
  link.click();
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "env-work", threadId: "thread-release" },
  });
  const vendor = [...screen.container.querySelectorAll<HTMLAnchorElement>("a")].find(
    (anchor) => anchor.href === "https://vendor.example.com/status",
  )!;
  expect(vendor.getAttribute("target")).toBe("_blank");
});

it("keeps all four tabs and every open Pulse card inside a 280px sidebar with no clipping", async () => {
  await page.viewport(1360, 900);
  const sha = "cff8ad3f2d2ae87cf7690fd570c3c9c1ba4a59d5";
  const pulse = samplePulse();
  state.pulse = {
    ...pulse,
    holds: sampleHolds(),
    digest: {
      ...pulse.digest,
      activeProjects: [
        {
          project: "mail-commitments",
          title: "Mail commitments second-review-confirmation-pipeline-for-every-domain",
          state: "running",
          summary: `Waiting for the second review and confirmation of ${sha} before the rollout continues on hwc-work.`,
          watches: 2,
        },
      ],
      decisions: [
        {
          ...pulse.digest.decisions[0]!,
          title: `Ship the T3 build on ${sha} once the pending Firestore index build on hwc-work finishes`,
          question: `Approve ${sha}? The pending Firestore index (projects/datax-prod/databases/default/collectionGroups/managedAccounts) must be ready first.`,
        },
      ],
      waits: [
        {
          key: "wait:alpha/P9",
          project: "alpha",
          projectTitle: "Alpha-with-a-very-long-unbroken-project-title-for-wrapping",
          phase: "P9",
          on: "eric",
          text: `Approve the rollout on ${sha}: pending Firestore index projects/datax-prod/databases/default/collectionGroups/managedAccounts/indexes/CICAgOjXh4EK.`,
          action: {
            kind: "browser",
            why: "The build waits on the index.",
            url: `https://console.firebase.google.com/project/datax-prod/firestore/databases/-default-/indexes/${sha}`,
            steps: [`Open the index ${sha}`, "Wait for Ready"],
          },
        },
      ],
    },
  };
  await using screen = await render(
    <div style={{ width: 280, height: 878 }} className="flex min-h-0 flex-col">
      <div
        data-testid="tracker-scrollport"
        className="scrollbar-gutter-both h-full min-h-0 min-w-0 overflow-y-auto"
      >
        <div className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-4 p-4">
          <DomainPulsePanel
            environmentId={environmentId}
            threadId="t-orch"
            domainId="infra"
            domainLabel="Infra"
            domainColour={null}
            onSendToConversation={async () => {}}
          />
        </div>
      </div>
    </div>,
  );
  const scrollport = screen.container.querySelector<HTMLElement>(
    '[data-testid="tracker-scrollport"]',
  )!;
  // Each tab name stays whole: "Project" over "s" reads as two words.
  const tabs = [...screen.container.querySelectorAll<HTMLElement>('[role="tab"]')];
  expect(tabs).toHaveLength(4);
  for (const tab of tabs) {
    const label = [...tab.childNodes].find((node) => node.nodeType === Node.TEXT_NODE);
    expect(label?.textContent, tab.textContent ?? "").toMatch(/^(Pulse|Tickets|Projects|Trains)$/);
    const range = document.createRange();
    range.selectNodeContents(label!);
    const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
    expect(lines.size, `${label!.textContent} wraps onto ${lines.size} lines`).toBe(1);
  }
  for (const tab of ["Pulse", "Tickets", "Projects", "Trains"]) {
    const tabButton = screen.getByRole("tab", { name: new RegExp(`^${tab}`) });
    await tabButton.click();
    await expect.element(tabButton).toHaveAttribute("aria-selected", "true");
    // Reading layout below forces it, so opening every drill-down needs no frame wait.
    for (const details of screen.container.querySelectorAll("details")) details.open = true;
    const right = scrollport.getBoundingClientRect().right;
    const visible = [...scrollport.querySelectorAll<HTMLElement>("*")].filter(
      (element) => element.getClientRects().length > 0,
    );
    const worst = visible.reduce(
      (acc, element) => {
        const edge = element.getBoundingClientRect().right;
        return edge > acc.edge ? { edge, text: (element.textContent ?? "").slice(0, 60) } : acc;
      },
      { edge: 0, text: "" },
    );
    const diagnostics = {
      tab,
      scrollWidth: scrollport.scrollWidth,
      clientWidth: scrollport.clientWidth,
      right,
      worst,
    };
    expect(diagnostics.scrollWidth, JSON.stringify(diagnostics)).toBeLessThanOrEqual(
      diagnostics.clientWidth + 1,
    );
    expect(worst.edge, JSON.stringify(diagnostics)).toBeLessThanOrEqual(right + 1);
  }
});

it("collapses every Pulse section and groups Projects by status", async () => {
  await page.viewport(1360, 900);
  const pulse = samplePulse();
  state.pulse = {
    ...pulse,
    digest: {
      ...pulse.digest,
      activeProjects: [
        {
          project: "alpha",
          title: "Alpha",
          state: "waiting-on-eric",
          summary: "Host choice",
          watches: 0,
        },
        { project: "beta", title: "Beta", state: "running", summary: "Building", watches: 0 },
        { project: "gamma", title: "Gamma", state: "running", summary: "Testing", watches: 0 },
        { project: "delta", title: "Delta", state: "pr-watch", summary: "PR open", watches: 1 },
        { project: "omega", title: "Omega", state: "idle", summary: "Parked", watches: 0 },
      ],
    },
  };
  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={async () => {}}
    />,
  );
  const decidePill = screen.container.querySelector<HTMLButtonElement>(
    '[data-pulse-pill="decide"]',
  )!;
  expect(decidePill.getAttribute("aria-pressed")).toBe("true");
  expect(
    screen.container.querySelectorAll('[data-pulse-section="decide"] [data-card-headline]').length,
  ).toBeGreaterThan(0);
  decidePill.click();
  await expect.poll(() => decidePill.getAttribute("aria-pressed")).toBe("false");
  expect(screen.container.querySelector('[data-pulse-section="decide"]')).toBeNull();
  expect(decidePill.textContent).toContain("1");
  expect(screen.container.querySelector('[data-pulse-pill="by-hand"]')).not.toBeNull();

  await screen.getByRole("tab", { name: /^Projects/ }).click();
  const projectPills = [
    ...screen.container.querySelectorAll<HTMLButtonElement>("[data-project-pill]"),
  ];
  expect(projectPills.map((pill) => pill.dataset.projectPill)).toEqual([
    "waiting-on-eric",
    "running",
    "pr-watch",
    "idle",
    "waiting-watching-held",
    "recent-acknowledged",
  ]);
  // Live groups start active; Idle starts toggled off.
  expect(
    [...screen.container.querySelectorAll<HTMLElement>("[data-project-group]")].map(
      (group) => group.dataset.projectGroup,
    ),
  ).toEqual(["waiting-on-eric", "running", "pr-watch"]);
  const idlePill = screen.container.querySelector<HTMLButtonElement>('[data-project-pill="idle"]')!;
  expect(idlePill.getAttribute("aria-pressed")).toBe("false");
  idlePill.click();
  await expect.poll(() => idlePill.getAttribute("aria-pressed")).toBe("true");
  expect(
    screen.container.querySelectorAll('[data-project-group="idle"] [data-pulse-project]'),
  ).toHaveLength(1);
});

it("opens both outgoing replies from one digest action and saves the exact edited text to Tracker", async () => {
  const pulse = samplePulse();
  state.pulse = {
    ...pulse,
    digest: {
      ...pulse.digest,
      decisions: [
        {
          ...pulse.digest.decisions[0]!,
          kind: "hub",
          options: [],
          cardId: "OUT1",
          title: "Two replies to review",
          replyReview: 3,
        },
      ],
    },
  };
  state.protocol = "https:";
  const requests: Array<{ path: string; body: unknown }> = [];
  const originalFetch = globalThis.fetch;
  let revision = "fixture-revision";
  const saved: unknown[] = [];
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  vi.stubGlobal("fetch", async (input: string | Request | URL, init?: RequestInit) => {
    if (typeof input !== "string" || !input.startsWith("/api/tracker-eric/")) {
      return originalFetch(input, init);
    }
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({ path: input, body });
    if (input.endsWith("/answer")) {
      if (revision === "fixture-revision") {
        revision = "refreshed-revision";
        return Response.json({ error: { code: "stale-revision" } }, { status: 409 });
      }
      saved.push(...body.replyDecisions);
      return Response.json({ card: { ok: true } });
    }
    return Response.json({
      revision,
      cards: [{ id: "OUT1", status: "open" }],
      decisions: { cards: { OUT1: { replyDecisions: saved } } },
      record: {
        cards: [
          {
            id: "OUT1",
            replyReview: {
              source: "Scout · JobTread Pros",
              rows: [
                {
                  id: "a",
                  recipient: "First person",
                  excerpt: "First original question",
                  draft: "First draft",
                  sourceUrl: "https://example.test/a",
                },
                {
                  id: "b",
                  recipient: "Second person",
                  excerpt: "Second original question",
                  draft: "Second draft",
                  sourceUrl: "https://example.test/b",
                },
                {
                  id: "c",
                  recipient: "CRM contact",
                  excerpt: "Messenger question",
                  draft: "CRM draft",
                  sourceUrl: "https://example.test/c",
                  crmMessengerLeadId: "12345678-1234-1234-1234-123456789012",
                },
              ],
            },
          },
        ],
      },
    });
  });
  onTestFinished(() => {
    state.protocol = "http:";
    vi.unstubAllGlobals();
    copied.mockRestore();
    opened.mockRestore();
  });
  const panel = (
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={undefined}
    />
  );
  await using screen = await render(panel);
  expect(requests).toHaveLength(0);
  await screen.getByRole("button", { name: "Review (3)" }).click();
  const dialog = page.getByRole("dialog", { name: "Scout · JobTread Pros" });
  await expect.element(dialog.getByText("First original question")).toBeVisible();
  await expect.element(dialog.getByText("Second original question")).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("link")).toHaveAttribute("href", "https://example.test/a");
  const edited = "  Edited reply.\nSecond line.\n";
  await dialog.getByRole("textbox").fill(edited);
  await expect.element(dialog.getByText("Edited")).toBeVisible();
  await dialog.getByRole("button", { name: "Copy Edited Reply & Open Post" }).click();
  expect(copied).toHaveBeenCalledExactlyOnceWith(edited);
  expect(opened).toHaveBeenCalledExactlyOnceWith(
    "https://example.test/a",
    "_blank",
    "noopener,noreferrer",
  );
  await expect.element(dialog.getByText("Second original question")).toBeVisible();
  await expect.element(dialog.getByRole("textbox")).toHaveValue("Second draft");
  await dialog.getByRole("button", { name: "Rework…" }).click();
  await dialog.getByRole("textbox", { name: "Rework note" }).fill("Add a concrete example.");
  await dialog.getByRole("button", { name: "Request rework" }).click();
  await expect.element(dialog.getByText("Messenger question")).toBeVisible();
  await dialog.getByRole("textbox").fill("  Edited CRM reply.  ");
  await dialog.getByRole("button", { name: "Approve Edited Reply for CRM" }).click();
  await expect.element(dialog.getByText("Approved to finish in CRM")).toBeVisible();
  expect(copied).toHaveBeenCalledTimes(1);
  await dialog.getByRole("button", { name: "Copy & Open CRM" }).click();
  expect(copied).toHaveBeenLastCalledWith("  Edited CRM reply.  ");
  const crmUrl =
    "https://crm.hwc.iheartwoodcraft.com/pipeline?lead=12345678-1234-1234-1234-123456789012&tab=emails";
  expect(opened).toHaveBeenLastCalledWith(crmUrl, "_blank", "noopener,noreferrer");
  await expect.element(dialog.getByRole("link", { name: "Open saved review" })).toBeVisible();
  state.pulse = { ...pulse, digest: { ...pulse.digest, decisions: [] } };
  await screen.rerender(panel);
  await expect.element(dialog.getByText("Messenger question")).toBeVisible();
  await dialog.getByRole("tab", { name: "First person · Approved for manual posting" }).click();
  await expect.element(dialog.getByRole("textbox")).toHaveValue(edited);
  expect(
    requests.filter((request) => request.path.endsWith("/answer")).map((request) => request.body),
  ).toEqual([
    {
      schemaVersion: 1,
      expectedRevision: "fixture-revision",
      replyDecisions: [{ id: "a", disposition: "approved_for_manual_posting", text: edited }],
    },
    {
      schemaVersion: 1,
      expectedRevision: "refreshed-revision",
      replyDecisions: [{ id: "a", disposition: "approved_for_manual_posting", text: edited }],
    },
    {
      schemaVersion: 1,
      expectedRevision: "refreshed-revision",
      replyDecisions: [
        { id: "b", disposition: "rework", text: "Second draft", note: "Add a concrete example." },
      ],
    },
    {
      schemaVersion: 1,
      expectedRevision: "refreshed-revision",
      replyDecisions: [
        { id: "c", disposition: "approved_for_crm_handoff", text: "  Edited CRM reply.  " },
      ],
    },
  ]);
});

it("renders permission grants in Pulse with Approve/Revoke, opens thread links in-app, and never clips at 280px", async () => {
  const originalFetch = window.fetch;
  const fetchCalls: Array<{
    readonly url: string;
    readonly method: string;
    readonly body: unknown;
  }> = [];
  window.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("/api/tracker-eric/v1/grants/")) {
      return originalFetch(input, init);
    }
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    fetchCalls.push({ url, method: init?.method ?? "GET", body });
    const isApprove = url.endsWith("/approve");
    return new Response(
      JSON.stringify({
        grantId: isApprove ? "pg_pending_1" : "pg_active_2",
        enforcer: "firestore-broker",
        action: "write",
        resource:
          "projects/jt-supercharged-db/databases/(default)/documents/in_chat_permission_smoke/test_doc",
        scopeHash: "scope-pending-1",
        ttlSeconds: isApprove ? 900 : 300,
        maxUses: 1,
        uses: 0,
        reason: "Approve from Pulse",
        status: isApprove ? "approved" : "revoked",
        createdAt: 1796850000,
        approvedAt: isApprove ? 1796850120 : 1796850060,
        expiresAt: isApprove ? 1796851020 : 1796850360,
        deniedAt: null,
        revokedAt: isApprove ? null : 1796850180,
        decidedBy: "eric",
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "X-Hwc-Tracker-Proxy": "1",
        },
      },
    );
  }) as typeof window.fetch;
  onTestFinished(() => {
    window.fetch = originalFetch;
  });

  state.refresh.mockClear();
  state.navigate.mockClear();
  state.pulse = {
    ...samplePulse(),
    permissionGrants: [
      {
        id: "pg_pending_1",
        enforcer: "firestore-broker",
        action: "write",
        resource:
          "projects/jt-supercharged-db/databases/(default)/documents/in_chat_permission_smoke/very_long_document_name_for_wrapping_check",
        scopeHash: "scope-pending-1",
        ttlSeconds: 300,
        maxUses: 1,
        uses: 0,
        reason: "Need one write to verify permission flow.",
        status: "pending",
        threadId: "thread-child-99",
        host: "hwc-work",
        domain: "infra",
        project: "in-chat-agent-permissions",
        projectTitle: "Approve blocked agent actions in T3 chat",
        threadLink: "t3-thread://v2/env-1/thread-child-99",
        createdAt: "2026-12-10T20:00:00.000Z",
        expiresAt: null,
        decidedBy: null,
        decidedAt: null,
        revokedAt: null,
      },
      {
        id: "pg_active_2",
        enforcer: "hwc-mcp-gateway",
        action: "send",
        resource: "hwc_mail/send",
        scopeHash: "scope-active-2",
        ttlSeconds: 300,
        maxUses: 1,
        uses: 0,
        reason: "Already approved earlier.",
        status: "approved",
        threadId: "thread-child-99",
        host: "hwc-work",
        domain: "infra",
        project: "in-chat-agent-permissions",
        projectTitle: "Approve blocked agent actions in T3 chat",
        createdAt: "2026-12-10T19:55:00.000Z",
        expiresAt: "2026-12-10T20:05:00.000Z",
        decidedBy: "eric",
        decidedAt: "2026-12-10T19:56:00.000Z",
        revokedAt: null,
      },
    ],
  };

  await page.viewport(280, 900);
  await using screen = await render(
    <div style={{ width: "280px" }}>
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

  // Only the pending grant (not already-approved grant) increments the Pulse badge count (1 grant + 1 decision + 1 wait = 3).
  expect(screen.getByRole("tab", { name: /^Pulse/ }).element().textContent).toBe("Pulse3");

  // 280px layout must not clip horizontally.
  const scrollport = screen.container.querySelector<HTMLElement>("[data-domain-pulse]")!;
  expect(scrollport.scrollWidth).toBeLessThanOrEqual(scrollport.clientWidth + 1);
  const cards = [...screen.container.querySelectorAll<HTMLElement>("[data-grant-id]")];
  expect(cards).toHaveLength(2);
  for (const card of cards) {
    expect(card.getBoundingClientRect().right).toBeLessThanOrEqual(
      scrollport.getBoundingClientRect().right + 1,
    );
  }

  // Opening threadLink navigates in the app rather than launching a browser tab.
  await screen.getByRole("link", { name: "Open thread" }).first().click();
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "env-1", threadId: "thread-child-99" },
  });

  // Approve pending grant and Revoke active grant directly in Pulse.
  await screen.getByRole("button", { name: "Approve" }).first().click();
  await expect.poll(() => fetchCalls.length).toBe(1);
  expect(fetchCalls[0]).toEqual({
    url: "/api/tracker-eric/v1/grants/pg_pending_1/approve",
    method: "POST",
    body: { expectedScopeHash: "scope-pending-1", ttlSeconds: 300 },
  });
  expect(state.refresh).toHaveBeenCalledTimes(1);

  await screen.getByRole("button", { name: "Revoke" }).last().click();
  await expect.poll(() => fetchCalls.length).toBe(2);
  expect(fetchCalls[1]).toEqual({
    url: "/api/tracker-eric/v1/grants/pg_active_2/revoke",
    method: "POST",
    body: {},
  });
  expect(state.refresh).toHaveBeenCalledTimes(2);
});

it("keeps sweep completion status, time, and reason across refresh when tickets remain open (infra-309)", async () => {
  await page.viewport(1360, 900);
  const openTicket = {
    id: "workbench-16",
    title: "Silent sweep leaves ticket open",
    status: "open",
    kind: "bug",
    urgent: false,
    activity: "unassigned" as const,
  };
  const basePulse = samplePulse();
  state.pulse = {
    ...basePulse,
    fetchedAt: "2026-12-10T13:57:20-07:00",
    tickets: [openTicket],
    ticketCounts: { total: 1, open: 1, owned: 0, claimed: 0, urgent: 0 },
    sweepOutcome: {
      status: "completed",
      at: "2026-12-10T13:57:15-07:00",
      reason: "Left workbench-16 open pending repro",
    },
  };
  await using screen = await render(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="workbench"
      domainLabel="Workbench"
      domainColour={null}
      onSendToConversation={undefined}
    />,
  );
  await screen.getByRole("tab", { name: /^Tickets/ }).click();
  const completed = screen.container.querySelector('[data-tickets-sweep-status="completed"]');
  expect(completed?.textContent).toContain("Last sweep completed");
  expect(completed?.textContent).toContain("Left workbench-16 open pending repro");

  // Re-poll with the exact same open ticket: completed status & reason survive refresh.
  state.pulse = {
    ...state.pulse,
    fetchedAt: "2026-12-10T13:57:25-07:00",
  };
  await screen.rerender(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="workbench"
      domainLabel="Workbench"
      domainColour={null}
      onSendToConversation={undefined}
    />,
  );
  expect(
    screen.container.querySelector('[data-tickets-sweep-status="completed"]')?.textContent,
  ).toContain("Left workbench-16 open pending repro");

  // A merely delivered wake never displays as completed.
  state.pulse = {
    ...state.pulse,
    fetchedAt: "2026-12-10T13:58:00-07:00",
    sweepOutcome: {
      status: "delivered",
      at: "2026-12-10T13:57:55-07:00",
    },
  };
  await screen.rerender(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="workbench"
      domainLabel="Workbench"
      domainColour={null}
      onSendToConversation={undefined}
    />,
  );
  const delivered = screen.container.querySelector('[data-tickets-sweep-status="delivered"]');
  expect(delivered?.textContent).toContain("waiting for completion");
  expect(delivered?.textContent).not.toContain("completed");

  // A failed wake displays failed + reason, never completed.
  state.pulse = {
    ...state.pulse,
    fetchedAt: "2026-12-10T13:58:10-07:00",
    sweepOutcome: {
      status: "failed",
      at: "2026-12-10T13:58:05-07:00",
      reason: "t3 unreachable",
    },
  };
  await screen.rerender(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="workbench"
      domainLabel="Workbench"
      domainColour={null}
      onSendToConversation={undefined}
    />,
  );
  const failed = screen.container.querySelector('[data-tickets-sweep-status="failed"]');
  expect(failed?.textContent).toContain("Last sweep failed");
  expect(failed?.textContent).toContain("t3 unreachable");
});

it("shows a finished sweep's tally and hold reason instead of going blank (infra-371)", async () => {
  await page.viewport(1360, 900);
  const held = (n: number) => ({
    id: `infra-${n}`,
    title: `Held ticket ${n}`,
    status: "open",
    kind: "bug",
    urgent: false,
    activity: "unassigned" as const,
  });
  const basePulse = samplePulse();
  state.pulse = {
    ...basePulse,
    fetchedAt: "2026-12-11T09:05:00-07:00",
    tickets: [held(1), held(2)],
    ticketCounts: { total: 33, open: 30, owned: 3, claimed: 0, urgent: 0 },
    sweepOutcome: {
      status: "completed",
      at: "2026-12-11T08:54:31-07:00",
      startedAt: "2026-12-11T08:54:31-07:00",
      assigned: 3,
      open: 30,
      reason: "Held 30: Codex at weekly quota until Dec 16",
    },
  };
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
  await screen.getByRole("tab", { name: /^Tickets/ }).click();
  const completed = screen.container.querySelector('[data-tickets-sweep-status="completed"]');
  expect(completed?.textContent).toContain("Last sweep completed");
  expect(completed?.textContent).toContain("3 assigned");
  expect(completed?.textContent).toContain("30 still open");
  expect(completed?.textContent).toContain("Held 30: Codex at weekly quota until Dec 16");

  // Without a hold reason, the tally alone still says what the sweep left.
  state.pulse = {
    ...state.pulse,
    fetchedAt: "2026-12-11T09:06:00-07:00",
    sweepOutcome: {
      status: "completed",
      at: "2026-12-11T08:54:31-07:00",
      startedAt: "2026-12-11T08:54:31-07:00",
      assigned: 3,
      open: 30,
    },
  };
  await screen.rerender(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={undefined}
    />,
  );
  const tallyOnly = screen.container.querySelector('[data-tickets-sweep-status="completed"]');
  expect(tallyOnly?.textContent).toContain("3 assigned");
  expect(tallyOnly?.textContent).toContain("30 still open");
});

it("counts pending permissionGrants in the Pulse waiting badge even when waitingOnEric is 0 (infra-313)", async () => {
  const base = samplePulse();
  state.pulse = {
    ...base,
    counts: { active: 1, running: 1, waitingOnEric: 0, blocked: 0, prWatch: 0, hold: 0, idle: 0 },
    digest: {
      ...base.digest,
      decisions: [],
      waits: [],
    },
    permissionGrants: [
      {
        id: "pg_infra313",
        enforcer: "sudo",
        action: "run",
        resource: "du -sh /var/lib",
        scopeHash: "scope-infra-313",
        ttlSeconds: 300,
        maxUses: 1,
        uses: 0,
        reason: "Inspect disk usage on hwc-work",
        status: "pending",
        threadId: "thread-storage-audit",
        host: "hwc-work",
        domain: "infra",
        project: "hwc-work-storage-audit",
        projectTitle: "hwc-work storage audit",
        threadLink: "t3-thread://v2/env-1/thread-storage-audit",
        createdAt: "2026-12-10T16:40:00Z",
        expiresAt: null,
        decidedBy: null,
        decidedAt: null,
        revokedAt: null,
      },
    ],
  };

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

  const waitingBadge = screen.container.querySelector('[data-pulse-waiting-count="true"]');
  expect(waitingBadge?.textContent).toBe("1 waiting");
  const pulseTab = screen.getByRole("tab", { name: /^Pulse/ });
  expect(pulseTab.element().textContent).toBe("Pulse1");
  expect(screen.container.querySelector('[data-pulse-pill="permissions"]')?.textContent).toContain(
    "Permissions1",
  );
  expect(screen.container.querySelector('[data-grant-id="pg_infra313"]')).not.toBeNull();
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeVisible();

  // When Tracker already includes the pending grant in counts.waitingOnEric, do not double-count.
  state.pulse = {
    ...state.pulse,
    fetchedAt: "2026-12-10T16:41:00Z",
    counts: { active: 1, running: 1, waitingOnEric: 1, blocked: 0, prWatch: 0, hold: 0, idle: 0 },
  };
  await screen.rerender(
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={undefined}
    />,
  );
  expect(screen.container.querySelector('[data-pulse-waiting-count="true"]')?.textContent).toBe(
    "1 waiting",
  );
});

it("sends the exact edited Messenger reply with the reviewed conversation and a saved receipt", async () => {
  const pulse = samplePulse();
  state.pulse = {
    ...pulse,
    digest: {
      ...pulse.digest,
      decisions: [
        {
          ...pulse.digest.decisions[0]!,
          kind: "hub",
          options: [],
          cardId: "M1",
          title: "Review Messenger reply",
          replyReview: 1,
        },
      ],
    },
  };
  state.protocol = "https:";
  const originalFetch = globalThis.fetch;
  const target = {
    pageId: "900000000000001",
    psid: "900000000001001",
    sourceVersion: "mv1:fixture",
  };
  const edited = "  Edited reply exactly.\nResponding to the question.  ";
  const posts: Array<unknown> = [];
  let sent = false;
  let changedBeforePreview = true;
  const row = {
    id: "reply",
    recipient: "Fixture recipient",
    excerpt: "The earlier original.",
    draft: "Proposed response",
    sourceUrl: "https://example.test/conversation",
    crmMessengerLeadId: "00000000-0000-4000-8000-000000001001",
    crmMessengerSend: true,
  };
  vi.stubGlobal("fetch", async (input: string | Request | URL, init?: RequestInit) => {
    if (typeof input !== "string" || !input.startsWith("/api/tracker-eric/"))
      return originalFetch(input, init);
    if (input.endsWith("/messenger/reply")) {
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return Response.json({ requestId: "messenger-fixture-id" });
      }
      return Response.json({
        row: changedBeforePreview ? { ...row, draft: "Changed while opening." } : row,
        target,
        proof: "fixture-proof",
        previousRequestId: null,
        name: "Fixture recipient",
        newestMessage: {
          sent_at: "2026-10-05T17:55:00+00:00",
          text: "Latest question in CRM.",
          direction: "in",
        },
      });
    }
    return Response.json({
      revision: "revision-messenger",
      cards: [{ id: "M1", status: "open" }],
      decisions: {
        cards: {
          M1: {
            replyDecisions: posts.length
              ? [
                  {
                    id: "reply",
                    disposition: "crm_messenger_send",
                    text: edited,
                    crmSend: {
                      requestId: "messenger-fixture-id",
                      status: sent ? "sent" : "checking",
                    },
                  },
                ]
              : [],
          },
        },
      },
      record: {
        cards: [
          {
            id: "M1",
            replyReview: {
              source: "Messenger",
              rows: [row],
            },
          },
        ],
      },
    });
  });
  onTestFinished(() => {
    state.protocol = "http:";
    vi.unstubAllGlobals();
  });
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
  await screen.getByRole("button", { name: "Review (1)" }).click();
  const dialog = page.getByRole("dialog", { name: "Messenger" });
  await expect
    .element(dialog.getByText("The draft changed. Refresh the review and read it again."))
    .toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Send as is" })).toBeDisabled();
  expect(posts).toHaveLength(0);
  changedBeforePreview = false;
  await dialog.getByRole("button", { name: "Refresh reply review" }).click();
  await expect.element(dialog.getByText("Latest question in CRM.")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Send as is" })).toBeEnabled();
  await dialog.getByRole("textbox").fill(edited);
  await dialog.getByRole("button", { name: "Save & Send" }).click();
  await expect.element(dialog.getByText("Checking Messenger delivery…")).toBeVisible();
  expect(posts).toEqual([
    { schemaVersion: 1, target, proof: "fixture-proof", previousRequestId: null, text: edited },
  ]);
  sent = true;
  await expect.element(dialog.getByText("Sent in Messenger")).toBeVisible();
  await expect.element(dialog.getByRole("textbox")).toHaveValue(edited);
  expect(posts).toHaveLength(1);
});

const investigateReplies = [
  {
    name: "alreadyRunning",
    result: { state: "alreadyRunning", reason: null, openCount: 1 },
    failure: null,
    notice: /Infra orchestrator is already running a sweep\./,
  },
  {
    name: "noOpenTickets",
    result: { state: "noOpenTickets", reason: null, openCount: 0 },
    failure: null,
    notice: /No unassigned tickets to investigate in Infra\./,
  },
  {
    name: "coolingDown",
    result: { state: "coolingDown", reason: null, openCount: 1 },
    failure: null,
    notice: /A sweep was just delivered to Infra\./,
  },
  {
    name: "blocked",
    result: { state: "blocked", reason: "quota", openCount: 1 },
    failure: null,
    notice: /Could not start ticket investigation \(quota\)\./,
  },
  {
    name: "error",
    result: { state: "queued", reason: null, openCount: 1 },
    failure: new Error("hub unreachable"),
    notice: /Error: hub unreachable/,
  },
] as const;

it.each(investigateReplies)(
  "replaces the Investigate $name reply once a newer sweep outcome arrives (infra-403)",
  async ({ result, failure, notice }) => {
    await page.viewport(1360, 900);
    state.commands = [];
    state.investigateResult = { ...result };
    state.investigateFailure = failure;
    onTestFinished(() => {
      state.investigateFailure = null;
    });
    const openTicket = {
      id: "infra-403",
      title: "Stale Investigate reply",
      status: "open",
      kind: "bug",
      urgent: false,
      activity: "unassigned" as const,
    };
    state.pulse = {
      ...samplePulse(),
      fetchedAt: "2026-12-11T10:00:00-07:00",
      tickets: [openTicket],
      ticketCounts: { total: 1, open: 1, owned: 0, claimed: 0, urgent: 0 },
      sweepOutcome: {
        status: "completed",
        at: "2026-12-11T09:00:00-07:00",
        reason: "Earlier sweep",
      },
    };
    // A fresh element per render: React skips re-rendering an identical element.
    const panel = () => (
      <DomainPulsePanel
        environmentId={environmentId}
        threadId="t-orch"
        domainId="infra"
        domainLabel="Infra"
        domainColour={null}
        onSendToConversation={undefined}
      />
    );
    await using screen = await render(panel());
    await screen.getByRole("tab", { name: /^Tickets/ }).click();
    const button = screen.getByRole("button", { name: "Investigate tickets (1)" });
    await expect.element(button).toBeEnabled();
    await button.click();

    const status = () => screen.container.querySelector("[data-tickets-sweep-status]");
    await expect.element(screen.getByText(notice)).toBeVisible();
    expect(status()?.getAttribute("data-tickets-sweep-status")).toBe("notice");

    // A plain re-poll that changes no sweep outcome keeps the reply.
    state.pulse = { ...state.pulse!, fetchedAt: "2026-12-11T10:00:05-07:00" };
    await screen.rerender(panel());
    expect(status()?.getAttribute("data-tickets-sweep-status")).toBe("notice");

    // A newer completed sweep replaces the reply.
    state.pulse = {
      ...state.pulse!,
      fetchedAt: "2026-12-11T10:01:00-07:00",
      sweepOutcome: {
        status: "completed",
        at: "2026-12-11T10:00:50-07:00",
        reason: "Left infra-403 open pending repro",
      },
    };
    await screen.rerender(panel());
    expect(status()?.getAttribute("data-tickets-sweep-status")).toBe("completed");
    expect(status()?.textContent).toContain("Left infra-403 open pending repro");
    expect(screen.container.textContent).not.toMatch(notice);

    // A newer failed sweep is shown the same way.
    state.pulse = {
      ...state.pulse!,
      fetchedAt: "2026-12-11T10:02:00-07:00",
      sweepOutcome: {
        status: "failed",
        at: "2026-12-11T10:01:50-07:00",
        reason: "Codex at weekly quota",
      },
    };
    await screen.rerender(panel());
    expect(status()?.getAttribute("data-tickets-sweep-status")).toBe("failed");
    expect(status()?.textContent).toContain("Codex at weekly quota");
  },
);

it("starts one blocker review from a queue with nothing to assign (infra-523)", async () => {
  await page.viewport(1360, 900);
  state.commands = [];
  state.investigateResult = { state: "queued", reason: null, openCount: 0 };
  state.permitted = true;
  onTestFinished(() => {
    state.permitted = true;
  });
  const emptyQueue: TrackerDomainPulse = {
    ...samplePulse(),
    tickets: [],
    ticketCounts: { total: 0, open: 0, owned: 0, claimed: 0, urgent: 0 },
  };
  const blockedOnly: TrackerDomainPulse = {
    ...emptyQueue,
    tickets: [{ id: "infra-9", title: "Needs a grant", status: "blocked" }],
    ticketCounts: { total: 1, open: 0, owned: 0, claimed: 0, urgent: 0 },
  };
  state.pulse = emptyQueue;
  // A fresh element per render: React skips re-rendering an identical element.
  const panel = () => (
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={undefined}
    />
  );
  await using screen = await render(panel());
  await screen.getByRole("tab", { name: /^Tickets/ }).click();
  const button = screen.getByRole("button", { name: "Investigate tickets" });
  await expect.element(button).toBeDisabled();

  state.permitted = false;
  state.pulse = blockedOnly;
  await screen.rerender(panel());
  await expect.element(button).toBeDisabled();

  state.permitted = true;
  state.pulse = { ...blockedOnly, sweepActive: true, sweepState: "running" };
  await screen.rerender(panel());
  await expect.element(screen.getByRole("button", { name: "Investigating…" })).toBeDisabled();

  state.pulse = blockedOnly;
  await screen.rerender(panel());
  await expect.element(button).toBeEnabled();

  state.pulse = {
    ...blockedOnly,
    tickets: Array.from({ length: 50 }, (_, index) => ({
      id: `infra-${100 + index}`,
      title: `Assigned ticket ${index + 1}`,
      status: "owned",
      urgent: true,
    })),
    ticketsTruncated: true,
    ticketCounts: { total: 51, open: 0, owned: 50, claimed: 0, urgent: 50, blocked: 1 },
  };
  await screen.rerender(panel());
  await expect.element(button).toBeEnabled();
  await expect.element(screen.getByText("No tickets to assign", { exact: true })).toBeVisible();
  await button.click();
  await expect
    .element(screen.getByText("Started blocker review on Infra. No tickets to assign."))
    .toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Investigating…" })).toBeDisabled();
  expect(state.commands).toEqual([{ environmentId, input: { domain: "infra" } }]);
});

it("lists blocked tickets under their own filter, never as waiting for an owner (infra-529)", async () => {
  await page.viewport(1360, 900);
  // The hub sends activity "blocked", which the server drops, so none reaches the client.
  const blocked = {
    id: "infra-9",
    title: "Needs a grant",
    status: "blocked",
    owner: "delegate:fix-infra-9",
  };
  const queue = (tickets: NonNullable<TrackerDomainPulse["tickets"]>): TrackerDomainPulse => ({
    ...samplePulse(),
    tickets,
  });
  state.pulse = queue([]);
  const panel = () => (
    <DomainPulsePanel
      environmentId={environmentId}
      threadId="t-orch"
      domainId="infra"
      domainLabel="Infra"
      domainColour={null}
      onSendToConversation={undefined}
    />
  );
  await using screen = await render(panel());
  await screen.getByRole("tab", { name: /^Tickets/ }).click();
  const shown = () =>
    [...screen.container.querySelectorAll("[data-ticket-group] [data-ticket-id]")].map((card) =>
      card.getAttribute("data-ticket-id"),
    );
  await expect.element(screen.getByText("No active tickets in this domain.")).toBeVisible();
  expect(shown()).toEqual([]);

  state.pulse = queue([blocked]);
  await screen.rerender(panel());
  await expect.element(screen.getByText("Needs a grant")).toBeVisible();
  const card = screen.container.querySelector('[data-ticket-group="blocked"] [data-ticket-id]');
  expect(card?.querySelector('[data-ticket-status="blocked"]')?.textContent).toBe("Blocked");
  expect(card?.querySelector("[data-ticket-activity]")).toBeNull();
  expect(screen.container.querySelector("[data-ticket-activity-count]")).toBeNull();

  state.pulse = queue([
    { id: "infra-1", title: "New report", status: "open" },
    { id: "infra-2", title: "Being fixed", status: "owned" },
    blocked,
  ]);
  await screen.rerender(panel());
  await expect.element(screen.getByText("New report")).toBeVisible();
  expect(shown()).toEqual(["infra-9", "infra-1", "infra-2"]);
  const pill = (id: string) =>
    screen.container.querySelector<HTMLButtonElement>(`[data-ticket-filter="${id}"]`)!;
  expect(pill("blocked").textContent).toBe("Blocked1");
  await page.elementLocator(pill("blocked")).click();
  expect(shown()).toEqual(["infra-1", "infra-2"]);
  await page.elementLocator(pill("blocked")).click();
  await page.elementLocator(pill("open")).click();
  await page.elementLocator(pill("owned")).click();
  expect(shown()).toEqual(["infra-9"]);
  await screen.getByRole("button", { name: "Clear filters" }).click();
  expect(shown()).toEqual(["infra-9", "infra-1", "infra-2"]);
});
