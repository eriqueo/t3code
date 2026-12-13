import { assert, it } from "@effect/vitest";
import { renewalDue } from "./contextRenewal.ts";
it("uses the lower effective limit and never infers missing usage", () => {
  assert.isFalse(renewalDue([], { usedTokens: 99999 }));
  assert.isFalse(renewalDue([], { usedTokens: 74, maxTokens: 100 }));
  assert.isTrue(renewalDue([], { usedTokens: 75, maxTokens: 100 }));
  assert.isTrue(renewalDue([], { usedTokens: 60, maxTokens: 100, autoCompactThreshold: 80 }));
});
it("renews at the first length or compaction threshold", () => {
  const one = { itemCount: 1, compactions: 0 };
  assert.isFalse(renewalDue([{ itemCount: 499, compactions: 1 }], null));
  assert.isTrue(renewalDue([{ itemCount: 499, compactions: 1 }, one], null));
  assert.isTrue(renewalDue([{ itemCount: 1, compactions: 2 }], null));
  assert.isTrue(
    renewalDue(
      Array.from({ length: 60 }, () => one),
      null,
    ),
  );
});
