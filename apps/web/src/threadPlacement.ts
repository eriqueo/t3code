import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

import { appAtomRegistry } from "./rpc/atomRegistry";
import { hubStateAtom, trackerV2Environment } from "./state/trackerV2";

export function readThreadPlacementMenu({ environmentId }: ScopedThreadRef) {
  return (
    appAtomRegistry.get(hubStateAtom(environmentId)) === "available" &&
    appAtomRegistry.get(trackerV2Environment.workUpdate.permissionAtom(environmentId))
  );
}

export function handleThreadPlacementMenuAction(threadRef: ScopedThreadRef, id: string): boolean {
  if (id !== "place") return false;
  useThreadPlacementPickerStore.getState().open(threadRef);
  return true;
}

interface ThreadPlacementPickerStore {
  readonly target: ScopedThreadRef | null;
  readonly open: (threadRef: ScopedThreadRef) => void;
  readonly close: () => void;
}

export const useThreadPlacementPickerStore = create<ThreadPlacementPickerStore>((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set({ target: null }),
}));
