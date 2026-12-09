import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  isDomainPulseDecisionDigest,
  isEmptyAmbientDecisionDigest,
} from "@t3tools/client-runtime/user-message";
import {
  AuthOrchestrationOperateScope,
  decisionDigestUnansweredCount,
  type EnvironmentId,
  isActionableDecisionDigestWait,
  type OrchestrationV2DecisionDigestDecision,
  type OrchestrationV2DecisionDigestWait,
  type OrchestrationV2DecisionDigestWaitAction,
  type OrchestrationV2DecisionDigestWaitActionKind,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { formatMonthDayTime } from "../../timestampFormat";
import { withTrackerEricProxy } from "../tracker/trackerEricProxy";
import { UnifiedDecisionCard, type UnifiedDecisionDraft } from "../tracker/UnifiedDecisionCard";
import { UnifiedProjectTitle } from "../tracker/UnifiedProjectTitle";
import { WaitActionBody } from "../tracker/WaitActionBody";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { Toggle } from "../ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

type DecisionDigestItem = Extract<OrchestrationV2TurnItem, { readonly type: "decision_digest" }>;
type SubmitAnswer = { key: string; optionId?: string; comment?: string };
type OpenWaitChoice = "done" | "reply" | "acknowledge";
type WaitDraft = { readonly action: OpenWaitChoice | null; readonly comment: string };
type SubmitWaitAction = {
  key: string;
  action: OrchestrationV2DecisionDigestWaitActionKind;
  comment?: string;
};
type ActionableWait = OrchestrationV2DecisionDigestWait & {
  readonly key: string;
  readonly project: string;
};

const NEEDS_CAP = 6;
const emptyWaitDraft: WaitDraft = { action: null, comment: "" };

/** Accept may carry a comment; Reply needs one; Acknowledge submits directly. */
function readyWaitAction(key: string, draft: WaitDraft): SubmitWaitAction | null {
  const comment = draft.comment.trim();
  if (draft.action === "done") return { key, action: "done", ...(comment ? { comment } : {}) };
  if (draft.action === "reply" && comment) return { key, action: "reply", comment };
  if (draft.action === "acknowledge") return { key, action: "acknowledge" };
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

const initialDraft = (): UnifiedDecisionDraft => ({
  optionId: null,
  comment: "",
});

/**
 * A decision is ready once it has a chosen option OR a written free-text override answer.
 */
function readyAnswer(
  decision: OrchestrationV2DecisionDigestDecision,
  draft: UnifiedDecisionDraft,
): SubmitAnswer | null {
  const comment = draft.comment.trim();
  if (decision.kind === "choice") {
    if (draft.optionId !== null) {
      return { key: decision.key, optionId: draft.optionId, ...(comment ? { comment } : {}) };
    }
    if (comment) {
      return { key: decision.key, comment };
    }
    return null;
  }
  if (decision.kind === "question" && comment) return { key: decision.key, comment };
  return null;
}

/**
 * Chat timeline decision interrupt card. Superseded digests and empty ambient-only digests
 * render nothing (ambient domain status lives in the Tracker right sidebar).
 */
export function DecisionDigestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: DecisionDigestItem;
}) {
  const { item } = props;
  if (
    item.digestStatus === "superseded" ||
    isDomainPulseDecisionDigest(item) ||
    isEmptyAmbientDecisionDigest(item)
  ) {
    return null;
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
  const [drafts, setDrafts] = useState<Readonly<Record<string, UnifiedDecisionDraft>>>({});
  const [waitDrafts, setWaitDrafts] = useState<Readonly<Record<string, WaitDraft>>>({});
  const [unackKeys, setUnackKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [showAllNeeds, setShowAllNeeds] = useState(false);
  const [showAcknowledged, setShowAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const answers = new Map(item.answers.map((answer) => [answer.key, answer]));
  const waitActions = new Map(item.waitActions.map((action) => [action.key, action]));

  const draftOf = (decision: OrchestrationV2DecisionDigestDecision) =>
    drafts[decision.key] ?? initialDraft();
  const setDraft = (
    decision: OrchestrationV2DecisionDigestDecision,
    next: Partial<UnifiedDecisionDraft>,
  ) =>
    setDrafts((current) => ({
      ...current,
      [decision.key]: { ...(current[decision.key] ?? initialDraft()), ...next },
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
  const unanswered = decisionDigestUnansweredCount(item);
  const numberedWaits = [...actionable].filter(isActionableDecisionDigestWait);
  const ericNoticeWaits = digest.waits.filter(
    (wait) => wait.on === "eric" && !actionable.has(wait),
  );
  const hasNeeds =
    digest.decisions.length > 0 || numberedWaits.length > 0 || ericNoticeWaits.length > 0;
  const totalNeeds = digest.decisions.length + numberedWaits.length;
  const hiddenNeeds = showAllNeeds ? 0 : Math.max(0, totalNeeds - NEEDS_CAP);
  const visibleDecisions = showAllNeeds ? digest.decisions : digest.decisions.slice(0, NEEDS_CAP);
  const remainingWaitSlots = Math.max(0, NEEDS_CAP - visibleDecisions.length);
  const visibleWaits = showAllNeeds ? numberedWaits : numberedWaits.slice(0, remainingWaitSlots);
  const readyCount = ready.length + readyWaits.length;
  const showFooter = unanswered > 0 || openWaits.length > 0 || readyWaits.length > 0;
  const everythingReady =
    unanswered + openWaits.length > 0 &&
    ready.length === unanswered &&
    readyOpenWaits.length === openWaits.length;
  const generatedLabel = formatMonthDayTime(digest.generatedAt) || digest.generatedAt;

  const submit = async () => {
    if (readyCount === 0 || !canOperate || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    const input = {
      threadId: item.threadId,
      itemId: item.id,
      answers: ready,
      waitActions: readyWaits,
      projectActions: [],
    };
    const showSubmitError = (failure: unknown) =>
      setError(failure instanceof Error ? failure.message : gt("Could not submit your answers."));
    try {
      const saved = await withTrackerEricProxy((proxy) => proxy.submitDigest(item, input), {
        environmentId,
      });
      const result = await submitDigest({
        environmentId,
        input: saved === true ? { ...input, trackerWrite: "client-confirmed" } : input,
      });
      if (result._tag === "Success") {
        setDrafts({});
        setWaitDrafts({});
        setUnackKeys(new Set());
      } else if (!isAtomCommandInterrupted(result)) {
        showSubmitError(squashAtomCommandFailure(result));
      }
    } catch (failure) {
      showSubmitError(failure);
    }
    inFlight.current = false;
    setSubmitting(false);
  };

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
            {visibleDecisions.map((decision, index) => {
              const answer = answers.get(decision.key);
              return (
                <li key={decision.key} className="list-none">
                  <UnifiedDecisionCard
                    cardKey={decision.key}
                    badgeLabel={`D${index + 1}`}
                    urgency={decision.urgency}
                    project={
                      <UnifiedProjectTitle
                        environmentId={environmentId}
                        title={decision.projectTitle}
                        link={decision.link}
                      />
                    }
                    title={decision.title}
                    question={decision.question}
                    cardKind={decision.kind}
                    options={decision.options}
                    hubUrl={decision.url}
                    status={answer ? "answered" : "open"}
                    disabled={submitting || !canOperate}
                    mode="staged"
                    draft={draftOf(decision)}
                    onDraftChange={(next) => setDraft(decision, next)}
                    stagedAnswer={answer}
                    compact
                  />
                </li>
              );
            })}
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
                  <UnifiedProjectTitle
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
                          <UnifiedProjectTitle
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
        {wait.where !== undefined ? (
          <Badge variant="outline" size="sm">
            {wait.where}
          </Badge>
        ) : null}
        {wait.due !== undefined ? (
          <Badge variant={wait.severity === "red" ? "warning" : "outline"} size="sm">
            {gt("Due {date}", { date: wait.due })}
          </Badge>
        ) : null}
        {wait.projectTitle !== undefined ? (
          <span className="text-xs text-muted-foreground">
            <UnifiedProjectTitle
              environmentId={props.environmentId}
              title={wait.projectTitle}
              link={wait.link}
            />
          </span>
        ) : null}
      </div>
      <WaitActionBody
        action={wait.action}
        phase={wait.phase}
        hubUrl={wait.url}
        groupName="digest-wait-drilldown"
      />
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
