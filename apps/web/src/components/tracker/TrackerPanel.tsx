import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  ScopedThreadRef,
  TrackerAction,
  TrackerDomain,
  TrackerPortfolio,
  TrackerWorkDetail,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisIcon,
  FolderPlusIcon,
  LinkIcon,
  PanelTopOpenIcon,
  UnlinkIcon,
} from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { errorText, useTrackerPortfolio, useTrackerWork } from "~/state/tracker";
import { useAtomCommand } from "~/state/use-atom-command";

import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import {
  domainRunState,
  domainRunStatus,
  formatAutomationSummary,
  linkedWorkIdForThread,
  trackerActionRefusal,
  workMatchesQuery,
  workStatus,
} from "./tracker.logic";
import { DomainPulsePanel } from "./DomainPulsePanel";
import { TrackerStatusText, TrackerWorkView } from "./TrackerWorkView";

export function TrackerHubNotice(props: { error: string; stale: boolean }) {
  return (
    <Alert variant="notice">
      <AlertTitle>
        {props.stale ? (
          <T>Showing the last answer from the tracker hub</T>
        ) : (
          <T>Tracker hub not reachable</T>
        )}
      </AlertTitle>
      <AlertDescription className="wrap-anywhere">
        <T>
          <Var>{props.error}</Var> This view retries by itself.
        </T>
      </AlertDescription>
    </Alert>
  );
}

export function domainOf(portfolio: TrackerPortfolio | null, domainId: string | null) {
  const domain = portfolio?.domains.find((entry) => entry.id === domainId) ?? null;
  return { domainLabel: domain?.label ?? domainId, domainColour: domain?.colour ?? null };
}

function LinkThisConversation(props: {
  threadRef: ScopedThreadRef;
  work: TrackerWorkDetail;
  onLinked: () => void;
}) {
  const link = useAtomCommand(serverEnvironment.trackerLinkThread, { reportFailure: false });
  const canLink = useAtomValue(
    serverEnvironment.trackerLinkThread.permissionAtom(props.threadRef.environmentId),
  );
  const gt = useGT();
  const [pending, setPending] = useState(false);
  const current = props.work.thread;

  const submit = async () => {
    setPending(true);
    const result = await link({
      environmentId: props.threadRef.environmentId,
      input: {
        workId: props.work.id,
        threadId: props.threadRef.threadId,
        // The server renames the conversation to the work's title once linked.
        title: props.work.title,
        expectedThreadId: current?.threadId ?? null,
      },
    });
    setPending(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Linked to ${{ title: props.work.title }}`,
      });
      props.onLinked();
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not link this conversation`,
        description: errorText(squashAtomCommandFailure(result)),
      });
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <div>
        <Button size="sm" disabled={pending || !canLink} onClick={() => void submit()}>
          <LinkIcon />
          {pending ? <T>Linking…</T> : <T>Link This Conversation</T>}
        </Button>
      </div>
      {current ? (
        <p className="text-muted-foreground text-xs">
          <T>
            Replaces <Var>{current.title || current.threadId}</Var> on <Var>{current.host}</Var>.
            Your decisions then come to this conversation instead.
          </T>
        </p>
      ) : null}
    </div>
  );
}

/**
 * The way out of a link: this conversation leaves the record, which then has no
 * conversation. Without it, moving onto another record was the only way to stop
 * showing a closed one (datax-v3-map, 2026-11-27).
 */
function UnlinkThisConversation(props: {
  threadRef: ScopedThreadRef;
  work: TrackerWorkDetail;
  onUnlinked: () => void;
}) {
  const unlink = useAtomCommand(serverEnvironment.trackerUnlinkThread, { reportFailure: false });
  const canUnlink = useAtomValue(
    serverEnvironment.trackerUnlinkThread.permissionAtom(props.threadRef.environmentId),
  );
  const gt = useGT();
  const [pending, setPending] = useState(false);

  const submit = async () => {
    setPending(true);
    const result = await unlink({
      environmentId: props.threadRef.environmentId,
      input: { workId: props.work.id, threadId: props.threadRef.threadId },
    });
    setPending(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Unlinked from ${{ title: props.work.title }}`,
      });
      props.onUnlinked();
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not unlink this conversation`,
        description: errorText(squashAtomCommandFailure(result)),
      });
    }
  };

  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending || !canUnlink}
      onClick={() => void submit()}
    >
      <UnlinkIcon />
      {pending ? <T>Unlinking…</T> : <T>Unlink This Conversation</T>}
    </Button>
  );
}

/** Buttons that ask the agent in this conversation to run a project skill on the linked record. */
function AgentActions(props: {
  threadRef: ScopedThreadRef;
  work: TrackerWorkDetail;
  onSend: (text: string) => Promise<void>;
  compact?: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [sending, setSending] = useState<string | null>(null);
  const [triedRefused, setTriedRefused] = useState(false);
  // Read on every render, so the message clears once the hub names this thread the owner.
  const refusal = trackerActionRefusal(props.work, props.threadRef.threadId, resolve);
  // The hub's list (`agent::record_actions`); this pane keeps none of its own.
  const actions = props.work.actions;

  const send = async (action: TrackerAction) => {
    if (refusal !== null) {
      setTriedRefused(true);
      return;
    }
    const label = action.label;
    if (action.confirm !== null) {
      const approved = await requestConfirmDialog(action.confirm, { variant: "destructive" });
      if (approved !== true) return;
    }
    setSending(action.id);
    const result = await props.onSend(action.message).then(
      () => null,
      (error: unknown) => errorText(error),
    );
    setSending(null);
    if (result === null) {
      toastManager.add({
        type: "success",
        title: gt`${{ action: label }} sent to this conversation`,
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not send ${{ action: label }}`,
        description: result,
      });
    }
  };

  return (
    <section className="flex flex-col gap-2">
      <h3
        className={
          props.compact
            ? "font-mono text-muted-foreground text-xs uppercase tracking-wide"
            : "border-border border-b pb-1 font-serif text-base"
        }
      >
        <T>Ask the Agent</T>
      </h3>
      {actions === undefined ? (
        <p className="text-muted-foreground text-xs">
          <T>This tracker hub lists no actions yet. Update the hub to use these buttons.</T>
        </p>
      ) : (
        <div className={props.compact ? "flex flex-col gap-1" : "flex flex-wrap gap-2"}>
          {actions.map((action) => (
            <Button
              key={action.id}
              size={props.compact ? "xs" : "sm"}
              variant={
                action.confirm !== null
                  ? "destructive-outline"
                  : props.compact
                    ? "ghost"
                    : "outline"
              }
              className={props.compact ? "min-h-11 justify-start sm:min-h-8" : undefined}
              disabled={sending !== null}
              onClick={() => void send(action)}
            >
              {sending === action.id ? <T>Sending…</T> : action.label}
            </Button>
          ))}
        </div>
      )}
      {triedRefused && refusal !== null ? (
        <p role="status" className="text-muted-foreground text-xs">
          {refusal}
        </p>
      ) : null}
      {!props.compact && props.work.closeRefusal !== null ? (
        // The hub's own sentence for a standing record, in place of Close Out.
        <p className="text-muted-foreground text-xs">{props.work.closeRefusal}</p>
      ) : null}
    </section>
  );
}

/** Asks this conversation's agent to make it a work item (project-tracker `make-project`). */
function MakeProjectButton(props: { threadId: string; onSend: (text: string) => Promise<void> }) {
  const gt = useGT();
  const [sending, setSending] = useState(false);
  const send = async () => {
    setSending(true);
    const failed = await props
      .onSend(
        `Use project-tracker: sidebar action \`make-project\` from thread \`${props.threadId}\`.`,
      )
      .then(
        () => null,
        (error: unknown) => errorText(error),
      );
    setSending(false);
    toastManager.add(
      failed === null
        ? { type: "success", title: gt`Make This a Project sent to this conversation` }
        : { type: "error", title: gt`Could not send Make This a Project`, description: failed },
    );
  };
  return (
    <div>
      <Button size="sm" variant="outline" disabled={sending} onClick={() => void send()}>
        <FolderPlusIcon />
        {sending ? <T>Sending…</T> : <T>Make This a Project</T>}
      </Button>
    </div>
  );
}

function WorkPicker(props: {
  portfolio: TrackerPortfolio;
  onPick: (workId: string) => void;
  makeProject: ReactNode;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [query, setQuery] = useState("");
  const works = props.portfolio.works.filter(
    (work) => work.status === "active" && workMatchesQuery(work, query),
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="font-serif text-lg">
          <T>This conversation is not linked</T>
        </h2>
        <p className="text-muted-foreground text-sm">
          <T>Pick the work it belongs to. Nothing changes on the hub until you press Link.</T>
        </p>
      </div>
      {props.makeProject}
      <input
        className="h-9 rounded-md border border-input bg-transparent px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:h-8 sm:text-sm"
        placeholder={gt`Filter work by name`}
        aria-label={gt`Filter work by name`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <ul className="flex flex-col">
        {works.map((work) => (
          <li key={work.id}>
            <button
              type="button"
              className="flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none sm:min-h-9"
              onClick={() => props.onPick(work.id)}
            >
              <span className="min-w-0 flex-1 py-2 wrap-anywhere">
                <span className="block font-medium">{work.title}</span>
                {work.title !== work.id ? (
                  <span className="block text-xs text-muted-foreground break-all">{work.id}</span>
                ) : null}
                {work.goal.trim() && work.goal.trim() !== work.title.trim() ? (
                  <span className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                    {work.goal}
                  </span>
                ) : null}
              </span>
              <TrackerStatusText {...workStatus(work, resolve)} />
            </button>
          </li>
        ))}
        {works.length === 0 ? (
          <li className="px-2 py-3 text-muted-foreground text-sm">
            <T>No active work matches.</T>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

function DomainStatusStrip(props: {
  portfolio: TrackerPortfolio;
  activeDomainId: string | null;
  defaultExpanded: boolean;
  onSelectDomain: (domain: TrackerDomain) => void;
}) {
  const resolve = useMessages();
  const gt = useGT();
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null);
  const expanded = expandedOverride ?? props.defaultExpanded;
  const automation = props.portfolio.automation ?? null;
  const automationStatus = automation ? formatAutomationSummary(automation, resolve) : null;

  if (props.portfolio.domains.length === 0 && automationStatus === null) return null;

  return (
    <section
      className="flex flex-col gap-2 rounded-lg border border-border bg-card/60 p-2.5"
      aria-label={gt`Domain status`}
      data-tracker-domain-strip
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-sm font-mono text-muted-foreground text-xs uppercase tracking-wide hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          aria-expanded={expanded}
          onClick={() => setExpandedOverride(!expanded)}
        >
          {expanded ? (
            <ChevronDownIcon className="size-3.5" aria-hidden />
          ) : (
            <ChevronRightIcon className="size-3.5" aria-hidden />
          )}
          <T>Domains</T>
        </button>
        {automationStatus ? (
          <TrackerStatusText label={automationStatus.label} tone={automationStatus.tone} />
        ) : null}
      </div>
      {expanded ? (
        <ul className="flex flex-col gap-1">
          {props.portfolio.domains.map((domain) => {
            const runState = domainRunState(domain, automation?.enabled);
            const status = domainRunStatus(runState, resolve);
            const selected = props.activeDomainId === domain.id;
            return (
              <li key={domain.id}>
                <button
                  type="button"
                  data-tracker-domain-row={domain.id}
                  className={cn(
                    "flex min-h-9 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none sm:min-h-8",
                    selected && "bg-accent",
                  )}
                  onClick={() => props.onSelectDomain(domain)}
                >
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-full bg-muted-foreground"
                    style={domain.colour ? { backgroundColor: domain.colour } : undefined}
                  />
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {domain.label}
                  </span>
                  <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                    {domain.count}
                  </span>
                  {domain.needYou > 0 ? (
                    <span className="shrink-0 font-mono text-warning-foreground tabular-nums">
                      {gt`${{ count: domain.needYou }} waiting`}
                    </span>
                  ) : null}
                  <TrackerStatusText label={status.label} tone={status.tone} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {props.portfolio.domains.map((domain) => {
            const runState = domainRunState(domain, automation?.enabled);
            const status = domainRunStatus(runState, resolve);
            const selected = props.activeDomainId === domain.id;
            return (
              <button
                key={domain.id}
                type="button"
                data-tracker-domain-chip={domain.id}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                  selected && "border-primary bg-accent",
                )}
                onClick={() => props.onSelectDomain(domain)}
              >
                <span
                  aria-hidden
                  className="size-1.5 shrink-0 rounded-full bg-muted-foreground"
                  style={domain.colour ? { backgroundColor: domain.colour } : undefined}
                />
                <span className="font-medium text-foreground">{domain.label}</span>
                <span className="text-muted-foreground">{status.label}</span>
                {domain.needYou > 0 ? (
                  <span className="font-mono text-warning-foreground tabular-nums">
                    · {domain.needYou}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function TrackerPanel(props: {
  threadRef: ScopedThreadRef;
  /** Sends a message into this conversation, queued behind a running turn; absent before the thread starts. */
  onSendToConversation: ((text: string) => Promise<void>) | undefined;
}) {
  const { threadRef } = props;
  const environmentId = threadRef.environmentId;
  const navigate = useNavigate();
  const gt = useGT();
  const resolve = useMessages();
  const portfolio = useTrackerPortfolio(environmentId);
  const hubLinkedId = linkedWorkIdForThread(portfolio.value, threadRef.threadId);
  // The hub's link list refreshes on its own timer; hold a fresh link until it agrees.
  const [justLinkedId, setJustLinkedId] = useState<string | null>(null);
  // Likewise an unlink, until the hub's next poll no longer lists the link.
  const [justUnlinkedId, setJustUnlinkedId] = useState<string | null>(null);
  const [browsingId, setBrowsingId] = useState<string | null>(null);
  const linkedId = (hubLinkedId === justUnlinkedId ? null : hubLinkedId) ?? justLinkedId;
  const shownId = browsingId ?? linkedId;
  const work = useTrackerWork(environmentId, shownId);
  const error = portfolio.error ?? work.error;
  const currentWork = work.value && work.value.id === shownId ? work.value : null;
  const orchestratedDomain =
    currentWork !== null
      ? (portfolio.value?.domains.find(
          (entry) =>
            entry.orchestratorRecord === currentWork.id &&
            (entry.orchestration === "orchestrated" || entry.orchestration === undefined),
        ) ?? null)
      : null;
  const activeDomainId = orchestratedDomain?.id ?? currentWork?.domain ?? null;
  const selectDomain = (domain: TrackerDomain) => {
    if (domain.orchestratorRecord) {
      setBrowsingId(domain.orchestratorRecord === linkedId ? null : domain.orchestratorRecord);
      return;
    }
    void navigate({ to: "/tracker", search: { domain: domain.id } });
  };

  const workAgentActions =
    work.value && work.value.id === shownId && props.onSendToConversation ? (
      <AgentActions
        key={work.value.id}
        threadRef={threadRef}
        work={work.value}
        onSend={props.onSendToConversation}
      />
    ) : null;

  const workActions =
    work.value && work.value.id === shownId ? (
      <>
        {linkedId === null ? (
          <LinkThisConversation
            threadRef={threadRef}
            work={work.value}
            onLinked={() => {
              setJustUnlinkedId(null);
              setJustLinkedId(shownId);
            }}
          />
        ) : work.value.thread?.threadId === threadRef.threadId ? (
          <UnlinkThisConversation
            threadRef={threadRef}
            work={work.value}
            onUnlinked={() => {
              setJustLinkedId(null);
              setJustUnlinkedId(linkedId);
              setBrowsingId(null);
            }}
          />
        ) : null}
        <Button
          size="sm"
          variant="outline"
          onClick={() => void navigate({ to: "/tracker", search: { work: shownId } })}
        >
          <PanelTopOpenIcon />
          <T>Open Tracker</T>
        </Button>
      </>
    ) : null;

  return (
    <div className="scrollbar-gutter-both h-full min-h-0 min-w-0 overflow-y-auto">
      <div className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-4 p-4">
        {error ? (
          <TrackerHubNotice error={error} stale={portfolio.value !== null || work.value !== null} />
        ) : null}
        {portfolio.value ? (
          <DomainStatusStrip
            portfolio={portfolio.value}
            activeDomainId={activeDomainId}
            defaultExpanded={shownId === null}
            onSelectDomain={selectDomain}
          />
        ) : null}
        {shownId === null ? (
          portfolio.value ? (
            <WorkPicker
              portfolio={portfolio.value}
              onPick={setBrowsingId}
              makeProject={
                props.onSendToConversation ? (
                  <MakeProjectButton
                    threadId={threadRef.threadId}
                    onSend={props.onSendToConversation}
                  />
                ) : null
              }
            />
          ) : portfolio.loading ? (
            <Skeleton className="h-40 w-full" />
          ) : null
        ) : work.value && work.value.id === shownId ? (
          <>
            {browsingId !== null ? (
              <div>
                <Button size="sm" variant="ghost" onClick={() => setBrowsingId(null)}>
                  <ArrowLeftIcon />
                  {linkedId !== null ? <T>Back to linked work</T> : <T>All Work</T>}
                </Button>
              </div>
            ) : null}
            {orchestratedDomain !== null ? (
              <DomainPulsePanel
                key={orchestratedDomain.id}
                environmentId={environmentId}
                threadId={threadRef.threadId}
                domainId={orchestratedDomain.id}
                domainLabel={orchestratedDomain.label}
                domainColour={orchestratedDomain.colour}
                standingReason={
                  portfolio.value?.works.find((entry) => entry.id === work.value?.id)?.standing ===
                  true
                    ? (work.value.closeRefusal ??
                      gt`This orchestrator is standing and cannot be closed.`)
                    : null
                }
                onSendToConversation={
                  props.onSendToConversation !== undefined &&
                  trackerActionRefusal(work.value, threadRef.threadId, resolve) === null
                    ? props.onSendToConversation
                    : undefined
                }
                headerMenu={
                  <Popover>
                    <PopoverTrigger
                      render={
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          aria-label={gt`Orchestrator actions`}
                          data-domain-actions-trigger="true"
                        />
                      }
                    >
                      <EllipsisIcon className="size-3.5" aria-hidden />
                      <T>Actions</T>
                    </PopoverTrigger>
                    <PopoverPopup align="end" width="sm" padding="compact">
                      <div className="flex flex-col gap-3">
                        {props.onSendToConversation ? (
                          <AgentActions
                            key={work.value.id}
                            threadRef={threadRef}
                            work={work.value}
                            onSend={props.onSendToConversation}
                            compact
                          />
                        ) : null}
                        <div className="flex flex-col gap-1.5 border-t border-border pt-2">
                          {linkedId === null ? (
                            <LinkThisConversation
                              threadRef={threadRef}
                              work={work.value}
                              onLinked={() => {
                                setJustUnlinkedId(null);
                                setJustLinkedId(shownId);
                              }}
                            />
                          ) : work.value.thread?.threadId === threadRef.threadId ? (
                            <UnlinkThisConversation
                              threadRef={threadRef}
                              work={work.value}
                              onUnlinked={() => {
                                setJustLinkedId(null);
                                setJustUnlinkedId(linkedId);
                                setBrowsingId(null);
                              }}
                            />
                          ) : null}
                        </div>
                      </div>
                    </PopoverPopup>
                  </Popover>
                }
              />
            ) : (
              <TrackerWorkView
                environmentId={environmentId}
                work={work.value}
                density="panel"
                {...domainOf(portfolio.value, work.value.domain)}
                agentActions={workAgentActions}
                actions={workActions}
              />
            )}
          </>
        ) : work.loading ? (
          <Skeleton className="h-64 w-full" />
        ) : null}
      </div>
    </div>
  );
}
