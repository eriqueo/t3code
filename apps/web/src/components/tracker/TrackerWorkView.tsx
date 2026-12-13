import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  TrackerAction,
  TrackerWatch,
  TrackerWorkDetail,
} from "@t3tools/contracts";
import { ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  MapIcon,
  TrainFrontIcon,
  ArrowUpRightIcon,
  FileTextIcon,
  MessageSquareIcon,
  PlayIcon,
} from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { type FormEvent, type ReactNode, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { cn, randomUUID } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { errorText, trackerFolderForDisplay } from "~/state/tracker";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";

import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { TrackerDecisions } from "./TrackerDecisions";
import { useTrackerAgentStart, useTrackerModelChoice } from "./useTrackerAgentStart";
import {
  currentPhase,
  decisionCards,
  deriveLoopStage,
  loopStageLabel,
  phaseStatusLabel,
  progressFraction,
  TRACKER_PUBLIC_URL,
  trackerDocUrl,
  trackerSummary,
  resumableThreadId,
  watchStateLabel,
  projectStatus,
  projectUpdate,
  doneDecidingText,
  watchWaitingFor,
  type LoopStage,
  type TrackerTone,
} from "./tracker.logic";

const LOOP_STAGE_CLASS: Record<LoopStage, string> = {
  setup: "bg-muted text-muted-foreground",
  looping: "bg-primary/15 text-primary",
  review: "bg-warning-surface text-warning",
  waiting: "bg-warning-surface text-warning",
  done: "bg-success/15 text-success",
};

const TONE_CLASS: Record<TrackerTone, string> = {
  attention: "text-warning-foreground",
  problem: "text-destructive-foreground",
  quiet: "text-muted-foreground",
  ok: "text-success-foreground",
};

export function TrackerStatusText(props: { label: string; tone: TrackerTone }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs", TONE_CLASS[props.tone])}>
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {props.label}
    </span>
  );
}

/** Phases done out of phases planned. Work without phases renders nothing: it has no percentage. */
export function TrackerProgressBar(props: {
  progress: { done: number; total: number };
  colour: string | null;
}) {
  const gt = useGT();
  const fraction = progressFraction(props.progress);
  if (fraction === null) return null;
  return (
    <div className="flex items-center gap-2">
      <div
        className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={props.progress.total}
        aria-valuenow={props.progress.done}
        aria-label={gt("Phases done")}
      >
        <div
          className="h-full rounded-full bg-primary"
          style={{
            width: `${fraction * 100}%`,
            ...(props.colour ? { backgroundColor: props.colour } : {}),
          }}
        />
      </div>
      <span className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums">
        {props.progress.done}/{props.progress.total}
      </span>
    </div>
  );
}

function Section(props: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 border-border border-b pb-1">
        <h3 className="font-serif text-base">{props.title}</h3>
        {props.aside}
      </div>
      {props.children}
    </section>
  );
}

const watchTime = (iso: string) =>
  new Date(iso).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

function isPullRequest(watch: TrackerWatch) {
  return Boolean(watch.repo && watch.number > 0 && (!watch.kind || watch.kind.startsWith("pr-")));
}

function TrackerWatches(props: { environmentId: EnvironmentId; work: TrackerWorkDetail }) {
  const update = useAtomCommand(serverEnvironment.trackerUpdateWatch, { reportFailure: false });
  const gt = useGT();
  const resolve = useMessages();
  const [pending, setPending] = useState<string | null>(null);

  const cancel = async (watch: TrackerWatch) => {
    const approved = await requestConfirmDialog(
      gt("Stop waiting for {pullRequest}? The agent will not be woken.", {
        pullRequest: isPullRequest(watch)
          ? `${watch.repo}#${watch.number}`
          : (watch.ticket ?? watch.project ?? watch.id),
      }),
      { variant: "destructive" },
    );
    if (approved !== true) return;
    setPending(watch.id);
    const result = await update({
      environmentId: props.environmentId,
      input: { workId: props.work.id, watch: watch.id, action: "cancel" },
    });
    setPending(null);
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt("Not saved"),
        description: errorText(squashAtomCommandFailure(result)),
      });
    }
  };

  return (
    <ul className="flex flex-col gap-3">
      {props.work.watches.map((watch) => (
        <li key={watch.id} className="flex flex-col gap-1.5" data-tracker-watch={watch.id}>
          <details open={isPullRequest(watch) || watch.delivery === "failed"}>
            <summary className="cursor-pointer text-sm">
              {watch.ticketTitle ? (
                <>
                  {watch.ticketTitle}
                  <span className="block text-xs">
                    {watch.ticketOwner
                      ? gt("Assigned to {owner}", { owner: watch.ticketOwner })
                      : null}{" "}
                    {watch.ticket}
                  </span>
                </>
              ) : !isPullRequest(watch) || watch.served ? (
                watchWaitingFor(watch, gt)
              ) : watch.branch ? (
                gt("{pullRequest} to reach {branch}", {
                  pullRequest: `${watch.repo}#${watch.number}`,
                  branch: watch.branch,
                })
              ) : (
                gt("{pullRequest} to merge", { pullRequest: `${watch.repo}#${watch.number}` })
              )}
              <span className="block text-muted-foreground text-xs">
                {!isPullRequest(watch) && !watch.delivery && !watch.snoozedUntil
                  ? gt("Watching")
                  : watchStateLabel(watch, watchTime, resolve)}
              </span>
            </summary>
            {watch.note ? (
              <details className="mt-1 text-sm text-muted-foreground">
                <summary className="cursor-pointer">
                  <T>Technical details</T>
                </summary>
                <p className="break-words">{watch.note}</p>
              </details>
            ) : null}
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={pending !== null}
                onClick={() => void cancel(watch)}
              >
                <T>Cancel</T>
              </Button>
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

function ProjectFiles({ work }: { work: TrackerWorkDetail }) {
  const gt = useGT();
  const files = work.docs.filter((doc) => doc.path !== "plan.md");
  if (!files.length) return null;
  return (
    <details className="border-t border-border pt-2">
      <summary className="cursor-pointer text-sm font-medium">
        {gt("Files")} <span className="text-muted-foreground">({files.length})</span>
      </summary>
      <ul className="mt-2 flex flex-col gap-1">
        {files.map((doc) => (
          <li key={doc.path}>
            <a
              href={trackerDocUrl(TRACKER_PUBLIC_URL, work.id, doc.path)}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2 py-1 text-sm hover:underline"
            >
              <FileTextIcon className="size-4 shrink-0" />
              <span className="min-w-0 break-words">{doc.label}</span>
            </a>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The hub starts the agent in the record's workspace and moves the record to its conversation. */
function LaunchAgentButton(props: { environmentId: EnvironmentId; work: TrackerWorkDetail }) {
  const canStart = useAtomValue(
    serverEnvironment.trackerStartAgent.permissionAtom(props.environmentId),
  );
  const startAgent = useTrackerAgentStart();
  const model = useTrackerModelChoice(props.environmentId);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const gt = useGT();
  const noteId = `tracker-launch-note-${props.work.id}`;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setOpen(false);
    setPending(true);
    void startAgent(props.environmentId, {
      workId: props.work.id,
      key: randomUUID(),
      ...(note.trim() === "" ? {} : { request: note.trim() }),
      ...(model.selection === null ? {} : { model: model.selection }),
    })
      .then((started) => {
        if (started) setNote("");
      })
      .finally(() => setPending(false));
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button size="sm" disabled={pending || !canStart}>
            <PlayIcon />
            {pending ? <T>Starting Agent…</T> : <T>Launch Agent</T>}
          </Button>
        }
      />
      <PopoverPopup align="start" width="md">
        <form className="flex flex-col gap-3" onSubmit={submit}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={noteId}>
              <T>Note for the agent</T>
            </Label>
            <Textarea
              id={noteId}
              rows={3}
              maxLength={2000}
              placeholder={gt("Optional")}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
          {model.picker === null ? null : (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm">
                <T>Model</T>
              </span>
              <div>{model.picker}</div>
            </div>
          )}
          <p className="text-muted-foreground text-xs">
            <T>Your decisions then go to the new conversation.</T>
          </p>
          <div>
            <Button type="submit" size="sm">
              <PlayIcon />
              <T>Start Agent</T>
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
  );
}

// The hub's actions that start their own agent when no conversation owns the record; a
// linked conversation gets every action in its own panel instead.
const START_ACTION_IDS: ReadonlySet<string> = new Set(["update-roadmap", "close-out"]);

function StartActionButtons(props: { environmentId: EnvironmentId; work: TrackerWorkDetail }) {
  const canStart = useAtomValue(
    serverEnvironment.trackerStartAgent.permissionAtom(props.environmentId),
  );
  const startAgent = useTrackerAgentStart();
  const model = useTrackerModelChoice(props.environmentId);
  const [pending, setPending] = useState<string | null>(null);
  const actions = (props.work.actions ?? []).filter((action) => START_ACTION_IDS.has(action.id));

  const start = async (action: TrackerAction) => {
    if (action.confirm !== null) {
      const approved = await requestConfirmDialog(action.confirm, { variant: "destructive" });
      if (approved !== true) return;
    }
    setPending(action.id);
    void startAgent(props.environmentId, {
      workId: props.work.id,
      key: randomUUID(),
      request: action.message,
      ...(model.selection === null ? {} : { model: model.selection }),
    }).finally(() => setPending(null));
  };

  return actions.map((action) => (
    <Button
      key={action.id}
      size="sm"
      variant={action.confirm !== null ? "destructive-outline" : "outline"}
      disabled={pending !== null || !canStart}
      onClick={() => void start(action)}
    >
      {action.id === "close-out" ? <ArchiveIcon /> : <MapIcon />}
      {pending === action.id ? <T>Starting…</T> : action.label}
    </Button>
  ));
}

/** The hub page's Run train: the hub host merges, gates and deploys the waiting items now. */
function RunTrainButton(props: { environmentId: EnvironmentId; repo: string }) {
  const gt = useGT();
  const run = useAtomCommand(serverEnvironment.trackerRunTrain, { reportFailure: false });
  const canRun = useAtomValue(
    serverEnvironment.trackerRunTrain.permissionAtom(props.environmentId),
  );
  const [pending, setPending] = useState(false);
  const start = async () => {
    setPending(true);
    const result = await run({ environmentId: props.environmentId, input: { repo: props.repo } });
    setPending(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: result.value.state === "started" ? "success" : "info",
        title:
          result.value.state === "started"
            ? gt("The {repo} train is starting", { repo: props.repo })
            : result.value.state === "running"
              ? gt("The {repo} train is already running", { repo: props.repo })
              : gt("The {repo} train is already about to start", { repo: props.repo }),
      });
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt("Could not start the train"),
        description: errorText(squashAtomCommandFailure(result)),
      });
    }
  };
  return (
    <Button
      size="sm"
      variant="outline"
      className="mt-1.5"
      disabled={pending || !canRun}
      onClick={() => void start()}
    >
      <TrainFrontIcon />
      {pending ? <T>Starting…</T> : gt("Run {repo} Train", { repo: props.repo })}
    </Button>
  );
}

function LinkedConversation(props: { environmentId: EnvironmentId; work: TrackerWorkDetail }) {
  const navigate = useNavigate();
  const thread = props.work.thread;
  const resumableId = resumableThreadId(props.work);
  const threadRef =
    resumableId === null ? null : scopeThreadRef(props.environmentId, ThreadId.make(resumableId));
  const shell = useThreadShell(threadRef);

  if (thread === null) {
    return (
      <p className="text-muted-foreground text-sm">
        <T>No conversation is linked yet.</T>
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">{shell?.title ?? (thread.title || thread.threadId)}</p>
        <p className="text-muted-foreground text-xs">
          {threadRef !== null && shell === null ? (
            <T>
              Receives your decisions · <Var>{thread.host}</Var> · not found in this environment
            </T>
          ) : (
            <T>
              Receives your decisions · <Var>{thread.host}</Var>
            </T>
          )}
        </p>
      </div>
      {threadRef !== null && shell !== null ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(threadRef),
            })
          }
        >
          <MessageSquareIcon />
          <T>Open Conversation</T>
        </Button>
      ) : null}
    </div>
  );
}

export function TrackerWorkView(props: {
  environmentId: EnvironmentId;
  work: TrackerWorkDetail;
  onDecisionSaved?: (() => void) | undefined;
  domainColour: string | null;
  domainLabel: string | null;
  /** The panel keeps to the roadmap and agent actions; the page adds the conversation and history. */
  density: "panel" | "page";
  actions?: ReactNode;
  /** Buttons that ask the agent to work on this record, shown under the roadmap. */
  agentActions?: ReactNode;
}) {
  const { work } = props;
  const gt = useGT();
  const resolve = useMessages();
  const status = projectStatus(work, resolve);
  const update = projectUpdate(work);
  const fixes = Array.from(
    new Map(
      work.briefs.flatMap((brief) =>
        (brief.fixed ?? []).map((fix) => [JSON.stringify([fix.title, fix.detail]), fix] as const),
      ),
    ),
  ).slice(0, 3);
  const plan = work.docs.find((doc) => doc.path === "plan.md");
  const navigate = useNavigate();
  const phase = currentPhase(work.phases);
  const loopStage = deriveLoopStage(work);
  const [expandedPhases, setExpandedPhases] = useState<Record<string, boolean>>({});
  const togglePhase = (id: string) => setExpandedPhases((prev) => ({ ...prev, [id]: !prev[id] }));
  const { open: openCards, decided: decidedCards } = decisionCards(work.cards);
  // Decisions are answered on the full Tracker page inside T3, not in a browser.
  const openDecisions = () => void navigate({ to: "/tracker", search: { work: work.id } });
  const hubPage = `${TRACKER_PUBLIC_URL}/p/${encodeURIComponent(work.id)}`;

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {props.domainLabel ? (
            <span
              className="font-medium uppercase tracking-wide"
              style={props.domainColour ? { color: props.domainColour } : undefined}
            >
              {props.domainLabel}
            </span>
          ) : null}
          <TrackerStatusText {...status} />
        </div>
        <h2 className={cn("font-serif", props.density === "page" ? "text-2xl" : "text-lg")}>
          {work.title}
        </h2>
        {trackerSummary(work) ? (
          <p data-tracker-summary className="text-sm leading-relaxed break-words">
            {trackerSummary(work)}
          </p>
        ) : null}
        {work.tagline.trim() && work.goal.trim() && work.goal.trim() !== work.tagline.trim() ? (
          <div className="text-sm leading-relaxed break-words" data-tracker-outcome>
            <h3 className="font-medium">{gt("Expected outcome")}</h3>
            <p>{work.goal}</p>
          </div>
        ) : null}
        {update.text ? (
          <div className="grid gap-1 border-l-2 border-border pl-3 text-sm">
            <div className="flex flex-wrap items-baseline gap-2 font-medium">
              {gt("Status")}
              <span className="text-xs text-muted-foreground">{update.date}</span>
            </div>
            <p className="break-words">{update.text}</p>
          </div>
        ) : null}
        {work.waitingOnYou && phase?.wait ? (
          <p className="text-sm text-warning-foreground">{phase.wait}</p>
        ) : null}
        {work.handoff.waiting && props.density === "panel" ? (
          <button
            type="button"
            className="text-sm text-left underline-offset-4 hover:underline"
            onClick={openDecisions}
          >
            {doneDecidingText(work, resolve)}
          </button>
        ) : null}
        {!work.waitingOnYou &&
        !work.handoff.waiting &&
        openCards.length === 0 &&
        decidedCards.length === 0 &&
        work.status === "active" ? (
          <p className="text-sm text-muted-foreground">{gt("No decision pending")}</p>
        ) : null}
        <TrackerProgressBar progress={work.progress} colour={props.domainColour} />
        {work.needsReview ? (
          <TrackerStatusText
            tone="attention"
            label={gt("Record needs review: {reasons}", {
              reasons: work.needsReview.reasons.join("; "),
            })}
          />
        ) : null}
        {work.trains.map((train) => (
          <p
            key={train.repo}
            className="text-muted-foreground text-xs"
            data-tracker-train={train.repo}
          >
            <span className="block">
              {gt("Waiting for the train: {repo} ({waiting} waiting)", {
                repo: train.repo,
                waiting: train.waiting,
              })}
            </span>
            <span className="block break-all font-mono">{train.check}</span>
            <RunTrainButton environmentId={props.environmentId} repo={train.repo} />
          </p>
        ))}
      </header>

      {props.density === "page" ? (
        openCards.length > 0 || decidedCards.length > 0 || work.handoff.waiting ? (
          <Section title={gt("Decisions")}>
            <TrackerDecisions
              environmentId={props.environmentId}
              work={work}
              onDecisionSaved={props.onDecisionSaved}
            />
          </Section>
        ) : null
      ) : openCards.length > 0 || (decidedCards.length > 0 && !work.handoff.waiting) ? (
        <Section title={gt("Waiting on You")}>
          <ul className="flex flex-col gap-1.5 text-sm">
            {openCards.map((card) => (
              <li key={card.id} className="flex items-baseline gap-2">
                <span className="text-warning-foreground">
                  <T>Decide:</T>
                </span>
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left underline-offset-4 hover:underline"
                  onClick={openDecisions}
                >
                  {card.title}
                </button>
              </li>
            ))}
            {openCards.length === 0 ? (
              <li>
                <button
                  type="button"
                  className="text-left underline-offset-4 hover:underline"
                  onClick={openDecisions}
                >
                  <T>Answered, not sent yet: press Done Deciding</T>
                </button>
              </li>
            ) : null}
          </ul>
        </Section>
      ) : null}

      {!work.thread ? <div className="flex flex-wrap gap-2">{props.actions}</div> : null}
      {plan ? (
        <a
          href={trackerDocUrl(TRACKER_PUBLIC_URL, work.id, plan.path)}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-2 self-start text-sm font-medium text-primary hover:underline"
        >
          <MapIcon className="size-4 shrink-0" />
          {plan.label}
          <ArrowUpRightIcon className="size-3.5 shrink-0" />
        </a>
      ) : null}

      {fixes.length ? (
        <Section title={gt("What changed")}>
          {fixes.map(([key, fix]) => (
            <details
              key={key}
              name={"fixes-" + props.density + "-" + work.id}
              open={key === fixes[0]?.[0]}
              className="text-sm break-words py-1"
            >
              <summary className="cursor-pointer font-medium">{fix.title}</summary>
              <p className="mt-1 leading-relaxed">{fix.detail}</p>
            </details>
          ))}
        </Section>
      ) : null}
      {work.phases.length > 0 || props.density === "page" ? (
        <Section
          title={gt("Roadmap")}
          aside={
            <span
              className={cn(
                "inline-flex items-center rounded-full px-2 py-0.5 font-medium text-2xs",
                LOOP_STAGE_CLASS[loopStage],
              )}
            >
              {loopStageLabel(loopStage, resolve)}
            </span>
          }
        >
          {work.phases.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              <T>
                No loop steps yet. Status: <Var>{work.status}</Var>.
              </T>
            </p>
          ) : (
            <ol className="flex flex-col gap-0.5">
              {work.phases.map((item) => {
                const isCurrent = item.id === phase?.id;
                const hasDetails = Boolean(item.check || item.budget || item.detail);
                const isExpanded =
                  expandedPhases[item.id] ?? (props.density === "page" && isCurrent && hasDetails);
                return (
                  <li
                    key={item.id}
                    aria-current={isCurrent ? "step" : undefined}
                    className={cn(
                      "flex flex-col rounded-md px-2 py-1.5 text-sm",
                      isCurrent ? "bg-accent ring-1 ring-primary ring-inset" : "odd:bg-muted/40",
                    )}
                  >
                    <div className="flex min-h-7 items-start gap-2 pt-0.5">
                      {hasDetails ? (
                        <button
                          type="button"
                          onClick={() => togglePhase(item.id)}
                          aria-expanded={isExpanded}
                          aria-label={gt("Toggle step details")}
                          className="-ml-1 mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                        >
                          {isExpanded ? (
                            <ChevronDownIcon className="size-3.5" />
                          ) : (
                            <ChevronRightIcon className="size-3.5" />
                          )}
                        </button>
                      ) : (
                        <span className="size-4 shrink-0" aria-hidden />
                      )}
                      <span className="mt-0.5 w-7 shrink-0 font-mono text-muted-foreground text-xs">
                        {item.status === "done" ? (
                          <CheckIcon
                            className="size-4 text-success-foreground"
                            role="img"
                            aria-label={phaseStatusLabel(item, resolve)}
                          />
                        ) : (
                          item.id
                        )}
                      </span>
                      <button
                        type="button"
                        disabled={!hasDetails}
                        onClick={() => hasDetails && togglePhase(item.id)}
                        className={cn(
                          // Wraps rather than truncates: the loop is read at a glance.
                          "min-w-0 flex-1 text-left text-pretty leading-snug",
                          hasDetails && "cursor-pointer",
                          item.status === "done" && "text-muted-foreground",
                          isCurrent && "font-medium",
                        )}
                      >
                        {item.title}
                      </button>
                      <div className="mt-0.5 flex shrink-0 items-center gap-1.5">
                        {item.gate && props.density === "page" ? (
                          <span
                            className={cn(
                              "rounded px-1.5 py-0.5 font-medium text-3xs uppercase tracking-wide",
                              item.gate === "review"
                                ? "bg-warning-surface text-warning"
                                : "bg-primary/15 text-primary",
                            )}
                          >
                            {item.gate === "review" ? (
                              <T context="loop step gate">Review</T>
                            ) : (
                              <T context="loop step gate">Auto</T>
                            )}
                          </span>
                        ) : null}
                        {isCurrent && loopStage === "looping" ? (
                          <span className="font-medium text-primary text-xs">
                            <T context="roadmap: the phase being worked on">Now</T>
                          </span>
                        ) : null}
                      </div>
                    </div>
                    {/* Long wait instructions wrap below the title row instead of crushing it. */}
                    {item.status === "waiting" ? (
                      <p className="mt-1 ml-11 text-pretty text-warning text-xs leading-snug">
                        {phaseStatusLabel(item, resolve)}
                      </p>
                    ) : null}
                    {isExpanded && hasDetails ? (
                      <div className="mt-1.5 ml-11 flex flex-col gap-1 border-border/60 border-l pl-2.5 text-muted-foreground text-xs">
                        {item.check ? (
                          <p className="text-pretty">
                            <span className="font-medium text-foreground">
                              <T context="loop step check label">Check:</T>{" "}
                            </span>
                            <span className="font-mono">{item.check}</span>
                          </p>
                        ) : null}
                        {item.budget ? (
                          <p className="text-pretty">
                            <span className="font-medium text-foreground">
                              <T context="loop step budget label">Budget:</T>{" "}
                            </span>
                            {item.budget}
                          </p>
                        ) : null}
                        {item.detail ? <p className="text-pretty">{item.detail}</p> : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
          {phase === null && work.phases.length > 0 ? (
            <p className="text-muted-foreground text-sm">
              <T>Every loop step is done.</T>
            </p>
          ) : null}
        </Section>
      ) : null}

      {work.watches.length > 0 ? (
        <Section title={gt("Waiting For")}>
          <TrackerWatches environmentId={props.environmentId} work={work} />
        </Section>
      ) : null}

      <ProjectFiles work={work} />
      {props.agentActions}
      <details className="border-t border-border pt-2">
        <summary className="cursor-pointer text-sm font-medium">{gt("Details")}</summary>
        <div className="mt-2 grid gap-2">
          {/* The id agents, ws and the folder use, so the record can be matched to what they say. */}
          <p className="flex min-w-0 flex-wrap gap-x-2 font-mono text-muted-foreground text-xs">
            <span>{work.id}</span>
            {work.folder ? (
              <span className="min-w-0 break-all">{trackerFolderForDisplay(work.folder)}</span>
            ) : null}
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {work.thread ? props.actions : null}
            <Button
              size="sm"
              variant="ghost"
              render={<a href={`${hubPage}/overview`} target="_blank" rel="noreferrer" />}
            >
              <ArrowUpRightIcon />
              <T>Open on Hub</T>
            </Button>
          </div>
        </div>
      </details>

      {props.density === "page" ? (
        <Section title={gt("Conversation")}>
          <LinkedConversation environmentId={props.environmentId} work={work} />
          <div className="flex flex-wrap gap-2">
            <LaunchAgentButton environmentId={props.environmentId} work={work} />
            {work.thread === null ? (
              <StartActionButtons environmentId={props.environmentId} work={work} />
            ) : null}
          </div>
        </Section>
      ) : null}

      {/* The sidebar judges progress from the roadmap; the run journal lives on the page. */}
      {props.density === "page" && work.briefs.length > 0 ? (
        <Section title={gt("Runs", { $context: "agent run history" })}>
          <ul className="flex flex-col gap-3">
            {work.briefs.slice(0, 8).map((brief) => (
              <li key={brief.id} className="flex flex-col gap-0.5 text-sm">
                <p>
                  {brief.title}
                  <span className="pl-2 font-mono text-muted-foreground text-xs tabular-nums">
                    {brief.date}
                  </span>
                </p>
                <p className="text-muted-foreground">{brief.summary}</p>
                {brief.wrong.map((entry) => (
                  <p key={entry} className="text-destructive-foreground text-xs">
                    <T>
                      Went wrong: <Var>{entry}</Var>
                    </T>
                  </p>
                ))}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}
