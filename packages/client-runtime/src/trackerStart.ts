import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import { squashAtomCommandFailure } from "./state/runtime.ts";

/** The hub's own words for a failed tracker call. */
export function trackerFailureText(
  result: Parameters<typeof squashAtomCommandFailure>[0],
  resolve: MFunctionType = mFallback,
) {
  const error = squashAtomCommandFailure(result);
  if (typeof error === "object" && error !== null && "detail" in error) {
    return String(error.detail);
  }
  return error instanceof Error ? error.message : resolve(msg("The tracker hub did not answer."));
}

export const agentStillStartingText = (host: string, resolve: MFunctionType = mFallback) =>
  resolve(
    msg(
      "The agent is still starting on {host}. It will appear in your threads, and as the record's conversation on the Tracker page.",
      { host },
    ),
  );
