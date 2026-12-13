import * as NodeCrypto from "node:crypto";
import { EnvironmentId, OrchestrationV2TurnItem, ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

import trackerFixture from "../../../../server/src/orchestration-v2/contracts/tracker/decision-digest.json";
import {
  buildThreadFeed,
  deriveThreadFeedPresentation,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { renderDecisionDigestFeedRow } from "./DecisionDigestCard";

const test = vi.hoisted(() => ({
  submit: vi.fn(),
  canOperate: true,
  fetch: vi.fn<typeof globalThis.fetch>(),
  baseUrl: "http://127.0.0.1:3773",
}));

vi.mock("expo/fetch", () => ({ fetch: test.fetch }));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_algorithm: string, data: string) =>
    NodeCrypto.createHash("sha256").update(data).digest("hex"),
}));

afterEach(() => {
  test.baseUrl = "http://127.0.0.1:3773";
  test.fetch.mockReset();
});
type Children = { children?: ReactNode };

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn() },
  View: ({ children }: Children) => <div>{children}</div>,
  Pressable: ({
    children,
    accessibilityLabel,
    accessibilityState,
    disabled,
    onPress,
  }: Children & {
    accessibilityLabel: string;
    accessibilityState: { checked: boolean };
    disabled: boolean;
    onPress: () => void;
  }) => (
    <button
      role="radio"
      aria-label={accessibilityLabel}
      aria-checked={accessibilityState.checked}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, accessibilityRole }: Children & { accessibilityRole?: string }) => (
    <span role={accessibilityRole}>{children}</span>
  ),
  AppTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (text: string) => void;
  }) => (
    <textarea
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    loading,
    onPress,
  }: {
    label: string;
    disabled: boolean;
    loading: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled || loading} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => test.canOperate,
  usePreparedConnection: () => ({ _tag: "Some", value: { httpBaseUrl: test.baseUrl } }),
}));
vi.mock("../../state/threads", () => ({ threadEnvironment: { submitDecisionDigest: {} } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => test.submit }));

const environmentId = EnvironmentId.make("phone-env");
const decodedItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem)({
  id: "infra-digest",
  threadId: trackerFixture.threadId,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  title: null,
  source: { kind: "system" },
  status: "waiting",
  startedAt: null,
  completedAt: null,
  updatedAt: DateTime.makeUnsafe("2026-12-06T18:22:00.000Z"),
  type: "decision_digest",
  digestStatus: "current",
  digest: {
    ...trackerFixture.digest,
    waits: [
      {
        text: "Wait for an update",
        project: "orchestrator",
        projectTitle: "orchestrator",
        on: "eric",
        key: "wait:orchestrator/wait",
      },
    ],
    acknowledgedWaits: [],
  },
  answers: [],
  waitActions: [],
  projectActions: [],
});
if (decodedItem.type !== "decision_digest") throw new Error("Expected a digest fixture");
const pulseItem = decodedItem;
const item = {
  ...decodedItem,
  digest: {
    ...decodedItem.digest,
    groupKey: "domain:build",
  },
};

function renderCard(inherited = false, digest = item) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  const feed = buildThreadFeed([
    {
      position: 1,
      visibility: inherited ? "inherited" : "local",
      sourceThreadId: digest.threadId,
      sourceItemId: digest.id,
      item: digest,
    },
  ]);
  const [row] = deriveThreadFeedPresentation(feed, null, new Set());
  act(() =>
    root.render(
      row?.type === "activity-group"
        ? renderDecisionDigestFeedRow(
            row,
            environmentId,
            inherited ? ThreadId.make("fork") : item.threadId,
          )
        : null,
    ),
  );
  return { container, [Symbol.dispose]: () => act(() => root.unmount()) };
}

it("posts a choice and wait to the native feed host before recording receipts", async () => {
  test.baseUrl = "https://t3-work.example.test/";
  test.fetch.mockResolvedValueOnce(
    Response.json({ results: [{ ok: true }], waitResults: [{ ok: true }] }),
  );
  test.submit.mockReset().mockResolvedValue({ _tag: "Success", value: { sequence: 1 } });
  using screen = renderCard();
  const { container } = screen;
  expect(container.textContent).toContain(trackerFixture.digest.title);
  expect(container.textContent).toContain("Wait for an update");
  const submit = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Submit",
  )!;
  expect(submit.disabled).toBe(true);
  const option = container.querySelector<HTMLButtonElement>('[aria-label="Hold Release"]')!;
  act(() => option.click());
  expect(option.getAttribute("aria-checked")).toBe("true");
  const accept = container.querySelector<HTMLButtonElement>('[aria-label="Accept"]')!;
  act(() => accept.click());
  const comment = container.querySelectorAll<HTMLTextAreaElement>(
    'textarea[aria-label="Comment (optional)"]',
  )[1]!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      comment,
      " Wait for P4. ",
    );
    comment.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => submit.click());
  expect(test.fetch).toHaveBeenCalledExactlyOnceWith(
    "https://t3-work.example.test/api/tracker-eric/v1/answers/batch",
    expect.objectContaining({
      method: "POST",
      credentials: "omit",
      redirect: "error",
      headers: { "Content-Type": "application/json", Origin: "https://t3-work.example.test" },
    }),
  );
  expect(JSON.parse(String(test.fetch.mock.calls[0]?.[1]?.body))).toEqual({
    answers: [
      {
        project: "alpha",
        cardId: "choose",
        optionId: "hold",
        comment: "Wait for P4.",
        version: item.digest.decisions[1]?.version,
        answerId: "dd-ec12c45d6fc15e140e4a9afc73220617",
      },
    ],
    waitActions: [
      {
        key: "wait:orchestrator/wait",
        project: "orchestrator",
        phase: null,
        text: "Wait for an update",
        action: "done",
        comment: null,
        actionId: "ddw-2b262724d4368927d150e9a1c4fabff9",
      },
    ],
  });
  expect(test.submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      threadId: item.threadId,
      itemId: item.id,
      trackerWrite: "client-confirmed",
      answers: [{ key: "alpha/choose", optionId: "hold", comment: "Wait for P4." }],
      waitActions: [{ key: "wait:orchestrator/wait", action: "done" }],
      projectActions: [],
    },
  });
});

it("shows HTTP status and response text when the native proxy refuses a wait", async () => {
  test.baseUrl = "https://t3-work.example.test/";
  test.fetch.mockResolvedValueOnce(new Response("Tracker offline", { status: 502 }));
  test.submit.mockReset();
  using screen = renderCard();
  const { container } = screen;
  const acknowledge = container.querySelector<HTMLButtonElement>('[aria-label="Acknowledge"]')!;
  act(() => acknowledge.click());
  const submit = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Submit",
  )!;
  await act(async () => submit.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("HTTP 502: Tracker offline");
  expect(acknowledge.getAttribute("aria-checked")).toBe("true");
  expect(test.submit).not.toHaveBeenCalled();
});

it("keeps a superseded digest out of the actionable renderer", () => {
  using screen = renderCard(false, { ...item, digestStatus: "superseded" });
  expect(screen.container.textContent).toBe("");
});

it("keeps the decision visible without a submit action in a fork", () => {
  using screen = renderCard(true);
  expect(screen.container.textContent).toContain("Choose the scope");
  expect(
    screen.container.querySelector<HTMLButtonElement>('[aria-label="Hold Release"]')?.disabled,
  ).toBe(true);
  expect(screen.container.textContent).not.toContain("Submit");
});

it("hides a shelf-only card and submits Unacknowledge when an open wait keeps it visible", async () => {
  test.submit.mockReset().mockResolvedValue({ _tag: "Success", value: { sequence: 1 } });
  const acknowledgedWait = {
    text: "Review the deck",
    project: "alpha",
    projectTitle: "Alpha",
    on: "eric",
    key: "wait:alpha/p2",
    acknowledgedUntil: "2026-12-08T05:30:00-07:00",
  } as const;
  const shelfOnly: typeof item = {
    ...item,
    digest: { ...item.digest, decisions: [], waits: [], acknowledgedWaits: [acknowledgedWait] },
  };
  {
    using hidden = renderCard(false, shelfOnly);
    expect(hidden.container.textContent).toBe("");
  }

  const withOpenWait: typeof item = {
    ...item,
    digest: { ...item.digest, decisions: [], acknowledgedWaits: [acknowledgedWait] },
  };
  using screen = renderCard(false, withOpenWait);
  const { container } = screen;
  expect(container.textContent).toContain("1 acknowledged until due or worse");
  expect(container.textContent).not.toContain("Review the deck");
  const shelfBtn = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("1 acknowledged until due or worse"),
  )!;
  act(() => shelfBtn.click());
  expect(container.textContent).toContain("Review the deck");
  const unackBtn = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Unacknowledge",
  )!;
  act(() => unackBtn.click());
  const submit = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Submit",
  )!;
  expect(submit.disabled).toBe(false);
  await act(async () => submit.click());
  expect(test.submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      threadId: item.threadId,
      itemId: item.id,
      answers: [],
      waitActions: [{ key: "wait:alpha/p2", action: "unacknowledge" }],
      projectActions: [],
    },
  });
});

it("submits a free-text override on a choice decision without selecting an option", async () => {
  test.submit.mockReset().mockResolvedValue({ _tag: "Success", value: { sequence: 1 } });
  const choiceOnly: typeof item = {
    ...item,
    digest: {
      ...item.digest,
      decisions: [
        {
          ...item.digest.decisions[0]!,
          options: [
            { id: "ship", label: "Ship Parser" },
            { id: "hold", label: "Hold Release" },
          ],
        },
      ],
      waits: [],
    },
  };
  using screen = renderCard(false, choiceOnly);
  const { container } = screen;
  const noteInput = container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Comment (optional)"]',
  )!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      noteInput,
      "all",
    );
    noteInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const submit = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Submit",
  )!;
  expect(submit.disabled).toBe(false);
  await act(async () => submit.click());
  expect(test.submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      threadId: item.threadId,
      itemId: item.id,
      answers: [{ key: choiceOnly.digest.decisions[0]!.key, comment: "all" }],
      waitActions: [],
      projectActions: [],
    },
  });
});

it("never renders a domain-pulse digest even with open decisions and Eric waits", () => {
  using screen = renderCard(false, pulseItem);
  expect(screen.container.textContent).toBe("");
});
