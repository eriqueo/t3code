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

type HubState = "checking" | "available" | "unavailable";

/** `checking` only until this environment's server first answers whether it reaches the hub. */
const hubStateAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): HubState => {
    const capabilities = get(serverEnvironment.configValueAtom(environmentId))?.environment
      .capabilities;
    if (capabilities?.trackerV2 !== true) return "unavailable";
    const health = get(trackerV2Environment.health({ environmentId, input: {} }));
    if (AsyncResult.isInitial(health)) return "checking";
    return AsyncResult.isSuccess(health) ? "available" : "unavailable";
  }),
);

const primaryHubStateAtom = Atom.make((get): HubState => {
  const id = get(primaryServerConfigAtom)?.environment.environmentId;
  return id === undefined ? "unavailable" : get(hubStateAtom(id));
});

const primaryAvailableAtom = Atom.make((get): EnvironmentId | null =>
  get(primaryHubStateAtom) === "available"
    ? (get(primaryServerConfigAtom)?.environment.environmentId ?? null)
    : null,
);

/** True while it is not yet known which Tracker the primary environment should show. */
export function useTrackerV2Checking(): boolean {
  return useAtomValue(primaryHubStateAtom) === "checking";
}

/** The primary environment, while its server can reach the hub behind the workspace. */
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

type ThreadWork =
  | { readonly status: "checking" }
  | { readonly status: "unavailable" }
  | { readonly status: "unlinked" }
  | { readonly status: "failed"; readonly error: string }
  | { readonly status: "linked"; readonly workId: string };

/** `unavailable` means the server cannot reach the hub at all; one failed read is `failed`. */
export function resolveThreadWork(
  hubState: HubState,
  list: { readonly items: readonly TrackerV2WorkSummary[] | null; readonly error: string | null },
  threadId: string,
): ThreadWork {
  if (hubState !== "available") return { status: hubState };
  if (list.items === null) {
    return list.error === null ? { status: "checking" } : { status: "failed", error: list.error };
  }
  const work = pickThreadWork(list.items, threadId);
  return work === null ? { status: "unlinked" } : { status: "linked", workId: work.id };
}

export function useThreadTrackerV2Work(threadRef: ScopedThreadRef): ThreadWork {
  const { environmentId, threadId } = threadRef;
  const hubState = useAtomValue(hubStateAtom(environmentId));
  const list = useTrackerV2WorkList(
    environmentId,
    hubState === "available" ? { sessionId: threadId, status: "all" } : null,
  );
  return resolveThreadWork(
    hubState,
    { items: list.data?.items ?? null, error: list.error },
    threadId,
  );
}

/** The session that links a work item to this conversation. */
export function useThreadSession(threadRef: ScopedThreadRef): TrackerV2SessionRef {
  const environment = useAtomValue(
    serverEnvironment.configValueAtom(threadRef.environmentId),
  )?.environment;
  return {
    surface: T3_SURFACE,
    host: environment?.trackerHost ?? environment?.label ?? threadRef.environmentId,
    id: threadRef.threadId,
  };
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

/** One Tracker write: whether it may run, whether it is running, and a toast when it fails. */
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
