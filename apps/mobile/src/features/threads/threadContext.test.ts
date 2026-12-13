import {
  NodeId,
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  v2Now,
  v2Projection,
} from "../../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import { contextRenewalReady, threadContextPercent } from "./threadContext";

const active = ProviderThreadId.make("active");
const provider: OrchestrationV2ProviderThread = {
  id: active,
  driver: ProviderDriverKind.make("codex"),
  providerInstanceId: v2Projection.thread.modelSelection.instanceId,
  providerSessionId: null,
  appThreadId: v2Projection.thread.id,
  ownerNodeId: null,
  nativeThreadRef: null,
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: 1,
  lastRunOrdinal: 1,
  handoffIds: [],
  forkedFrom: null,
  createdAt: v2Now,
  updatedAt: v2Now,
};
const detail = {
  ...v2Projection,
  thread: { ...v2Projection.thread, activeProviderThreadId: active },
  providerThreads: [provider],
};
const turn: OrchestrationV2ProviderTurn = {
  id: ProviderTurnId.make("turn"),
  providerThreadId: active,
  nodeId: NodeId.make("node"),
  runAttemptId: null,
  nativeTurnRef: null,
  ordinal: 1,
  status: "running",
  startedAt: v2Now,
  completedAt: null,
  tokenUsage: { usedTokens: 1500, maxTokens: 2000, updatedAt: "2026-06-20T00:00:00Z" },
};

describe("mobile context meter", () => {
  it("uses live usage from the current provider even after a newer update on the old one", () => {
    const retired = {
      ...turn,
      providerThreadId: ProviderThreadId.make("retired"),
      tokenUsage: { usedTokens: 25, maxTokens: 100, updatedAt: "2026-06-20T00:01:00Z" },
    };
    expect(threadContextPercent({ ...detail, providerTurns: [turn, retired] })).toBe(75);
    expect(threadContextPercent({ ...detail, providerTurns: [retired] })).toBeNull();
  });
  it("distinguishes no denominator from a real zero", () => {
    const usage = { usedTokens: 0, updatedAt: "2026-06-20T00:00:00Z" };
    expect(threadContextPercent(null)).toBeNull();
    expect(
      threadContextPercent({ ...detail, providerTurns: [{ ...turn, tokenUsage: usage }] }),
    ).toBeNull();
    expect(
      threadContextPercent({
        ...detail,
        providerTurns: [{ ...turn, tokenUsage: { ...usage, maxTokens: 100 } }],
      }),
    ).toBe(0);
  });
  it("requires a connected idle conversation and no outstanding work", () => {
    const idle = {
      connected: true,
      canOperate: true,
      eligible: true,
      active: false,
      pendingRequest: false,
      background: false,
      queued: false,
    };
    expect(contextRenewalReady(idle)).toBe(true);
    for (const [name, value] of Object.entries(idle)) {
      expect(contextRenewalReady({ ...idle, [name]: !value })).toBe(false);
    }
  });
});
