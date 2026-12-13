import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts";

export function renewalDue(
  runs: ReadonlyArray<{ itemCount: number; compactions: number }>,
  usage:
    | Pick<
        OrchestrationV2ProviderTurnTokenUsage,
        "usedTokens" | "maxTokens" | "autoCompactThreshold"
      >
    | null
    | undefined,
) {
  const limit = Math.min(usage?.maxTokens || Infinity, usage?.autoCompactThreshold || Infinity);
  return (
    (usage != null && usage.usedTokens >= limit * 0.75) ||
    runs.length >= 60 ||
    runs.reduce((sum, r) => sum + r.itemCount, 0) >= 500 ||
    runs.reduce((sum, r) => sum + r.compactions, 0) >= 2
  );
}
