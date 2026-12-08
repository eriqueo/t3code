import { EnvironmentId, OrchestrationV2TurnItem, ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import trackerFixture from "../../../../server/src/orchestration-v2/contracts/tracker/decision-digest.json";
import { buildThreadFeed, deriveThreadFeedPresentation } from "../../lib/threadActivity";
import { renderDecisionDigestFeedRow } from "./DecisionDigestCard";

const test = vi.hoisted(() => ({ submit: vi.fn(), canOperate: true }));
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
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => test.canOperate }));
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

it("submits a choice with a comment and accepts a wait from the native feed", async () => {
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
  expect(test.submit).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      threadId: item.threadId,
      itemId: item.id,
      answers: [{ key: "alpha/choose", optionId: "hold", comment: "Wait for P4." }],
      waitActions: [{ key: "wait:orchestrator/wait", action: "done" }],
      projectActions: [],
    },
  });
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
