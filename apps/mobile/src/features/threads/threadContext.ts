import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  renewalPercent,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";

export function threadContextPercent(detail: ThreadStructure | null): number | null {
  const id = detail?.thread.activeProviderThreadId;
  if (!detail || !id) return null;
  const provider = detail.providerThreads.find((candidate) => candidate.id === id);
  if (!provider) return null;
  const usage = latestProviderTurnTokenUsage(keptProviderTurns(detail), detail, provider);
  return renewalPercent(
    deriveLatestContextWindowSnapshot(detail.visibleTurnItems, usage, provider),
  );
}

export function contextRenewalReady(input: {
  readonly connected: boolean;
  readonly canOperate: boolean;
  readonly active: boolean;
  readonly background: boolean;
  readonly pendingRequest: boolean;
  readonly queued: boolean;
  readonly eligible: boolean;
}): boolean {
  return (
    input.connected &&
    input.canOperate &&
    input.eligible &&
    !input.active &&
    !input.background &&
    !input.pendingRequest &&
    !input.queued
  );
}
