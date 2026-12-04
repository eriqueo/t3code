import { TrackerHubError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { agentStillStartingText, trackerFailureText } from "./trackerStart.ts";

it("shows the Tracker hub's failure detail", () => {
  const error = new TrackerHubError({
    reason: "unreachable",
    detail: "Could not reach the hub.",
  });

  expect(trackerFailureText(AsyncResult.failure(Cause.fail(error)))).toBe(
    "Could not reach the hub.",
  );
});

it("names the host where the agent is still starting", () => {
  expect(agentStillStartingText("hwc-home")).toContain("The agent is still starting on hwc-home.");
});
