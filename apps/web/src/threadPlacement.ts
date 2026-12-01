import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef, TrackerCatalogueDomain } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";
import { create } from "zustand";

import { toastManager } from "./components/ui/toast";
import { m } from "./i18n/messages";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { readThreadShell } from "./state/entities";
import { serverEnvironment } from "./state/server";
import { errorText } from "./state/tracker";

/**
 * Filing a conversation under a tracker domain and subdomain. The sidebar row menu, the
 * chat header menu, the command palette and the move-to-domain key all go through this
 * module; the hub is the only store, so the hub page and T3 always agree.
 */

export interface ThreadPlacementMenuState {
  readonly catalogue: readonly TrackerCatalogueDomain[];
  readonly current: { readonly domain: string; readonly subdomain: string | null } | null;
  /** Filed by a placement, not by a record it owns: only a placement can be removed. */
  readonly placed: boolean;
}

function readPortfolio(environmentId: ScopedThreadRef["environmentId"]) {
  return AsyncResult.getOrElse(
    appAtomRegistry.get(serverEnvironment.trackerPortfolio({ environmentId, input: {} })),
    () => null,
  );
}

/** Null when this thread's server reads no hub, or is older than placements. */
export function readThreadPlacementMenu(
  threadRef: ScopedThreadRef,
): ThreadPlacementMenuState | null {
  const portfolio = readPortfolio(threadRef.environmentId);
  if (!portfolio?.catalogue || portfolio.catalogue.length === 0) return null;
  const entry = portfolio.threads.find((thread) => thread.threadId === threadRef.threadId);
  return {
    catalogue: portfolio.catalogue,
    current: entry ? { domain: entry.domain, subdomain: entry.subdomain } : null,
    placed: entry !== undefined && entry.workId === null,
  };
}

export async function placeThread(
  threadRef: ScopedThreadRef,
  target: { readonly domain: string; readonly subdomain: string } | null,
): Promise<boolean> {
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.trackerPlaceThread,
    {
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        title: readThreadShell(threadRef)?.title ?? "",
        target,
      },
    },
    { reportFailure: false },
  );
  if (result._tag !== "Success") {
    toastManager.add({
      type: "error",
      title: m(msg("Not moved")),
      description: errorText(squashAtomCommandFailure(result)),
    });
    return false;
  }
  // The sidebar groups from the portfolio poll; read it now rather than at the next tick.
  appAtomRegistry.refresh(
    serverEnvironment.trackerPortfolio({ environmentId: threadRef.environmentId, input: {} }),
  );
  return true;
}

/** Adds the subdomain (or reuses one already listed) and files the thread under it. */
export async function placeThreadInNewSubdomain(
  threadRef: ScopedThreadRef,
  domain: string,
  label: string,
): Promise<boolean> {
  const created = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.trackerCreateSubdomain,
    { environmentId: threadRef.environmentId, input: { domain, label } },
    { reportFailure: false },
  );
  if (created._tag !== "Success") {
    toastManager.add({
      type: "error",
      title: m(msg("Subdomain not added")),
      description: errorText(squashAtomCommandFailure(created)),
    });
    return false;
  }
  return placeThread(threadRef, { domain, subdomain: created.value.id });
}

/** Applies a "Move to" menu choice. Returns false for ids it does not own. */
export function handleThreadPlacementMenuAction(threadRef: ScopedThreadRef, id: string): boolean {
  if (id === "place") {
    useThreadPlacementPickerStore.getState().open(threadRef, null);
    return true;
  }
  if (id.startsWith("place:new:")) {
    useThreadPlacementPickerStore.getState().open(threadRef, id.slice("place:new:".length));
    return true;
  }
  if (id === "place:clear") {
    void placeThread(threadRef, null);
    return true;
  }
  if (id.startsWith("place:set:")) {
    const [domain = "", subdomain = ""] = id.slice("place:set:".length).split("/");
    void placeThread(threadRef, { domain, subdomain });
    return true;
  }
  return id.startsWith("place:");
}

interface ThreadPlacementPickerStore {
  readonly target: ScopedThreadRef | null;
  /** The domain whose new subdomain is being named; null lets the picker choose. */
  readonly domain: string | null;
  readonly key: string;
  readonly open: (threadRef: ScopedThreadRef, domain: string | null) => void;
  readonly close: () => void;
}

export const useThreadPlacementPickerStore = create<ThreadPlacementPickerStore>((set) => ({
  target: null,
  domain: null,
  key: "",
  open: (threadRef, domain) =>
    set({ target: threadRef, domain, key: `${scopedThreadKey(threadRef)}:${domain ?? ""}` }),
  close: () => set({ target: null, domain: null, key: "" }),
}));
