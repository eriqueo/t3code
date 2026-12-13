import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, CheckIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { DecisionEvidence } from "./DecisionEvidence";
import { leadSentences, plainHeadline } from "./pulseReadability";
import { cardStatusLabel, trackerWhen } from "./tracker.logic";

export interface UnifiedDecisionOption {
  readonly id: string;
  readonly label: string;
  readonly consequence?: string | undefined;
  readonly recommended?: boolean | undefined;
  readonly tone?: "primary" | "neutral" | "danger" | undefined;
}

export interface UnifiedDecisionComment {
  readonly at: string | null;
  readonly text: string;
}

export interface UnifiedDecisionDraft {
  readonly optionId: string | null;
  readonly comment: string;
}

export interface UnifiedImmediateSubmission {
  readonly option?: string | undefined;
  readonly status?: "open" | "approved" | "rejected" | "answered" | null | undefined;
  readonly comment: string;
}

export interface UnifiedDecisionCardProps {
  /** Data attribute value for DOM/test targeting (`data-tracker-card` or `data-decision-key`). */
  readonly cardKey: string;
  readonly badgeLabel?: string | undefined;
  readonly kindLabel?: string | undefined;
  readonly phase?: string | undefined;
  readonly urgency?: "blocking" | "normal" | undefined;
  readonly project?: ReactNode;
  readonly title: string;
  readonly question: string;
  readonly projectId?: string | undefined;
  readonly context?: string | undefined;
  readonly plan?: string | undefined;
  readonly risk?: string | undefined;
  readonly recommend?: string | undefined;
  readonly cardKind: "choice" | "question" | "hub" | "legacy-decision";
  readonly options?: ReadonlyArray<UnifiedDecisionOption> | undefined;
  readonly showStatus?: boolean;
  readonly hubUrl?: string | undefined;
  readonly hubNotice?: string | undefined;
  readonly status: string;
  readonly selectedLabel?: string | undefined;
  readonly decidedAt?: string | null | undefined;
  readonly comments?: ReadonlyArray<UnifiedDecisionComment> | undefined;
  readonly disabled: boolean;
  readonly pending?: boolean | undefined;
  /** Immediate submit mode (Tracker sidebar & Tracker page). */
  readonly mode: "immediate" | "staged";
  readonly onImmediateSubmit?:
    | ((submission: UnifiedImmediateSubmission) => Promise<boolean> | void)
    | undefined;
  /** Staged batch mode (Chat DecisionDigestCard). */
  readonly draft?: UnifiedDecisionDraft | undefined;
  readonly onDraftChange?: ((next: Partial<UnifiedDecisionDraft>) => void) | undefined;
  /** Read-only answer receipt in staged mode. */
  readonly stagedAnswer?:
    | { readonly label?: string | undefined; readonly comment?: string | undefined }
    | undefined;
  readonly compact?: boolean | undefined;
  /** The ID Eric is told to answer, with its kind ("C1 · Decision"), as a badge. */
  readonly idBadge?: string | undefined;
  /**
   * Keep the face short: a one-line plain headline and one or two sentences, with the full
   * wording and background under a collapsed Details.
   */
  readonly brief?: boolean | undefined;
}

function CardField(props: { readonly label: string; readonly text?: string | undefined }) {
  if (!props.text) return null;
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-muted-foreground text-xs uppercase tracking-wide">{props.label}</span>
      <p className="whitespace-pre-wrap text-sm">{props.text}</p>
    </div>
  );
}

/**
 * Single decision-card renderer shared across the Tracker page, the standing orchestrator
 * right sidebar, and chat decision interrupt cards. Supports named options, legacy
 * approve/reject, questions, hub-only cards, and free-text override answers without
 * requiring an option match.
 */
export function UnifiedDecisionCard(props: UnifiedDecisionCardProps) {
  const gt = useGT();
  const resolve = useMessages();
  const questionId = useId();
  const commentId = useId();
  const [localComment, setLocalComment] = useState("");

  const isStaged = props.mode === "staged";
  const comment = isStaged ? (props.draft?.comment ?? "") : localComment;
  const setComment = (value: string) => {
    if (isStaged) {
      props.onDraftChange?.({ comment: value });
    } else {
      setLocalComment(value);
    }
  };

  const options = props.options ?? [];
  const hasOptions = props.cardKind === "choice" && options.length > 0;
  const isQuestion = props.cardKind === "question";
  const isHub = props.cardKind === "hub";
  const isLegacyDecision = props.cardKind === "legacy-decision";
  const decided = isStaged ? props.stagedAnswer !== undefined : props.status !== "open";
  const canComment = isStaged
    ? !decided && !isHub
    : !isHub && (isQuestion || isLegacyDecision || !decided);
  const hasText = comment.trim() !== "";
  const busy = props.disabled || props.pending === true;
  const brief = props.brief === true;
  const heading = brief ? plainHeadline(props.title) : { headline: props.title, shortened: false };
  const body = brief ? leadSentences(props.question) : { lead: props.question, rest: "" };
  const details = [
    heading.shortened ? props.title : "",
    body.rest,
    props.compact || brief ? (props.context ?? "") : "",
  ]
    .map((part) => part.trim())
    .filter((part) => part !== "");

  const submitImmediate = async (
    decision: Omit<UnifiedImmediateSubmission, "comment">,
    includeComment = true,
  ) => {
    if (!props.onImmediateSubmit) return;
    const ok = await props.onImmediateSubmit({
      ...decision,
      comment: includeComment && canComment ? comment : "",
    });
    if (ok !== false) {
      setLocalComment("");
    }
  };

  const placeholder = isQuestion
    ? isStaged
      ? gt`Your answer`
      : gt`Your answer. It goes into the next prompt.`
    : hasOptions
      ? isStaged
        ? gt`Comment (optional)`
        : gt`Comment or custom answer (e.g. 'all')`
      : gt`Comment or instruction (optional). It goes into the next prompt.`;

  const ariaLabel = isStaged
    ? isQuestion
      ? gt`Your answer`
      : gt`Comment (optional)`
    : isQuestion
      ? gt`Answer ${{ title: props.title }}`
      : gt`Comment on ${{ title: props.title }}`;

  return (
    <article
      className={
        props.compact
          ? "flex min-w-0 flex-col gap-2.5 border-t border-border bg-card p-3"
          : "flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4"
      }
      data-tracker-card={props.cardKey}
      data-decision-key={props.cardKey}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {props.idBadge ? (
          <Badge variant="info" size="sm" data-card-id-badge={props.idBadge}>
            {props.idBadge}
          </Badge>
        ) : null}
        {props.badgeLabel ? (
          <span className="font-mono text-muted-foreground">{props.badgeLabel}</span>
        ) : null}
        {props.kindLabel ? (
          <span className="text-muted-foreground capitalize">{props.kindLabel}</span>
        ) : null}
        {props.phase ? <span className="text-muted-foreground">{props.phase}</span> : null}
        {props.urgency === "blocking" ? (
          <Badge variant="warning" size="sm">
            {gt({ context: "badge: this decision blocks work" })`Blocking`}
          </Badge>
        ) : null}
        {props.project ? <span className="text-muted-foreground">{props.project}</span> : null}
        {!isStaged && props.showStatus !== false ? (
          <span className={decided ? "text-success-foreground" : "text-warning-foreground"}>
            {cardStatusLabel({ status: props.status }, resolve)}
            {props.selectedLabel ? ` · ${props.selectedLabel}` : ""}
            {props.decidedAt ? ` · ${trackerWhen(props.decidedAt)}` : ""}
          </span>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <h4
          className={
            brief
              ? "line-clamp-2 font-semibold text-sm wrap-anywhere text-foreground"
              : "font-medium text-sm wrap-anywhere text-foreground"
          }
          data-card-headline="true"
        >
          {heading.headline}
        </h4>
        {body.lead ? (
          <p
            id={questionId}
            className="whitespace-pre-wrap text-sm wrap-anywhere text-muted-foreground"
          >
            {body.lead}
          </p>
        ) : null}
      </div>

      {!decided && !isStaged ? (
        <>
          <DecisionEvidence project={props.projectId} context={props.context} />
          {(props.compact || brief) && details.length > 0 ? (
            <details className="text-xs text-muted-foreground" data-card-details="true">
              <summary className="flex min-h-9 cursor-pointer select-none items-center text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:min-h-6">
                {brief ? <T>Details</T> : <T>Context & background</T>}
              </summary>
              <div className="mt-1.5 flex flex-col gap-1.5">
                {details.map((part) => (
                  <p
                    key={part}
                    className="whitespace-pre-wrap wrap-anywhere leading-relaxed text-muted-foreground"
                  >
                    {part}
                  </p>
                ))}
              </div>
            </details>
          ) : props.compact || brief ? null : (
            <CardField label={gt`Background`} text={props.context} />
          )}
          <CardField
            label={isQuestion || hasOptions ? gt`What your answer changes` : gt`If you approve`}
            text={props.plan}
          />
          <CardField label={gt({ context: "decision card field" })`Risk`} text={props.risk} />
        </>
      ) : null}

      {props.recommend ? (
        <p className="text-sm">
          <span className="text-muted-foreground">
            <T>Recommendation:</T>{" "}
          </span>
          <span className="font-medium">{props.recommend}</span>
        </p>
      ) : null}

      {props.comments && props.comments.length > 0 ? (
        <ul className="flex flex-col gap-1.5 border-border border-l-2 pl-3">
          {props.comments.map((entry) => (
            <li key={`${entry.at ?? ""}\n${entry.text}`} className="text-sm">
              <span className="text-muted-foreground text-xs">
                {entry.at
                  ? gt`You · ${{ at: trackerWhen(entry.at) }}`
                  : gt({ context: "author of a comment" })`You`}
              </span>
              <p className="whitespace-pre-wrap wrap-anywhere">{entry.text}</p>
            </li>
          ))}
        </ul>
      ) : null}

      {isStaged && props.stagedAnswer !== undefined ? (
        <div className="flex min-w-0 flex-col gap-0.5 text-sm" data-answered="true">
          <p className="flex min-w-0 items-center gap-1.5 text-foreground">
            <CheckIcon className="size-3.5 shrink-0 text-success-foreground" aria-hidden />
            <span className="wrap-anywhere">
              {props.stagedAnswer.label ??
                gt({ context: "a decision the user already answered" })`Answered`}
            </span>
          </p>
          {props.stagedAnswer.comment !== undefined ? (
            <p className="ps-5 wrap-anywhere text-muted-foreground">{props.stagedAnswer.comment}</p>
          ) : null}
        </div>
      ) : isHub ? (
        <div className="flex flex-col gap-1">
          {props.hubUrl ? (
            <div>
              <Button
                size="sm"
                variant="outline"
                render={<a href={props.hubUrl} target="_blank" rel="noreferrer" />}
              >
                <ArrowUpRightIcon aria-hidden />
                <T>Answer on the hub</T>
              </Button>
            </div>
          ) : null}
          {props.hubNotice ? (
            <p className="text-muted-foreground text-xs">{props.hubNotice}</p>
          ) : null}
        </div>
      ) : isStaged ? (
        <>
          {hasOptions ? (
            <div className="flex min-w-0 flex-col gap-2">
              <RadioGroup
                aria-labelledby={props.question ? questionId : undefined}
                aria-label={props.question ? undefined : props.title}
                value={props.draft?.optionId ?? null}
                onValueChange={(value) => props.onDraftChange?.({ optionId: value as string })}
                disabled={busy}
              >
                {options.map((option) => {
                  const description = option.recommended
                    ? option.consequence
                      ? gt`Recommended. ${{ consequence: option.consequence }}`
                      : gt`Recommended`
                    : option.consequence;
                  return (
                    <label
                      key={option.id}
                      className="flex min-w-0 cursor-pointer items-start gap-2 text-sm"
                    >
                      <Radio value={option.id} className="mt-0.5" aria-description={description} />
                      <span className="flex min-w-0 flex-col">
                        <span
                          className={
                            option.recommended
                              ? "wrap-anywhere font-semibold italic text-foreground"
                              : "wrap-anywhere text-foreground"
                          }
                        >
                          {option.label}
                          {option.recommended ? (
                            <span className="sr-only"> ({gt`Recommended`})</span>
                          ) : null}
                        </span>
                        {option.consequence !== undefined ? (
                          <span className="text-xs wrap-anywhere text-muted-foreground">
                            {option.consequence}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  );
                })}
              </RadioGroup>
              {props.draft?.optionId !== null && props.draft?.optionId !== undefined ? (
                <div>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    disabled={busy}
                    onClick={() => props.onDraftChange?.({ optionId: null })}
                  >
                    <T>Decide later</T>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          <label htmlFor={commentId} className="sr-only">
            {ariaLabel}
          </label>
          <Textarea
            id={commentId}
            size="sm"
            rows={isQuestion ? 3 : 2}
            maxLength={4000}
            placeholder={placeholder}
            aria-label={ariaLabel}
            value={comment}
            disabled={busy}
            onChange={(event) => setComment(event.currentTarget.value)}
          />
        </>
      ) : (
        <>
          {canComment ? (
            <Textarea
              id={commentId}
              size="sm"
              rows={props.compact ? 2 : 3}
              value={comment}
              maxLength={4000}
              onChange={(event) => setComment(event.target.value)}
              placeholder={placeholder}
              aria-label={ariaLabel}
            />
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {isQuestion ? (
              <Button
                size="sm"
                disabled={busy || !hasText}
                onClick={() => void submitImmediate({ status: null })}
              >
                {decided ? (
                  <T>Add to the Answer</T>
                ) : (
                  <T context="verb: answer the question">Answer</T>
                )}
              </Button>
            ) : decided ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void submitImmediate({ status: "open" })}
                >
                  <T>Reopen</T>
                </Button>
                {isLegacyDecision ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || !hasText}
                    onClick={() => void submitImmediate({ status: null })}
                  >
                    <T>Save Comment</T>
                  </Button>
                ) : null}
              </>
            ) : hasOptions ? (
              <div className="flex w-full flex-col gap-2">
                <div className="flex flex-col gap-1.5">
                  {options.map((option) => {
                    const description = option.recommended
                      ? option.consequence
                        ? gt`Recommended. ${{ consequence: option.consequence }}`
                        : gt`Recommended`
                      : option.consequence;
                    return (
                      <Button
                        key={option.id}
                        size="sm-multiline"
                        variant={option.tone === "danger" ? "destructive-outline" : "outline"}
                        className="w-full justify-start text-left"
                        disabled={busy}
                        aria-description={description}
                        onClick={() => void submitImmediate({ option: option.id })}
                      >
                        <span className="flex flex-col items-start gap-0.5">
                          <span
                            className={option.recommended ? "font-semibold italic" : "font-medium"}
                          >
                            {option.label}
                          </span>
                          {option.consequence ? (
                            <span className="font-normal text-muted-foreground text-xs leading-snug">
                              {option.consequence}
                            </span>
                          ) : null}
                        </span>
                      </Button>
                    );
                  })}
                </div>
                {hasText ? (
                  <div>
                    <Button
                      size="sm"
                      variant="default"
                      disabled={busy}
                      onClick={() => void submitImmediate({ status: "answered" })}
                    >
                      <T>Send Custom Answer</T>
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : (
              <>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void submitImmediate({ status: "approved" })}
                >
                  <T>Approve</T>
                </Button>
                <Button
                  size="sm"
                  variant="destructive-outline"
                  disabled={busy}
                  onClick={() => void submitImmediate({ status: "rejected" })}
                >
                  <T>Reject</T>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || !hasText}
                  onClick={() => void submitImmediate({ status: null })}
                >
                  <T>Comment Only</T>
                </Button>
              </>
            )}
            {props.pending ? (
              <span className="text-muted-foreground text-xs">
                <T>Saving…</T>
              </span>
            ) : null}
          </div>
        </>
      )}
    </article>
  );
}
