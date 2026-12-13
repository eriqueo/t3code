import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  trackerCardSeen,
  type EnvironmentId,
  type TrackerCard,
  type TrackerWorkDetail,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { serverEnvironment } from "~/state/server";
import { errorText } from "~/state/tracker";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { decisionCards, doneDecidingText, TRACKER_PUBLIC_URL } from "./tracker.logic";
import { withTrackerEricProxy } from "./trackerEricProxy";
import { UnifiedDecisionCard, type UnifiedImmediateSubmission } from "./UnifiedDecisionCard";

/** One card, answered here through the shared decision-card renderer. Bulk/review cards link to the hub. */
function ProjectDecisionCard(props: {
  environmentId: EnvironmentId;
  work: TrackerWorkDetail;
  card: TrackerCard;
  canWrite: boolean;
  compact?: boolean | undefined;
  onDecisionSaved?: (() => void) | undefined;
}) {
  const { card } = props;
  const answer = useAtomCommand(serverEnvironment.trackerAnswerCard, { reportFailure: false });
  const gt = useGT();
  const [pending, setPending] = useState(false);

  const cardKind = !card.answerable
    ? ("hub" as const)
    : card.options !== undefined && card.options.length > 0
      ? ("choice" as const)
      : card.kind === "question"
        ? ("question" as const)
        : ("legacy-decision" as const);

  const save = async (submission: UnifiedImmediateSubmission): Promise<boolean> => {
    const input = {
      workId: props.work.id,
      card: trackerCardSeen(card),
      comment: submission.comment,
      ...(submission.status === undefined ? {} : { status: submission.status }),
      ...(submission.option === undefined ? {} : { option: submission.option }),
    };
    const showError = (error: unknown) =>
      toastManager.add({
        type: "error",
        title: gt`Your answer was not saved`,
        description: errorText(error),
      });
    try {
      const saved = await withTrackerEricProxy((proxy) => proxy.answerCard(input), {
        environmentId: props.environmentId,
      });
      if (saved === true) {
        props.onDecisionSaved?.();
        return true;
      }
      const result = await answer({ environmentId: props.environmentId, input });
      if (result._tag === "Success") {
        props.onDecisionSaved?.();
        return true;
      }
      if (!isAtomCommandInterrupted(result)) showError(squashAtomCommandFailure(result));
      return false;
    } catch (error) {
      showError(error);
      return false;
    }
  };

  const submit = (submission: UnifiedImmediateSubmission) => {
    setPending(true);
    return save(submission).finally(() => setPending(false));
  };

  return (
    <UnifiedDecisionCard
      cardKey={card.id}
      badgeLabel={card.id}
      kindLabel={card.kind}
      phase={card.phase || undefined}
      title={card.title}
      question={card.ask}
      projectId={props.work.id}
      context={card.context || undefined}
      plan={card.plan || undefined}
      risk={card.risk || undefined}
      recommend={card.recommend || undefined}
      cardKind={cardKind}
      options={card.options?.map((option) => ({
        id: option.value,
        label: option.label,
        consequence: option.consequence,
        recommended: option.recommended,
        tone: option.tone,
      }))}
      hubUrl={`${TRACKER_PUBLIC_URL}/p/${encodeURIComponent(props.work.id)}/decisions?card=${encodeURIComponent(card.id)}`}
      hubNotice={gt`This card has its own review form, which only the hub draws.`}
      status={card.status}
      selectedLabel={card.selectedLabel}
      decidedAt={card.decidedAt}
      comments={card.comments}
      disabled={!props.canWrite}
      pending={pending}
      mode="immediate"
      onImmediateSubmit={submit}
      compact={props.compact}
    />
  );
}

/** "Done deciding": the hub queues the saved answers for the linked conversation. */
function DoneDeciding(props: {
  environmentId: EnvironmentId;
  work: TrackerWorkDetail;
  canWrite: boolean;
}) {
  const done = useAtomCommand(serverEnvironment.trackerDoneDeciding, { reportFailure: false });
  const gt = useGT();
  const resolve = useMessages();
  const [pending, setPending] = useState(false);
  const { handoff } = props.work;

  const submit = async () => {
    setPending(true);
    const result = await done({
      environmentId: props.environmentId,
      input: { workId: props.work.id, cards: props.work.cards.map(trackerCardSeen) },
    });
    setPending(false);
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Your answers were not sent`,
        description: errorText(squashAtomCommandFailure(result)),
      });
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-muted/40 p-3">
      <p className="min-w-0 flex-1 text-sm" role="status">
        {doneDecidingText(props.work, resolve)}
      </p>
      <Button
        size="sm"
        variant={handoff.waiting ? "outline" : "default"}
        disabled={pending || !props.canWrite || handoff.delivery === "pending"}
        onClick={() => void submit()}
      >
        {pending ? (
          <T>Sending…</T>
        ) : handoff.waiting ? (
          <T>Send Again</T>
        ) : (
          <T>Done Deciding: Wake the Agent</T>
        )}
      </Button>
    </div>
  );
}

/** The Decisions section of the Tracker page and panel: answer cards and wake the agent, in T3. */
export function TrackerDecisions(props: {
  environmentId: EnvironmentId;
  work: TrackerWorkDetail;
  compact?: boolean | undefined;
  onDecisionSaved?: (() => void) | undefined;
}) {
  const canWrite = useAtomValue(
    serverEnvironment.trackerAnswerCard.permissionAtom(props.environmentId),
  );
  const { open, decided } = decisionCards(props.work.cards);
  if (open.length === 0 && decided.length === 0 && !props.work.handoff.waiting) {
    return (
      <p className="text-muted-foreground text-sm">
        <T>Nothing is waiting on you.</T>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {open.map((card) => (
        <ProjectDecisionCard
          key={card.id}
          environmentId={props.environmentId}
          work={props.work}
          card={card}
          canWrite={canWrite}
          compact={props.compact}
          onDecisionSaved={props.onDecisionSaved}
        />
      ))}
      {!props.work.hasScreenedCards && (decided.length > 0 || props.work.handoff.waiting) ? (
        <DoneDeciding environmentId={props.environmentId} work={props.work} canWrite={canWrite} />
      ) : null}
      {decided.map((card) => (
        <ProjectDecisionCard
          key={card.id}
          environmentId={props.environmentId}
          work={props.work}
          card={card}
          canWrite={canWrite}
          compact={props.compact}
          onDecisionSaved={props.onDecisionSaved}
        />
      ))}
    </div>
  );
}
