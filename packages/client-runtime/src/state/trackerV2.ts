import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/**
 * Tracker v2 per environment. The hub has no push channel, so a mounted view polls and an
 * unmounted one stops. Every write, refused or not, refreshes what is on screen.
 */
export function createTrackerV2EnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const writes = Atom.family((_environmentId: EnvironmentId) => Atom.make(0));
  const polled = {
    staleTimeMs: 5_000,
    refreshIntervalMs: 5_000,
    idleTtlMs: 0,
    refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
      writes(environmentId),
  };
  const refreshReads = {
    onSettled: (
      { environmentId }: { readonly environmentId: EnvironmentId },
      registry: AtomRegistry.AtomRegistry,
    ) => Effect.sync(() => registry.update(writes(environmentId), (count) => count + 1)),
  };
  return {
    // Only says whether to offer Tracker v2 at all, from the always-mounted sidebar.
    health: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:tracker-v2:health",
      tag: WS_METHODS.trackerV2Health,
      staleTimeMs: 60_000,
      refreshIntervalMs: 60_000,
    }),
    grant: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:tracker-v2:grant",
      tag: WS_METHODS.trackerV2Grant,
      staleTimeMs: 5_000,
      idleTtlMs: 0,
      refreshTrigger: polled.refreshTrigger,
    }),
    domains: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:tracker-v2:domains",
      tag: WS_METHODS.trackerV2Domains,
      ...polled,
    }),
    workList: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:tracker-v2:work-list",
      tag: WS_METHODS.trackerV2WorkList,
      ...polled,
    }),
    workDetail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:tracker-v2:work-detail",
      tag: WS_METHODS.trackerV2WorkDetail,
      ...polled,
    }),
    workPanel: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:tracker-v2:work-panel",
      tag: WS_METHODS.trackerV2WorkPanel,
      ...polled,
    }),
    // Refreshes nothing: a reader's own mark must not clear the "new" marks on their screen.
    workSeen: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tracker-v2:work-seen",
      tag: WS_METHODS.trackerV2WorkSeen,
    }),
    inbox: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:tracker-v2:inbox",
      tag: WS_METHODS.trackerV2Inbox,
      ...polled,
    }),
    updateDomain: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tracker-v2:update-domain",
      tag: WS_METHODS.trackerV2UpdateDomain,
      ...refreshReads,
    }),
    workCreate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tracker-v2:work-create",
      tag: WS_METHODS.trackerV2WorkCreate,
      ...refreshReads,
    }),
    workUpdate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tracker-v2:work-update",
      tag: WS_METHODS.trackerV2WorkUpdate,
      ...refreshReads,
    }),
    askAnswer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tracker-v2:ask-answer",
      tag: WS_METHODS.trackerV2AskAnswer,
      ...refreshReads,
    }),
    askDismiss: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tracker-v2:ask-dismiss",
      tag: WS_METHODS.trackerV2AskDismiss,
      ...refreshReads,
    }),
  };
}
