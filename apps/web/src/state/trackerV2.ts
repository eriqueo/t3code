import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { createTrackerV2EnvironmentAtoms } from "@t3tools/client-runtime/state/tracker-v2";
import type {
  EnvironmentId,
  ScopedThreadRef,
  TrackerPermissionGrantSummary,
  TrackerV2SessionRef,
  TrackerV2WorkListInput,
  TrackerV2WorkSummary,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMessages } from "gt-react";
import { useState } from "react";

import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentThreadShells } from "./threads";
import { useEnvironmentQuery } from "./query";
import { primaryServerConfigAtom, serverEnvironment } from "./server";
import { errorText } from "./tracker";
import { useAtomCommand } from "./use-atom-command";

export const trackerV2Environment = createTrackerV2EnvironmentAtoms(connectionAtomRuntime);

/** The surface name T3 writes in a work item's `session`. */
const T3_SURFACE = "t3";

/** True once this environment's server has reached a Tracker v2 hub, and false when it is out. */
const availableAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get): boolean =>
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities.trackerV2 ===
        true &&
      AsyncResult.isSuccess(get(trackerV2Environment.health({ environmentId, input: {} }))),
  ),
);

const primaryAvailableAtom = Atom.make((get): EnvironmentId | null => {
  const id = get(primaryServerConfigAtom)?.environment.environmentId;
  return id !== undefined && get(availableAtom(id)) ? id : null;
});

/** The primary environment, while its server can reach a Tracker v2 hub. */
export function useTrackerV2EnvironmentId(): EnvironmentId | null {
  return useAtomValue(primaryAvailableAtom);
}

export function useTrackerV2Domains(environmentId: EnvironmentId) {
  return useEnvironmentQuery(
    trackerV2Environment.domains({ environmentId, input: {} }),
    useMessages(),
  );
}

export function useTrackerV2WorkList(
  environmentId: EnvironmentId,
  input: TrackerV2WorkListInput | null,
) {
  return useEnvironmentQuery(
    input === null ? null : trackerV2Environment.workList({ environmentId, input }),
    useMessages(),
  );
}

export function useTrackerV2Work(environmentId: EnvironmentId, id: string) {
  return useEnvironmentQuery(
    trackerV2Environment.workDetail({ environmentId, input: { id } }),
    useMessages(),
  );
}

export function useTrackerV2Inbox(environmentId: EnvironmentId) {
  return useEnvironmentQuery(
    trackerV2Environment.inbox({ environmentId, input: {} }),
    useMessages(),
  );
}

/** The item a conversation should show: live work before finished, then the latest touched. */
export function pickThreadWork(
  items: readonly TrackerV2WorkSummary[],
  threadId: string,
): TrackerV2WorkSummary | null {
  const linked = items
    .filter((item) => item.session?.surface === T3_SURFACE && item.session.id === threadId)
    .toSorted(
      (left, right) =>
        Number(left.status === "done") - Number(right.status === "done") ||
        Date.parse(right.updatedAt) - Date.parse(left.updatedAt),
    );
  return linked[0] ?? null;
}

/** `pending` only while a reachable hub has yet to answer; a hub that is out reads as unlinked. */
export function useThreadTrackerV2Work(threadRef: ScopedThreadRef): {
  readonly workId: string | null;
  readonly pending: boolean;
} {
  const { environmentId, threadId } = threadRef;
  const available = useAtomValue(availableAtom(environmentId));
  const list = useTrackerV2WorkList(
    environmentId,
    available ? { sessionId: threadId, status: "all" } : null,
  );
  if (!available || list.data === null) {
    return { workId: null, pending: available && list.error === null };
  }
  return { workId: pickThreadWork(list.data.items, threadId)?.id ?? null, pending: false };
}

const threadRefByIdAtom = Atom.family((threadId: string) =>
  Atom.make(
    (get): ScopedThreadRef | null =>
      get(environmentThreadShells.threadRefsAtom).find((ref) => ref.threadId === threadId) ?? null,
  ),
);
const NO_THREAD = Atom.make<ScopedThreadRef | null>(null);

/** The conversation a session names, on whichever connected machine holds it. */
export function useSessionThreadRef(session: TrackerV2SessionRef | null): ScopedThreadRef | null {
  const ref = useAtomValue(
    session?.surface === T3_SURFACE ? threadRefByIdAtom(session.id) : NO_THREAD,
  );
  return ref === null ? null : scopeThreadRef(ref.environmentId, ref.threadId);
}

const pendingGrantsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): readonly TrackerPermissionGrantSummary[] => {
    // Grants stay with the v1 hub, which lists them one domain at a time.
    const portfolio = AsyncResult.getOrElse(
      get(serverEnvironment.trackerPortfolio({ environmentId, input: {} })),
      () => null,
    );
    return (portfolio?.domains ?? []).flatMap((domain) => {
      const pulse = AsyncResult.getOrElse(
        get(serverEnvironment.trackerDomainPulse({ environmentId, input: { domain: domain.id } })),
        () => null,
      );
      return (pulse?.permissionGrants ?? []).filter((grant) => grant.status === "pending");
    });
  }),
);

export function usePendingPermissionGrants(environmentId: EnvironmentId) {
  return useAtomValue(pendingGrantsAtom(environmentId));
}

interface PlanDraft {
  /** The plan this edit started from; a different current plan means someone else saved. */
  readonly base: string;
  readonly text: string;
}

/** Kept outside the inspector so closing it, or opening another item, loses no edit. */
export const trackerV2PlanDraftAtom = Atom.family((_key: string) =>
  Atom.make<PlanDraft | null>(null).pipe(Atom.keepAlive),
);

/** One Tracker v2 write: whether it may run, whether it is running, and a toast when it fails. */
export function useTrackerV2Write<Input, A, E>(
  environmentId: EnvironmentId,
  command: AtomCommand<{ readonly environmentId: EnvironmentId; readonly input: Input }, A, E> & {
    readonly permissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
  },
  failureTitle: string,
) {
  const execute = useAtomCommand(command, { reportFailure: false });
  const allowed = useAtomValue(command.permissionAtom(environmentId));
  const [pending, setPending] = useState(false);
  const run = async (input: Input): Promise<boolean> => {
    setPending(true);
    const result = await execute({ environmentId, input });
    setPending(false);
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: failureTitle,
        description: errorText(squashAtomCommandFailure(result)),
      });
    }
    return false;
  };
  return { run, pending, disabled: pending || !allowed };
}
