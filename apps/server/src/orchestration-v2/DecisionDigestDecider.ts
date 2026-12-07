// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto digest is effectful; the decider stays a pure function.
import * as NodeCrypto from "node:crypto";

import {
  decisionDigestPendingCount,
  decisionDigestUnansweredCount,
  isActionableDecisionDigestWait,
  type OrchestrationV2DecisionDigestAnswer,
  type OrchestrationV2DecisionDigestProjectAction,
  type OrchestrationV2DecisionDigestWaitAction,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";

import type { TrackerAnswerBatch } from "../tracker/TrackerHub.ts";

export type DecisionDigestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "decision_digest" }
>;
type UpsertCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "thread.decisionDigest.upsert" }
>;
type SubmitCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "thread.decisionDigest.submit" }
>;

const itemStatus = (
  item: Pick<DecisionDigestItem, "digest" | "answers" | "waitActions" | "digestStatus">,
) =>
  item.digestStatus === "current" && decisionDigestPendingCount(item) > 0
    ? ("waiting" as const)
    : ("completed" as const);

const stableId = (prefix: string, value: string) =>
  `${prefix}-${NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, 32)}`;

// Ids depend on the digest group and what was asked, not on the card: a newer card replaces the
// old one while a submit can still be queued, and the same answer sent again from it must keep
// its id so the receiver replays or drops it instead of acting twice.

/** One answer per decision and card version, whichever card of the group carried it. */
export const decisionDigestAnswerId = (groupKey: string, key: string, version: string) =>
  stableId("dd", `${groupKey}|${key}|${version}`);

/** The same action on the same wait, from any card of the group. */
export const decisionDigestWaitActionId = (
  groupKey: string,
  key: string,
  text: string,
  action: string,
  comment: string | undefined,
  acknowledgedUntil?: string | undefined,
) =>
  stableId(
    "ddw",
    acknowledgedUntil === undefined
      ? `${groupKey}|wait|${key}|${text}|${action}|${comment ?? ""}`
      : `${groupKey}|wait|${key}|${text}|${action}|${comment ?? ""}|${acknowledgedUntil}`,
  );

/** The same action and note for the same project, from any card of the group. */
export const decisionDigestProjectActionId = (
  groupKey: string,
  project: string,
  action: string,
  comment: string | undefined,
) => stableId("ddp", `${groupKey}|project|${project}|${action}|${comment ?? ""}`);

/**
 * The new card and the cards it supersedes, or nothing when a current card of the group is
 * as new or newer (a stale or repeated delivery).
 */
export function decideDecisionDigestUpsert(input: {
  readonly command: UpsertCommand;
  readonly currentCards: ReadonlyArray<DecisionDigestItem>;
  readonly now: DateTime.Utc;
}): {
  readonly card: DecisionDigestItem;
  readonly superseded: ReadonlyArray<DecisionDigestItem>;
} | null {
  const { command, now } = input;
  const group = input.currentCards.filter(
    (card) => card.digestStatus === "current" && card.digest.groupKey === command.digest.groupKey,
  );
  if (group.some((card) => card.digest.generation >= command.digest.generation)) return null;
  const card: DecisionDigestItem = {
    id: decisionDigestItemId(command.commandId),
    threadId: command.threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    // The position store places a digest after the thread's newest item.
    ordinal: 0,
    status: "completed",
    title: command.digest.title,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "decision_digest",
    digest: command.digest,
    digestStatus: "current",
    answers: [],
    waitActions: [],
    projectActions: [],
  };
  const status = itemStatus(card);
  return {
    card: { ...card, status, completedAt: status === "waiting" ? null : now },
    // Cancelled keeps superseded cards out of the indexed read of current ones.
    superseded: group.map((previous) => ({
      ...previous,
      digestStatus: "superseded",
      status: "cancelled",
      completedAt: previous.completedAt ?? now,
      updatedAt: now,
    })),
  };
}

export const decisionDigestItemId = (commandId: string) =>
  `turn-item:decision-digest:${commandId}` as DecisionDigestItem["id"];

/**
 * Builds the Tracker batch and the card receipts. Project actions still go to the orchestrator.
 */
export function decideDecisionDigestSubmit(input: {
  readonly command: SubmitCommand;
  readonly card: DecisionDigestItem | null;
  readonly now: DateTime.Utc;
}): Result.Result<
  {
    readonly card: DecisionDigestItem;
    readonly batch: TrackerAnswerBatch;
    readonly projectActionMessage: string | undefined;
  },
  string
> {
  const { command, card, now } = input;
  if (card === null) return Result.fail(`Decision digest ${command.itemId} was not found.`);
  if (card.digestStatus !== "current") {
    return Result.fail("This digest was replaced by a newer one.");
  }
  if (command.answers.length + command.waitActions.length + command.projectActions.length === 0) {
    return Result.fail("Nothing to submit.");
  }
  const answered = new Set(card.answers.map((answer) => answer.key));
  const submittedAt = DateTime.formatIso(now);
  const recorded: Array<OrchestrationV2DecisionDigestAnswer> = [];
  const sent: Array<TrackerAnswerBatch["answers"][number]> = [];
  for (const answer of command.answers) {
    const decision = card.digest.decisions.find((candidate) => candidate.key === answer.key);
    if (decision === undefined) return Result.fail(`Decision ${answer.key} is not on this card.`);
    if (answered.has(answer.key))
      return Result.fail(`Decision ${answer.key} was already answered.`);
    answered.add(answer.key);
    if (decision.kind === "hub") {
      return Result.fail(`Decision ${answer.key} is answered on its own page.`);
    }
    const comment = answer.comment?.trim() || undefined;
    const option =
      answer.optionId === undefined
        ? undefined
        : decision.options.find((candidate) => candidate.id === answer.optionId);
    if (answer.optionId !== undefined && option === undefined) {
      return Result.fail(`Decision ${answer.key} has no option ${answer.optionId}.`);
    }
    if (decision.kind === "choice" && option === undefined && comment === undefined) {
      return Result.fail(`Decision ${answer.key} needs an option or a written answer.`);
    }
    if (decision.kind === "question" && comment === undefined) {
      return Result.fail(`Decision ${answer.key} needs a written answer.`);
    }
    const answerId = decisionDigestAnswerId(card.digest.groupKey, answer.key, decision.version);
    recorded.push({
      key: answer.key,
      ...(option === undefined ? {} : { optionId: option.id, label: option.label }),
      ...(comment === undefined ? {} : { comment }),
      answerId,
      submittedAt,
    });
    sent.push({
      project: decision.project,
      cardId: decision.cardId,
      optionId: option?.id ?? null,
      comment: comment ?? null,
      version: decision.version,
      answerId,
    });
  }

  const actedWaits = new Set(card.waitActions.map((action) => action.key));
  const recordedWaits: Array<OrchestrationV2DecisionDigestWaitAction> = [];
  const sentWaits: Array<TrackerAnswerBatch["waitActions"][number]> = [];
  for (const waitAction of command.waitActions) {
    const pool =
      waitAction.action === "unacknowledge"
        ? (card.digest.acknowledgedWaits ?? [])
        : card.digest.waits;
    const wait = pool.find((candidate) => candidate.key === waitAction.key);
    if (wait === undefined || !isActionableDecisionDigestWait(wait)) {
      return Result.fail(`Wait ${waitAction.key} cannot be acted on from this card.`);
    }
    if (actedWaits.has(waitAction.key)) {
      return Result.fail(`Wait ${waitAction.key} was already acted on.`);
    }
    actedWaits.add(waitAction.key);
    const comment = waitAction.comment?.trim() || undefined;
    if (waitAction.action === "reply" && comment === undefined) {
      return Result.fail(`Wait ${waitAction.key} needs a reply.`);
    }
    const actionId = decisionDigestWaitActionId(
      card.digest.groupKey,
      wait.key,
      wait.text,
      waitAction.action,
      comment,
      waitAction.action === "unacknowledge" ? wait.acknowledgedUntil : undefined,
    );
    recordedWaits.push({
      key: waitAction.key,
      action: waitAction.action,
      ...(comment === undefined ? {} : { comment }),
      actionId,
      submittedAt,
    });
    sentWaits.push({
      key: wait.key,
      project: wait.project,
      phase: wait.phase ?? null,
      text: wait.text,
      action: waitAction.action,
      comment: comment ?? null,
      actionId,
      ...(waitAction.action === "unacknowledge" && wait.acknowledgedUntil !== undefined
        ? { acknowledgedUntil: wait.acknowledgedUntil }
        : {}),
    });
  }

  const actedProjects = new Set(card.projectActions.map((action) => action.project));
  const recordedProjects: Array<OrchestrationV2DecisionDigestProjectAction> = [];
  const sentProjects: Array<Record<string, string | null>> = [];
  for (const projectAction of command.projectActions) {
    const project = card.digest.activeProjects.find(
      (candidate) => candidate.project === projectAction.project,
    );
    if (project === undefined) {
      return Result.fail(`Project ${projectAction.project} is not on this card.`);
    }
    if (actedProjects.has(projectAction.project)) {
      return Result.fail(`Project ${projectAction.project} was already acted on.`);
    }
    actedProjects.add(projectAction.project);
    const comment = projectAction.comment?.trim() || undefined;
    if (projectAction.action === "steer" && comment === undefined) {
      return Result.fail(`Project ${projectAction.project} needs a note to steer it.`);
    }
    const actionId = decisionDigestProjectActionId(
      card.digest.groupKey,
      projectAction.project,
      projectAction.action,
      comment,
    );
    recordedProjects.push({
      project: projectAction.project,
      action: projectAction.action,
      ...(comment === undefined ? {} : { comment }),
      actionId,
      submittedAt,
    });
    sentProjects.push({
      project: project.project,
      title: project.title,
      action: projectAction.action,
      comment: comment ?? null,
      actionId,
    });
  }

  const answers = [...card.answers, ...recorded];
  const remaining = decisionDigestUnansweredCount({ digest: card.digest, answers });
  const json = JSON.stringify({
    groupKey: card.digest.groupKey,
    digestId: card.digest.digestId,
    generation: card.digest.generation,
    answers: [],
    projectActions: sentProjects,
    remaining,
  });
  const next: DecisionDigestItem = {
    ...card,
    answers,
    waitActions: [...card.waitActions, ...recordedWaits],
    projectActions: [...card.projectActions, ...recordedProjects],
    updatedAt: now,
  };
  const status = itemStatus(next);
  return Result.succeed({
    card: {
      ...next,
      status,
      completedAt: status === "completed" ? (card.completedAt ?? now) : card.completedAt,
    },
    batch: { answers: sent, waitActions: sentWaits },
    projectActionMessage:
      sentProjects.length === 0
        ? undefined
        : `[Decision digest submitted] ${card.digest.title}\n\`\`\`json\n${json}\n\`\`\``,
  });
}
