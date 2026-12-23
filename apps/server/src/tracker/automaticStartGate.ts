import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as DateTime from "effect/DateTime";

import type { Admission } from "./AutomaticStartAdmission.ts";

const TRANSIENT_HOLD_MAX_MS = 5 * 60_000;
const RECONCILE_HOLD_MAX_MS = 30 * 60_000;
const FORGET_FIRST_TRY_MS = 2 * RECONCILE_HOLD_MAX_MS;
const TERMINAL_HOLD_REASONS: ReadonlySet<string> = new Set([
  "project-inactive",
  "owner-changed",
  "execution-stopped",
]);

type ErrorItem = Extract<OrchestrationV2TurnItem, { readonly type: "error" }>;

type AutomaticStartVerdict =
  | { readonly kind: "allow" }
  | { readonly kind: "hold"; readonly reason: string }
  | {
      readonly kind: "stop";
      readonly signal: string;
      readonly item: Pick<ErrorItem, "type" | "title" | "failure">;
    };

/**
 * Judges admissions and remembers when each `key` was first held. The hold window starts at that
 * first try, never at the message's request time: a wake can wait far longer than the window
 * behind other runs before anything asks for its admission. A server restart starts a new window.
 */
export function makeAutomaticStartGate() {
  const firstHeldAt = new Map<string, number>();
  return (key: string, admission: Admission, now: DateTime.Utc): AutomaticStartVerdict => {
    const nowMs = DateTime.toEpochMillis(now);
    // A run cancelled while held never comes back to clear its own entry.
    for (const [other, at] of firstHeldAt) {
      if (nowMs - at > FORGET_FIRST_TRY_MS) firstHeldAt.delete(other);
    }
    const heldSince = firstHeldAt.get(key) ?? nowMs;
    const verdict = judgeAutomaticStart(admission, nowMs - heldSince);
    if (verdict.kind === "hold") firstHeldAt.set(key, heldSince);
    else firstHeldAt.delete(key);
    return verdict;
  };
}

/** Decides whether an automatic run starts, waits for a retry, or fails before it starts. */
function judgeAutomaticStart(admission: Admission, heldMs: number): AutomaticStartVerdict {
  if (admission.kind === "allow") return admission;
  const { reason } = admission;
  if (reason === "account-headroom-low") {
    const resetAt = admission.resetAt ?? undefined;
    return {
      kind: "stop",
      signal: "automatic-start-usage-limit",
      item: {
        type: "error",
        title: "Automatic run paused for usage limit",
        failure: makeProviderFailure({
          message: resetAt
            ? `Automatic run paused: account usage is at or above 95% until ${resetAt}.`
            : "Automatic run paused: account usage is at or above 95%.",
          class: "usage_limit",
          code: reason,
          ...(resetAt === undefined ? {} : { resetAt }),
        }),
      },
    };
  }
  if (TERMINAL_HOLD_REASONS.has(reason)) {
    return {
      kind: "stop",
      signal: "automatic-start-skipped",
      item: {
        type: "error",
        title: "Automatic run skipped",
        failure: makeProviderFailure({
          message: `Automatic run skipped (${reason}).`,
          class: "provider_error",
          code: reason,
        }),
      },
    };
  }
  const maxHoldMs = admission.kind === "reconcile" ? RECONCILE_HOLD_MAX_MS : TRANSIENT_HOLD_MAX_MS;
  if (heldMs < maxHoldMs) return { kind: "hold", reason };
  return {
    kind: "stop",
    signal: "automatic-start-hold-timeout",
    item: {
      type: "error",
      title: "Automatic run timed out before starting",
      failure: makeProviderFailure({
        message: `Automatic run stopped waiting for usage admission (${reason}).`,
        class: "provider_error",
        code: reason,
      }),
    },
  };
}
