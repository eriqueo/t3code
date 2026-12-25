import { useAtom, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentQueryAtomFamily,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { createTrackerV2EnvironmentAtoms } from "@t3tools/client-runtime/state/tracker-v2";
import {
  trackerWorkByThread,
  type TrackerV2GrantOperation,
  type TrackerV2GrantsResult,
  type TrackerV2Error,
  ThreadId,
  type EnvironmentId,
  type ScopedThreadRef,
  type TrackerV2SessionRef,
  type TrackerV2WorkListInput,
  type TrackerV2WorkSummary,
} from "@t3tools/contracts";
import { grantOperationError, requestPermissionGrants } from "@t3tools/shared/permissionGrants";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, useMessages } from "gt-react";
import { useState } from "react";

import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { m } from "../i18n/messages";
import { environmentThreadShells } from "./threads";
import { environmentQueryDataAtom, useEnvironmentQuery } from "./query";
import { useAtomCommand } from "./use-atom-command";
import { environmentServerConfigsAtom, primaryServerConfigAtom, serverEnvironment } from "./server";

function errorText(error: unknown): string {
  if (typeof error === "object" && error !== null && "detail" in error) return String(error.detail);
  return error instanceof Error ? error.message : m(msg("The tracker hub did not answer."));
}

export const trackerV2Environment = createTrackerV2EnvironmentAtoms(connectionAtomRuntime);

/** The surface name T3 writes in a work item's `session`. */
const T3_SURFACE = "t3";

type HubState = "checking" | "available" | "unavailable";

/** `checking` only until this environment's server first answers whether it reaches the hub. */
export const hubStateAtom = Atom.family((environmentId: EnvironmentId) =>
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

/** True while it is not yet known whether Tracker is reachable. */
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

/** The plan and every raw event: up to 200 KB a poll, so pass null until one of them is on screen. */
export function useTrackerV2FullWork(environmentId: EnvironmentId, id: string | null) {
  return useEnvironmentQuery(
    id === null
      ? null
      : trackerV2Environment.workDetail({ environmentId, input: { id, log: "full" } }),
    useMessages(),
  );
}

/** Each `limit` is its own query, so the last answer stays up while a longer one loads. */
export function useTrackerV2Panel(environmentId: EnvironmentId, id: string, limit: number) {
  const query = useEnvironmentQuery(
    trackerV2Environment.workPanel({ environmentId, input: { id, limit } }),
    useMessages(),
  );
  const [held, setHeld] = useState(query.data);
  if (query.data !== null && query.data !== held) setHeld(query.data);
  return { ...query, data: query.data ?? held, isLoadingMore: query.data === null && !query.error };
}

/** False once a connected server has said it is too old to serve the work panel. */
export function useTrackerV2PanelSupported(environmentId: EnvironmentId): boolean {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return !config || config.environment.capabilities.trackerV2Panel === true;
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
  return trackerWorkByThread(items).get(threadId) ?? null;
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

const sidebarWorkAtom = Atom.make((get) => {
  const result = new Map<string, { title: string; openAskCount: number }>();
  for (const [environmentId] of get(environmentServerConfigsAtom)) {
    if (get(hubStateAtom(environmentId)) !== "available") continue;
    const data = get(
      environmentQueryDataAtom(
        trackerV2Environment.workList({ environmentId, input: { status: "all" } }),
      ),
    );
    if (!data) continue;
    for (const [id, work] of trackerWorkByThread(data.items)) {
      result.set(scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(id))), {
        title: work.title,
        openAskCount: work.openAskCount,
      });
    }
  }
  return result;
}).pipe(Atom.withEquality(Equal.equals));

export function useSidebarWork() {
  return useAtomValue(sidebarWorkAtom);
}

export function runGrantOperation(input: typeof TrackerV2GrantOperation.Type) {
  return window.desktopBridge?.trackerGrantOperation
    ? window.desktopBridge.trackerGrantOperation(input)
    : requestPermissionGrants(input);
}

const pendingGrants = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:tracker-v2:pending-grants",
  refreshIntervalMs: 5_000,
  staleTimeMs: 5_000,
  idleTtlMs: 0,
  execute: (): Effect.Effect<typeof TrackerV2GrantsResult.Type, TrackerV2Error> =>
    Effect.tryPromise({
      try: () => runGrantOperation("pending"),
      catch: grantOperationError,
    }),
});

export function usePendingPermissionGrants(environmentId: EnvironmentId) {
  return useEnvironmentQuery(pendingGrants({ environmentId, input: {} }), useMessages());
}

interface PlanDraft {
  /** The plan this edit started from; a different current plan means someone else saved. */
  readonly base: string;
  readonly text: string;
}

/** Kept outside the inspector so closing it, or opening another item, loses no edit. */
const trackerV2PlanDraftAtom = Atom.family((_key: string) =>
  Atom.make<PlanDraft | null>(null).pipe(Atom.keepAlive),
);

export function useTrackerV2PlanDraft(environmentId: EnvironmentId, workId: string) {
  return useAtom(trackerV2PlanDraftAtom(`${environmentId}\n${workId}`));
}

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
