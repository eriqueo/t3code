import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  decisionDigestUnansweredCount,
  type EnvironmentId,
  isActionableDecisionDigestWait,
  type OrchestrationV2DecisionDigestActiveProject,
  type OrchestrationV2DecisionDigestDecision,
  type OrchestrationV2DecisionDigestProjectAction,
  type OrchestrationV2DecisionDigestProjectActionKind,
  type OrchestrationV2DecisionDigestProjectState,
  type OrchestrationV2DecisionDigestWait,
  type OrchestrationV2DecisionDigestWaitAction,
  type OrchestrationV2DecisionDigestWaitActionKind,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import { T, useGT, Var } from "gt-react";
import { CheckIcon, ChevronDownIcon, ExternalLinkIcon, HistoryIcon } from "lucide-react";
import { Fragment, type MouseEvent, useId, useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { formatMonthDayTime } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { Toggle } from "../ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { MarkdownThreadLink } from "./MarkdownThreadLink";
import { WorkLogRow } from "./WorkLog";

type DecisionDigestItem = Extract<OrchestrationV2TurnItem, { readonly type: "decision_digest" }>;
type Draft = { readonly optionId: string | null; readonly comment: string };
type SubmitAnswer = { key: string; optionId?: string; comment?: string };
type OpenWaitChoice = "done" | "reply" | "acknowledge";
type WaitDraft = { readonly action: OpenWaitChoice | null; readonly comment: string };
type SubmitWaitAction = {
  key: string;
  action: OrchestrationV2DecisionDigestWaitActionKind;
  comment?: string;
};
type ProjectDraft = {
  readonly action: OrchestrationV2DecisionDigestProjectActionKind | null;
  readonly comment: string;
};
type SubmitProjectAction = {
  project: string;
  action: OrchestrationV2DecisionDigestProjectActionKind;
  comment?: string;
};
type ActionableWait = OrchestrationV2DecisionDigestWait & {
  readonly key: string;
  readonly project: string;
};

const NEEDS_CAP = 6;
const EXTERNAL_DUE_SOON_DAYS = 2;
const emptyWaitDraft: WaitDraft = { action: null, comment: "" };
const emptyProjectDraft: ProjectDraft = { action: null, comment: "" };

/** Accept may carry a comment; Reply needs one; Acknowledge submits directly. */
function readyWaitAction(key: string, draft: WaitDraft): SubmitWaitAction | null {
  const comment = draft.comment.trim();
  if (draft.action === "done") return { key, action: "done", ...(comment ? { comment } : {}) };
  if (draft.action === "reply" && comment) return { key, action: "reply", comment };
  if (draft.action === "acknowledge") return { key, action: "acknowledge" };
  return null;
}

function isExternalDueSoon(wait: OrchestrationV2DecisionDigestWait, generatedAt: string): boolean {
  if (wait.severity === "red") return true;
  if (wait.due === undefined) return false;
  const dueMs = Date.parse(`${wait.due.slice(0, 10)}T00:00:00Z`);
  const refPrefix = generatedAt.slice(0, 10);
  const refMs = Date.parse(`${refPrefix}T00:00:00Z`);
  if (!Number.isFinite(dueMs) || !Number.isFinite(refMs)) return false;
  return (dueMs - refMs) / 86_400_000 <= EXTERNAL_DUE_SOON_DAYS;
}

/** Close and Park go as chosen; a note with no other choice steers the project. */
function readyProjectAction(project: string, draft: ProjectDraft): SubmitProjectAction | null {
  const comment = draft.comment.trim();
  if (draft.action === "close" || draft.action === "park") {
    return { project, action: draft.action, ...(comment ? { comment } : {}) };
  }
  if (comment) return { project, action: "steer", comment };
  return null;
}

/** Waits on Eric that the card can act on, first of each key only. */
function actionableWaits(
  waits: ReadonlyArray<OrchestrationV2DecisionDigestWait>,
): ReadonlySet<OrchestrationV2DecisionDigestWait> {
  const keys = new Set<string>();
  const out = new Set<OrchestrationV2DecisionDigestWait>();
  for (const wait of waits) {
    if (!isActionableDecisionDigestWait(wait) || keys.has(wait.key)) continue;
    keys.add(wait.key);
    out.add(wait);
  }
  return out;
}

// Lines can repeat, so each key is the text plus how many times it appeared before.
const keyedByText = <A,>(
  items: ReadonlyArray<A>,
  text: (item: A) => string,
): ReadonlyArray<readonly [string, A]> => {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const value = text(item);
    const count = seen.get(value) ?? 0;
    seen.set(value, count + 1);
    return [`${count}:${value}`, item] as const;
  });
};

const initialDraft = (decision: OrchestrationV2DecisionDigestDecision): Draft => ({
  optionId:
    decision.kind === "choice"
      ? (decision.options.find((option) => option.recommended === true)?.id ?? null)
      : null,
  comment: "",
});

/** A decision is sent once it has what its kind needs: an option, or a written answer. */
function readyAnswer(
  decision: OrchestrationV2DecisionDigestDecision,
  draft: Draft,
): SubmitAnswer | null {
  const comment = draft.comment.trim();
  if (decision.kind === "choice" && draft.optionId !== null) {
    return { key: decision.key, optionId: draft.optionId, ...(comment ? { comment } : {}) };
  }
  if (decision.kind === "question" && comment) return { key: decision.key, comment };
  return null;
}

export function DecisionDigestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: DecisionDigestItem;
}) {
  const { item } = props;
  const gt = useGT();
  if (item.digestStatus === "superseded") {
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        data-digest-status="superseded"
        icon={<HistoryIcon className="size-3.5 text-icon-muted" aria-hidden />}
        label={gt("{title} · replaced by a newer digest", { title: item.digest.title })}
      />
    );
  }
  return <CurrentDecisionDigestCard environmentId={props.environmentId} item={item} />;
}

function CurrentDecisionDigestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: DecisionDigestItem;
}) {
  const { item, environmentId } = props;
  const { digest } = item;
  const gt = useGT();
  const headingId = useId();
  const errorId = useId();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const submitDigest = useOrchestrationCommand(threadEnvironment.submitDecisionDigest, {
    label: "submit decision digest",
  });
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [waitDrafts, setWaitDrafts] = useState<Readonly<Record<string, WaitDraft>>>({});
  const [unackKeys, setUnackKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [projectDrafts, setProjectDrafts] = useState<Readonly<Record<string, ProjectDraft>>>({});
  const [openProjects, setOpenProjects] = useState<ReadonlySet<string>>(() => new Set());
  const [showAllNeeds, setShowAllNeeds] = useState(false);
  const [showAcknowledged, setShowAcknowledged] = useState(false);
  const [showExternalWaits, setShowExternalWaits] = useState(false);
  const [showActiveProjects, setShowActiveProjects] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answers = new Map(item.answers.map((answer) => [answer.key, answer]));
  const waitActions = new Map(item.waitActions.map((action) => [action.key, action]));
  const projectActions = new Map(item.projectActions.map((action) => [action.project, action]));
  const draftOf = (decision: OrchestrationV2DecisionDigestDecision) =>
    drafts[decision.key] ?? initialDraft(decision);
  const setDraft = (decision: OrchestrationV2DecisionDigestDecision, next: Partial<Draft>) =>
    setDrafts((current) => ({
      ...current,
      [decision.key]: { ...(current[decision.key] ?? initialDraft(decision)), ...next },
    }));
  const setWaitDraft = (key: string, next: Partial<WaitDraft>) =>
    setWaitDrafts((current) => ({
      ...current,
      [key]: { ...(current[key] ?? emptyWaitDraft), ...next },
    }));
  const toggleUnack = (key: string) =>
    setUnackKeys((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const setProjectDraft = (project: string, next: ProjectDraft) =>
    setProjectDrafts((current) => ({ ...current, [project]: next }));
  const toggleProject = (project: string) =>
    setOpenProjects((current) => {
      const next = new Set(current);
      if (!next.delete(project)) next.add(project);
      return next;
    });
  const ready = digest.decisions.flatMap((decision) => {
    if (answers.has(decision.key) || decision.kind === "hub") return [];
    const answer = readyAnswer(decision, draftOf(decision));
    return answer === null ? [] : [answer];
  });
  const actionable = actionableWaits(digest.waits);
  const openWaits = [...actionable].filter(
    (wait): wait is ActionableWait =>
      isActionableDecisionDigestWait(wait) && !waitActions.has(wait.key),
  );
  const readyOpenWaits = openWaits.flatMap((wait) => {
    const action = readyWaitAction(wait.key, waitDrafts[wait.key] ?? emptyWaitDraft);
    return action === null ? [] : [action];
  });
  const acknowledgedWaits = digest.acknowledgedWaits ?? [];
  const actionableAcknowledged = actionableWaits(acknowledgedWaits);
  const readyUnacks: Array<SubmitWaitAction> = [...actionableAcknowledged].flatMap((wait) =>
    isActionableDecisionDigestWait(wait) && !waitActions.has(wait.key) && unackKeys.has(wait.key)
      ? [{ key: wait.key, action: "unacknowledge" as const }]
      : [],
  );
  const readyWaits = [...readyOpenWaits, ...readyUnacks];
  const readyProjects = digest.activeProjects.flatMap((project) => {
    if (projectActions.has(project.project)) return [];
    const action = readyProjectAction(
      project.project,
      projectDrafts[project.project] ?? emptyProjectDraft,
    );
    return action === null ? [] : [action];
  });
  const unanswered = decisionDigestUnansweredCount(item);
  // The set keeps the digest's order, so W1 is the first actionable wait.
  const numberedWaits = [...actionable].filter(isActionableDecisionDigestWait);
  // Non-actionable notices on Eric (e.g. overflow:decisions); drop agent waits and keep external waits out of Needs you.
  const ericNoticeWaits = digest.waits.filter(
    (wait) => wait.on === "eric" && !actionable.has(wait),
  );
  const externalWaits = digest.waits.filter((wait) => wait.on === "external");
  const externalDueSoon = externalWaits.filter((wait) =>
    isExternalDueSoon(wait, digest.generatedAt),
  ).length;
  const hasNeeds =
    digest.decisions.length > 0 || numberedWaits.length > 0 || ericNoticeWaits.length > 0;
  const totalNeeds = digest.decisions.length + numberedWaits.length;
  const hiddenNeeds = showAllNeeds ? 0 : Math.max(0, totalNeeds - NEEDS_CAP);
  const visibleDecisions = showAllNeeds ? digest.decisions : digest.decisions.slice(0, NEEDS_CAP);
  const remainingWaitSlots = Math.max(0, NEEDS_CAP - visibleDecisions.length);
  const visibleWaits = showAllNeeds ? numberedWaits : numberedWaits.slice(0, remainingWaitSlots);
  const readyCount = ready.length + readyWaits.length + readyProjects.length;
  const showFooter =
    unanswered > 0 || openWaits.length > 0 || readyWaits.length > 0 || readyProjects.length > 0;
  const everythingReady =
    unanswered + openWaits.length > 0 &&
    ready.length === unanswered &&
    readyOpenWaits.length === openWaits.length;
  const generatedLabel = formatMonthDayTime(digest.generatedAt) || digest.generatedAt;

  const submit = async () => {
    if (readyCount === 0 || submitting) return;
    setSubmitting(true);
    setError(null);
    const result = await submitDigest({
      environmentId,
      input: {
        threadId: item.threadId,
        itemId: item.id,
        answers: ready,
        waitActions: readyWaits,
        projectActions: readyProjects,
      },
    });
    setSubmitting(false);
    if (result._tag === "Success") {
      setDrafts({});
      setWaitDrafts({});
      setUnackKeys(new Set());
      setProjectDrafts({});
      setOpenProjects(new Set());
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : gt("Could not submit your answers."));
  };

  const waitingProjects = digest.activeProjects.filter((p) => p.state === "waiting-on-eric").length;
  const runningProjects = digest.activeProjects.filter((p) => p.state === "running").length;
  const blockedProjects = digest.activeProjects.filter((p) => p.state === "blocked").length;
  const activeSummaryParts: Array<string> = [];
  if (waitingProjects > 0) {
    activeSummaryParts.push(gt("{count} waiting", { count: waitingProjects }));
  }
  if (blockedProjects > 0) {
    activeSummaryParts.push(gt("{count} blocked", { count: blockedProjects }));
  }
  if (runningProjects > 0) {
    activeSummaryParts.push(gt("{count} running", { count: runningProjects }));
  }

  return (
    <section
      data-v2-item-type={item.type}
      data-digest-status="current"
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-4 rounded-xl border border-border/60 bg-card p-4"
    >
      <header className="flex min-w-0 flex-col gap-0.5">
        <h2 id={headingId} className="text-sm font-medium wrap-anywhere text-foreground">
          {digest.title}
        </h2>
        <p className="text-xs text-muted-foreground">
          <Tooltip>
            <TooltipTrigger tabIndex={0} render={<time dateTime={digest.generatedAt} />}>
              {generatedLabel}
            </TooltipTrigger>
            <TooltipPopup>{digest.generatedAt}</TooltipPopup>
          </Tooltip>
        </p>
      </header>

      <section className="flex min-w-0 flex-col gap-3">
        <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {hasNeeds ? <T>Needs you</T> : <T>Nothing waiting on you</T>}
        </h3>
        {visibleDecisions.length > 0 ? (
          <ol className="flex min-w-0 flex-col gap-3">
            {visibleDecisions.map((decision, index) => (
              <DecisionRow
                key={decision.key}
                environmentId={environmentId}
                number={index + 1}
                decision={decision}
                draft={draftOf(decision)}
                answer={answers.get(decision.key)}
                disabled={submitting || !canOperate}
                onChange={(next) => setDraft(decision, next)}
              />
            ))}
          </ol>
        ) : null}
        {visibleWaits.length > 0 ? (
          <ol className="flex min-w-0 flex-col gap-3">
            {visibleWaits.map((wait, index) => (
              <WaitRow
                key={wait.key}
                environmentId={environmentId}
                number={index + 1}
                wait={wait}
                draft={waitDrafts[wait.key] ?? emptyWaitDraft}
                action={waitActions.get(wait.key)}
                disabled={submitting || !canOperate}
                onChange={(next) => setWaitDraft(wait.key, next)}
              />
            ))}
          </ol>
        ) : null}
        {hiddenNeeds > 0 || (showAllNeeds && totalNeeds > NEEDS_CAP) ? (
          <div>
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              aria-expanded={showAllNeeds}
              onClick={() => setShowAllNeeds((current) => !current)}
            >
              {showAllNeeds ? gt("Show fewer") : gt("Show {count} more", { count: hiddenNeeds })}
            </Button>
          </div>
        ) : null}
        {ericNoticeWaits.length > 0 ? (
          <ul className="flex min-w-0 flex-col gap-1 text-sm text-muted-foreground">
            {keyedByText(ericNoticeWaits, (wait) => wait.text).map(([key, wait]) => (
              <li key={key} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                {wait.projectTitle !== undefined ? (
                  <ProjectTitle
                    environmentId={environmentId}
                    title={wait.projectTitle}
                    link={wait.link}
                  />
                ) : null}
                <span className="wrap-anywhere">{wait.text}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {acknowledgedWaits.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5" data-section="acknowledged-waits">
          <button
            type="button"
            aria-expanded={showAcknowledged}
            onClick={() => setShowAcknowledged((current) => !current)}
            className="flex min-w-0 items-center gap-1.5 text-start text-xs text-muted-foreground hover:text-foreground"
          >
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 transition-transform",
                !showAcknowledged && "-rotate-90",
              )}
            />
            <span>
              {gt("{count} acknowledged until due or worse", { count: acknowledgedWaits.length })}
            </span>
            {readyUnacks.length > 0 ? (
              <Badge variant="info" size="sm">
                {gt("{count} staged", { count: readyUnacks.length })}
              </Badge>
            ) : null}
          </button>
          {showAcknowledged ? (
            <ul className="flex min-w-0 flex-col gap-1.5 ps-5 text-sm">
              {keyedByText(acknowledgedWaits, (wait) => wait.key ?? wait.text).map(
                ([rowKey, wait]) => {
                  const canUnack = isActionableDecisionDigestWait(wait);
                  const receipt = canUnack ? waitActions.get(wait.key) : undefined;
                  const staged = canUnack && receipt === undefined && unackKeys.has(wait.key);
                  const untilLabel =
                    wait.acknowledgedUntil !== undefined
                      ? formatMonthDayTime(wait.acknowledgedUntil) || wait.acknowledgedUntil
                      : null;
                  return (
                    <li
                      key={rowKey}
                      data-acknowledged-wait-key={wait.key}
                      className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/40 px-2.5 py-1.5"
                    >
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-muted-foreground">
                        {wait.projectTitle !== undefined ? (
                          <ProjectTitle
                            environmentId={environmentId}
                            title={wait.projectTitle}
                            link={wait.link}
                          />
                        ) : null}
                        <span className="wrap-anywhere text-foreground">{wait.text}</span>
                        {untilLabel !== null ? (
                          <span className="text-xs text-muted-foreground">
                            {gt("Until {when}", { when: untilLabel })}
                          </span>
                        ) : null}
                      </div>
                      {receipt !== undefined ? (
                        <Badge variant="success" size="sm">
                          <CheckIcon aria-hidden />
                          {gt("Sent: Unacknowledged")}
                        </Badge>
                      ) : canUnack ? (
                        <Toggle
                          size="xs"
                          variant="outline"
                          pressed={staged}
                          disabled={submitting || !canOperate}
                          onPressedChange={() => toggleUnack(wait.key)}
                        >
                          {staged ? gt("Unacknowledge staged") : gt("Unacknowledge")}
                        </Toggle>
                      ) : null}
                    </li>
                  );
                },
              )}
            </ul>
          ) : null}
        </section>
      ) : null}

      {digest.moved.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {gt("Moved", {
              $context: "digest heading: work that progressed since the last digest",
            })}
          </h3>
          <ul className="flex min-w-0 list-disc flex-col gap-0.5 ps-5 text-sm text-foreground">
            {keyedByText(digest.moved, (line) => line).map(([key, line]) => (
              <li key={key} className="wrap-anywhere">
                {line}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {externalWaits.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5" data-section="external-waits">
          <button
            type="button"
            aria-expanded={showExternalWaits}
            onClick={() => setShowExternalWaits((current) => !current)}
            className="flex min-w-0 items-center gap-1.5 text-start text-xs text-muted-foreground hover:text-foreground"
          >
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 transition-transform",
                !showExternalWaits && "-rotate-90",
              )}
            />
            <span>
              {externalDueSoon > 0
                ? gt("Waiting on others ({count} · {dueSoon} due soon)", {
                    count: externalWaits.length,
                    dueSoon: externalDueSoon,
                  })
                : gt("Waiting on others ({count})", { count: externalWaits.length })}
            </span>
          </button>
          {showExternalWaits ? (
            <ul className="flex min-w-0 flex-col gap-1 ps-5 text-sm text-muted-foreground">
              {keyedByText(externalWaits, (wait) => wait.key ?? wait.text).map(([key, wait]) => (
                <li key={key} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                  {wait.projectTitle !== undefined ? (
                    <ProjectTitle
                      environmentId={environmentId}
                      title={wait.projectTitle}
                      link={wait.link}
                    />
                  ) : null}
                  <span className="wrap-anywhere">{wait.text}</span>
                  {wait.due !== undefined ? (
                    <Badge
                      variant={isExternalDueSoon(wait, digest.generatedAt) ? "warning" : "outline"}
                      size="sm"
                    >
                      {gt("Due {date}", { date: wait.due })}
                    </Badge>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {digest.activeProjects.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5" data-section="active-projects">
          <button
            type="button"
            aria-expanded={showActiveProjects}
            onClick={() => setShowActiveProjects((current) => !current)}
            className="flex min-w-0 flex-wrap items-center gap-1.5 text-start text-xs text-muted-foreground hover:text-foreground"
          >
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 transition-transform",
                !showActiveProjects && "-rotate-90",
              )}
            />
            <span className="font-medium tracking-wide uppercase">
              {gt("Active projects ({count})", { count: digest.activeProjects.length })}
            </span>
            {activeSummaryParts.length > 0 ? <span>· {activeSummaryParts.join(" · ")}</span> : null}
            {readyProjects.length > 0 ? (
              <Badge variant="info" size="sm">
                {gt("{count} staged", { count: readyProjects.length })}
              </Badge>
            ) : null}
          </button>
          {showActiveProjects ? (
            <table className="w-full border-collapse text-sm">
              <thead className="sr-only">
                <tr>
                  <th>{gt("Project", { $context: "table column" })}</th>
                  <th>{gt("State", { $context: "table column: a project's state" })}</th>
                  <th>
                    {gt("Status", { $context: "table column: a project's one-line summary" })}
                  </th>
                  <th>{gt("Actions", { $context: "table column: act on a project" })}</th>
                </tr>
              </thead>
              <tbody>
                {digest.activeProjects.map((project) => (
                  <ProjectRow
                    key={project.project}
                    environmentId={environmentId}
                    project={project}
                    open={openProjects.has(project.project)}
                    draft={projectDrafts[project.project] ?? emptyProjectDraft}
                    action={projectActions.get(project.project)}
                    disabled={submitting || !canOperate}
                    onToggle={() => toggleProject(project.project)}
                    onChange={(next) => setProjectDraft(project.project, next)}
                  />
                ))}
              </tbody>
            </table>
          ) : null}
        </section>
      ) : null}

      {digest.watching.length > 0 ? (
        <p className="text-xs wrap-anywhere text-muted-foreground">
          <T>
            Watching: <Var>{digest.watching.join(" · ")}</Var>
          </T>
        </p>
      ) : null}

      {showFooter ? (
        <footer className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          {error !== null ? (
            <p id={errorId} role="alert" className="me-auto text-xs text-destructive">
              {error}
            </p>
          ) : null}
          <Button
            type="button"
            size="sm"
            disabled={readyCount === 0 || submitting || !canOperate}
            aria-describedby={error !== null ? errorId : undefined}
            onClick={() => void submit()}
          >
            {readyCount === 0
              ? gt("Submit", { $context: "button: send answers to decisions" })
              : everythingReady
                ? gt("Submit all")
                : readyCount === ready.length
                  ? gt(
                      "{count, plural, one {Submit {count} answer} other {Submit {count} answers}}",
                      { count: ready.length },
                    )
                  : gt("{count, plural, one {Submit {count} item} other {Submit {count} items}}", {
                      count: readyCount,
                      $context: "button: send answers, wait replies and project actions",
                    })}
          </Button>
        </footer>
      ) : null}
    </section>
  );
}

function DecisionRow(props: {
  readonly environmentId: EnvironmentId;
  readonly number: number;
  readonly decision: OrchestrationV2DecisionDigestDecision;
  readonly draft: Draft;
  readonly answer: DecisionDigestItem["answers"][number] | undefined;
  readonly disabled: boolean;
  readonly onChange: (next: Partial<Draft>) => void;
}) {
  const { decision, draft, answer } = props;
  const gt = useGT();
  const commentId = useId();
  const questionId = useId();
  return (
    <li
      data-decision-key={decision.key}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/40 p-3"
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-mono text-xs text-muted-foreground">D{props.number}</span>
        <span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground">
          {decision.title}
        </span>
        {decision.urgency === "blocking" ? (
          <Badge variant="warning" size="sm">
            {gt("Blocking", { $context: "badge: this decision blocks work" })}
          </Badge>
        ) : null}
        <span className="text-xs text-muted-foreground">
          <ProjectTitle
            environmentId={props.environmentId}
            title={decision.projectTitle}
            link={decision.link}
          />
        </span>
      </div>
      <p id={questionId} className="text-sm wrap-anywhere text-muted-foreground">
        {decision.question}
      </p>
      {answer !== undefined ? (
        <div className="flex min-w-0 flex-col gap-0.5 text-sm" data-answered="true">
          <p className="flex min-w-0 items-center gap-1.5 text-foreground">
            <CheckIcon className="size-3.5 shrink-0 text-success-foreground" aria-hidden />
            <span className="wrap-anywhere">
              {answer.label ?? gt("Answered", { $context: "a decision the user already answered" })}
            </span>
          </p>
          {answer.comment !== undefined ? (
            <p className="ps-5 wrap-anywhere text-muted-foreground">{answer.comment}</p>
          ) : null}
        </div>
      ) : decision.kind === "hub" ? (
        decision.url !== undefined ? (
          <div>
            <Button
              variant="outline"
              size="sm"
              render={<a href={decision.url} target="_blank" rel="noopener noreferrer" />}
            >
              <T>Answer on the hub</T>
              <ExternalLinkIcon aria-hidden />
            </Button>
          </div>
        ) : null
      ) : (
        <>
          {decision.kind === "choice" ? (
            <div className="flex min-w-0 flex-col gap-2">
              <RadioGroup
                aria-labelledby={questionId}
                value={draft.optionId}
                onValueChange={(value) => props.onChange({ optionId: value as string })}
                disabled={props.disabled}
              >
                {decision.options.map((option) => (
                  <label
                    key={option.id}
                    className="flex min-w-0 cursor-pointer items-start gap-2 text-sm"
                  >
                    <Radio value={option.id} className="mt-0.5" />
                    <span className="flex min-w-0 flex-col">
                      <span className="wrap-anywhere text-foreground">
                        {option.recommended === true
                          ? gt("{label} (Recommended)", { label: option.label })
                          : option.label}
                      </span>
                      {option.consequence !== undefined ? (
                        <span className="text-xs wrap-anywhere text-muted-foreground">
                          {option.consequence}
                        </span>
                      ) : null}
                    </span>
                  </label>
                ))}
              </RadioGroup>
              {draft.optionId !== null ? (
                <div>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    disabled={props.disabled}
                    onClick={() => props.onChange({ optionId: null })}
                  >
                    <T>Decide later</T>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          <label htmlFor={commentId} className="sr-only">
            {decision.kind === "question" ? gt("Your answer") : gt("Comment (optional)")}
          </label>
          <Textarea
            id={commentId}
            size="sm"
            rows={decision.kind === "question" ? 3 : 2}
            placeholder={
              decision.kind === "question" ? gt("Your answer") : gt("Comment (optional)")
            }
            value={draft.comment}
            disabled={props.disabled}
            onChange={(event) => props.onChange({ comment: event.currentTarget.value })}
          />
        </>
      )}
    </li>
  );
}

function WaitRow(props: {
  readonly environmentId: EnvironmentId;
  readonly number: number;
  readonly wait: ActionableWait;
  readonly draft: WaitDraft;
  readonly action: OrchestrationV2DecisionDigestWaitAction | undefined;
  readonly disabled: boolean;
  readonly onChange: (next: Partial<WaitDraft>) => void;
}) {
  const { wait, draft, action } = props;
  const gt = useGT();
  const textId = useId();
  const commentId = useId();
  const choices: ReadonlyArray<readonly [OpenWaitChoice, string]> = [
    ["done", gt("Accept", { $context: "accept a wait: the work it waited on is done" })],
    ["reply", gt("Reply", { $context: "reply to a wait: needs changes" })],
    ["acknowledge", gt("Acknowledge", { $context: "acknowledge a wait until due or worse" })],
  ];
  const receiptLabel = (kind: OrchestrationV2DecisionDigestWaitActionKind) => {
    switch (kind) {
      case "done":
        return gt("Sent: Accept", { $context: "a wait acceptance sent to the orchestrator" });
      case "reply":
        return gt("Sent: Reply", { $context: "a wait reply sent to the orchestrator" });
      case "acknowledge":
        return gt("Sent: Acknowledged", { $context: "a wait acknowledgement sent to Tracker" });
      case "unacknowledge":
        return gt("Sent: Unacknowledged", { $context: "a wait unacknowledgement sent to Tracker" });
    }
  };
  return (
    <li
      data-wait-key={wait.key}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/40 p-3"
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-mono text-xs text-muted-foreground">W{props.number}</span>
        <span id={textId} className="min-w-0 text-sm font-medium wrap-break-word text-foreground">
          {wait.text}
        </span>
        {wait.due !== undefined ? (
          <Badge variant={wait.severity === "red" ? "warning" : "outline"} size="sm">
            {gt("Due {date}", { date: wait.due })}
          </Badge>
        ) : null}
        {wait.projectTitle !== undefined ? (
          <span className="text-xs text-muted-foreground">
            <ProjectTitle
              environmentId={props.environmentId}
              title={wait.projectTitle}
              link={wait.link}
            />
          </span>
        ) : null}
      </div>
      {action !== undefined ? (
        <div className="flex min-w-0 flex-col gap-0.5 text-sm" data-acted="true">
          <p className="flex min-w-0 items-center gap-1.5 text-foreground">
            <CheckIcon className="size-3.5 shrink-0 text-success-foreground" aria-hidden />
            <span>{receiptLabel(action.action)}</span>
          </p>
          {action.comment !== undefined ? (
            <p className="ps-5 wrap-break-word text-muted-foreground">{action.comment}</p>
          ) : null}
        </div>
      ) : (
        <>
          <RadioGroup
            aria-labelledby={textId}
            className="flex-row flex-wrap"
            value={draft.action}
            onValueChange={(value) => props.onChange({ action: value as OpenWaitChoice })}
            disabled={props.disabled}
          >
            {choices.map(([value, label]) => (
              <label key={value} className="flex cursor-pointer items-center gap-2 text-sm">
                <Radio value={value} />
                <span className="text-foreground">{label}</span>
              </label>
            ))}
          </RadioGroup>
          {draft.action === "done" || draft.action === "reply" ? (
            <>
              <label htmlFor={commentId} className="sr-only">
                {draft.action === "reply" ? gt("Your reply") : gt("Comment (optional)")}
              </label>
              <Textarea
                id={commentId}
                size="sm"
                rows={2}
                placeholder={draft.action === "reply" ? gt("Your reply") : gt("Comment (optional)")}
                value={draft.comment}
                disabled={props.disabled}
                onChange={(event) => props.onChange({ comment: event.currentTarget.value })}
              />
            </>
          ) : null}
        </>
      )}
    </li>
  );
}

function ProjectRow(props: {
  readonly environmentId: EnvironmentId;
  readonly project: OrchestrationV2DecisionDigestActiveProject;
  readonly open: boolean;
  readonly draft: ProjectDraft;
  readonly action: OrchestrationV2DecisionDigestProjectAction | undefined;
  readonly disabled: boolean;
  readonly onToggle: () => void;
  readonly onChange: (next: ProjectDraft) => void;
}) {
  const { project, draft, action } = props;
  const gt = useGT();
  const drawerId = useId();
  const noteId = useId();
  const staged = action === undefined ? readyProjectAction(project.project, draft) : null;
  const actionLabel = (kind: OrchestrationV2DecisionDigestProjectActionKind) => {
    switch (kind) {
      case "steer":
        return gt("Steer", { $context: "send a project a note that steers its work" });
      case "close":
        return gt("Close", { $context: "close a project" });
      case "park":
        return gt("Park", { $context: "pause a project" });
    }
  };
  const canToggle = action === undefined;
  const open = props.open && canToggle;
  const onRowClick = (event: MouseEvent<HTMLTableRowElement>) => {
    if (!canToggle) return;
    // The project link and the chevron act on their own.
    if ((event.target as Element).closest("a, button, input, textarea, label")) return;
    props.onToggle();
  };
  return (
    <Fragment>
      <tr
        data-project={project.project}
        data-open={open ? "true" : undefined}
        className={cn(
          "border-t border-border/40 align-top",
          canToggle && "cursor-pointer transition-colors hover:bg-muted/40",
          open && "bg-muted/30",
        )}
        onClick={onRowClick}
      >
        <td className="w-2/5 py-1.5 ps-1 pe-2 wrap-break-word">
          <ProjectTitle
            environmentId={props.environmentId}
            title={project.title}
            link={project.link}
          />
        </td>
        <td className="py-1.5 pe-2">
          <ProjectStatePill state={project.state} />
        </td>
        <td className="py-1.5 wrap-break-word text-muted-foreground">
          <span>{project.summary}</span>
          {action !== undefined ? (
            <Badge variant="success" size="sm" className="ms-1.5 align-middle">
              <CheckIcon aria-hidden />
              {gt("Sent: {action}", { action: actionLabel(action.action) })}
            </Badge>
          ) : staged !== null ? (
            <Badge variant="info" size="sm" className="ms-1.5 align-middle">
              {gt("{action} staged", {
                action: actionLabel(staged.action),
                $context: "badge: a project action waiting for Submit",
              })}
            </Badge>
          ) : null}
        </td>
        <td className="w-8 py-1 text-end">
          {canToggle ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-expanded={open}
              aria-controls={open ? drawerId : undefined}
              aria-label={gt("Act on {project}", { project: project.title })}
              onClick={props.onToggle}
            >
              <ChevronDownIcon
                aria-hidden
                className={cn("transition-transform", open && "rotate-180")}
              />
            </Button>
          ) : null}
        </td>
      </tr>
      {open ? (
        <tr id={drawerId} data-project-drawer={project.project}>
          <td colSpan={4} className="pb-2 ps-1">
            <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/40 bg-muted/20 p-2">
              <div
                role="group"
                aria-label={gt("Action for {project}", { project: project.title })}
                className="flex flex-wrap gap-1.5"
              >
                {(["steer", "close", "park"] as const).map((kind) => (
                  <Toggle
                    key={kind}
                    size="xs"
                    variant="outline"
                    pressed={draft.action === kind}
                    disabled={props.disabled}
                    onPressedChange={(pressed) =>
                      props.onChange({ ...draft, action: pressed ? kind : null })
                    }
                  >
                    {kind === "steer" ? gt("Steer / Note") : actionLabel(kind)}
                  </Toggle>
                ))}
              </div>
              <label htmlFor={noteId} className="sr-only">
                {gt("Note for {project}", { project: project.title })}
              </label>
              <Textarea
                id={noteId}
                size="sm"
                rows={2}
                placeholder={
                  draft.action === "close" || draft.action === "park"
                    ? gt("Comment (optional)")
                    : gt("Note for the project")
                }
                value={draft.comment}
                disabled={props.disabled}
                onChange={(event) =>
                  props.onChange({ ...draft, comment: event.currentTarget.value })
                }
              />
              <div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={props.disabled || (draft.action === null && draft.comment === "")}
                  onClick={() => props.onChange(emptyProjectDraft)}
                >
                  {gt("Clear", { $context: "button: discard a staged project action" })}
                </Button>
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </Fragment>
  );
}

function ProjectTitle(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly link: string | undefined;
}) {
  const link = props.link === undefined ? null : parseThreadLinkHref(props.link);
  if (link === null) return <span className="wrap-anywhere">{props.title}</span>;
  return (
    <MarkdownThreadLink
      environmentId={props.environmentId}
      link={link}
      label={props.title}
      preferLabel
    />
  );
}

function ProjectStatePill(props: { readonly state: OrchestrationV2DecisionDigestProjectState }) {
  const gt = useGT();
  switch (props.state) {
    case "running":
      return (
        <Badge variant="info" size="sm">
          {gt("Running", { $context: "project state" })}
        </Badge>
      );
    case "waiting-on-eric":
      return (
        <Badge variant="warning" size="sm">
          {gt("Waiting on you")}
        </Badge>
      );
    case "blocked":
      return (
        <Badge variant="error" size="sm">
          {gt("Blocked", { $context: "project state" })}
        </Badge>
      );
    case "pr-watch":
      return (
        <Badge variant="secondary" size="sm">
          {gt("PR watch", { $context: "project state: waiting on a pull request" })}
        </Badge>
      );
    case "hold":
      return (
        <Badge variant="outline" size="sm">
          {gt("On hold", { $context: "project state" })}
        </Badge>
      );
    case "idle":
      return (
        <Badge variant="outline" size="sm">
          {gt("Idle", { $context: "project state" })}
        </Badge>
      );
  }
}
