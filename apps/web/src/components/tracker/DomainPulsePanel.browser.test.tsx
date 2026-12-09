import { EnvironmentId, type TrackerDomainPulse } from "@t3tools/contracts";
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
  refresh: vi.fn(),
  answerCmd: { tag: "answer" },
  ackCmd: { tag: "ack" },
  ownerCmd: { tag: "owner" },
  trainCmd: { tag: "train" },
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
    .toHaveAttribute("href", "https://projects.hwc.iheartwoodcraft.com/d/infra");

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

it("renders pending release approvals in Pulse and Trains, approves via Caddy proxy, and handles fallback outside Caddy", async () => {
  const originalFetch = window.fetch;
  const fetchCalls: Array<{ readonly url: string; readonly method: string }> = [];
  let nextStatus = 200;
  let nextBody: unknown = { status: "approved" };
  window.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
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
  expect(fetchCalls[1]).toEqual({
    url: "/api/tracker-eric/v1/releases/rel-nixos-5283fa04-5504b5cd/approve",
    method: "POST",
  });
  await expect.element(screen.getByText("Release approved").first()).toBeVisible();
  expect(state.refresh).toHaveBeenCalledTimes(1);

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
  const screen = await render(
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
    .element(screen.getByText("Locks the Firestore key to root so interactive agents cannot read it."))
    .toBeVisible();
  await expect.element(screen.getByText("bash /var/tmp/stage-wizard.sh")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: /console\.firebase\.google\.com/ }))
    .toBeVisible();
  await expect.element(screen.getByText("Open Service Accounts")).toBeVisible();
  await screen.getByText("Context & details").click();
  await expect
    .element(screen.getByText("Agent UID 1001 is sandboxed out of sudo and GCP admin."))
    .toBeVisible();

  // Decision card inline drill-down renders context.
  await screen.getByText("Context & background").click();
  await expect.element(screen.getByText("Detailed background for inline drill-down.")).toBeVisible();

  // Tickets tab shows urgent ticket first, expands inline, and asks orchestrator.
  const ticketsTab = screen.getByRole("tab", { name: /^Tickets/ });
  expect(ticketsTab.element().textContent).toBe("Tickets2");
  await ticketsTab.click();
  const rows = [...document.querySelectorAll("[data-ticket-id]")].map((el) =>
    el.getAttribute("data-ticket-id"),
  );
  expect(rows).toEqual(["infra-168", "infra-212"]);
  await screen.getByText("Inspect ticket").first().click();
  await expect
    .element(screen.getByText("domains/secrets/declarations/generated.nix"))
    .toBeVisible();
  await screen.getByRole("button", { name: "Ask orchestrator" }).first().click();
  expect(onSend).toHaveBeenCalledWith(expect.stringContaining("infra-168"));
});
