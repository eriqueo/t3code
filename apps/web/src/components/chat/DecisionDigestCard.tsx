import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  decisionDigestUnansweredCount,
  type EnvironmentId,
  type OrchestrationV2DecisionDigestDecision,
  type OrchestrationV2DecisionDigestProjectState,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import { T, useGT, Var } from "gt-react";
import { CheckIcon, ExternalLinkIcon, HistoryIcon } from "lucide-react";
import { useId, useState } from "react";

import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { MarkdownThreadLink } from "./MarkdownThreadLink";
import { WorkLogRow } from "./WorkLog";

type DecisionDigestItem = Extract<OrchestrationV2TurnItem, { readonly type: "decision_digest" }>;
type Draft = { readonly optionId: string | null; readonly comment: string };
type SubmitAnswer = { key: string; optionId?: string; comment?: string };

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
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answers = new Map(item.answers.map((answer) => [answer.key, answer]));
  const draftOf = (decision: OrchestrationV2DecisionDigestDecision) =>
    drafts[decision.key] ?? initialDraft(decision);
  const setDraft = (decision: OrchestrationV2DecisionDigestDecision, next: Partial<Draft>) =>
    setDrafts((current) => ({
      ...current,
      [decision.key]: { ...(current[decision.key] ?? initialDraft(decision)), ...next },
    }));
  const ready = digest.decisions.flatMap((decision) => {
    if (answers.has(decision.key) || decision.kind === "hub") return [];
    const answer = readyAnswer(decision, draftOf(decision));
    return answer === null ? [] : [answer];
  });
  const unanswered = decisionDigestUnansweredCount(item);
  const hasNeeds = digest.decisions.length > 0 || digest.waits.length > 0;

  const submit = async () => {
    if (ready.length === 0 || submitting) return;
    setSubmitting(true);
    setError(null);
    const result = await submitDigest({
      environmentId,
      input: { threadId: item.threadId, itemId: item.id, answers: ready },
    });
    setSubmitting(false);
    if (result._tag === "Success") {
      setDrafts({});
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : gt("Could not submit your answers."));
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
        <p className="text-xs text-muted-foreground">{digest.generatedAt}</p>
      </header>

      <section className="flex min-w-0 flex-col gap-3">
        <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {hasNeeds ? <T>Needs you</T> : <T>Nothing waiting on you</T>}
        </h3>
        {digest.decisions.length > 0 ? (
          <ol className="flex min-w-0 flex-col gap-3">
            {digest.decisions.map((decision, index) => (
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
        {digest.waits.length > 0 ? (
          <ul className="flex min-w-0 flex-col gap-1 text-sm text-muted-foreground">
            {keyedByText(digest.waits, (wait) => wait.text).map(([key, wait]) => (
              <li key={key} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                {wait.projectTitle !== undefined ? (
                  <ProjectTitle
                    environmentId={environmentId}
                    title={wait.projectTitle}
                    link={wait.link}
                  />
                ) : null}
                <span className="wrap-anywhere">{wait.text}</span>
                {wait.on !== undefined ? (
                  <Badge variant="outline" size="sm">
                    {wait.on === "eric" ? gt("on you") : gt("on {who}", { who: wait.on })}
                  </Badge>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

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

      {digest.activeProjects.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1.5">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            <T>Active projects</T>
          </h3>
          <table className="w-full border-collapse text-sm">
            <thead className="sr-only">
              <tr>
                <th>{gt("Project", { $context: "table column" })}</th>
                <th>{gt("State", { $context: "table column: a project's state" })}</th>
                <th>{gt("Status", { $context: "table column: a project's one-line summary" })}</th>
              </tr>
            </thead>
            <tbody>
              {digest.activeProjects.map((project) => (
                <tr key={project.project} className="border-t border-border/40 align-top">
                  <td className="max-w-40 py-1.5 pe-2 wrap-anywhere">
                    <ProjectTitle
                      environmentId={environmentId}
                      title={project.title}
                      link={project.link}
                    />
                  </td>
                  <td className="py-1.5 pe-2">
                    <ProjectStatePill state={project.state} />
                  </td>
                  <td className="py-1.5 text-muted-foreground wrap-anywhere">{project.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      {digest.watching.length > 0 ? (
        <p className="text-xs wrap-anywhere text-muted-foreground">
          <T>
            Watching: <Var>{digest.watching.join(" · ")}</Var>
          </T>
        </p>
      ) : null}

      {unanswered > 0 ? (
        <footer className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          {error !== null ? (
            <p id={errorId} role="alert" className="me-auto text-xs text-destructive">
              {error}
            </p>
          ) : null}
          <Button
            type="button"
            size="sm"
            disabled={ready.length === 0 || submitting || !canOperate}
            aria-describedby={error !== null ? errorId : undefined}
            onClick={() => void submit()}
          >
            {ready.length === 0
              ? gt("Submit", { $context: "button: send answers to decisions" })
              : ready.length === unanswered
                ? gt("Submit all")
                : gt(
                    "{count, plural, one {Submit {count} answer} other {Submit {count} answers}}",
                    {
                      count: ready.length,
                    },
                  )}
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

function ProjectTitle(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly link: string | undefined;
}) {
  const link = props.link === undefined ? null : parseThreadLinkHref(props.link);
  if (link === null) return <span className="wrap-anywhere">{props.title}</span>;
  return <MarkdownThreadLink environmentId={props.environmentId} link={link} label={props.title} />;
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
