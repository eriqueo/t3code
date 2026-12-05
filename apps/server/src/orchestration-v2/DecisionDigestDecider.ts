// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto digest is effectful; the decider stays a pure function.
import * as NodeCrypto from "node:crypto";

import {
  decisionDigestUnansweredCount,
  type OrchestrationV2DecisionDigestAnswer,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";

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

const itemStatus = (item: Pick<DecisionDigestItem, "digest" | "answers" | "digestStatus">) =>
  item.digestStatus === "current" && decisionDigestUnansweredCount(item) > 0
    ? ("waiting" as const)
    : ("completed" as const);

/** Stable across retries of the same answer, so its receiver can replay it. */
export const decisionDigestAnswerId = (itemId: string, key: string) =>
  `dd-${NodeCrypto.createHash("sha256").update(`${itemId}|${key}`).digest("hex").slice(0, 32)}`;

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

/** The card with the answers recorded, and the message that tells the thread. */
export function decideDecisionDigestSubmit(input: {
  readonly command: SubmitCommand;
  readonly card: DecisionDigestItem | null;
  readonly now: DateTime.Utc;
}): Result.Result<{ readonly card: DecisionDigestItem; readonly text: string }, string> {
  const { command, card, now } = input;
  if (card === null) return Result.fail(`Decision digest ${command.itemId} was not found.`);
  if (card.digestStatus !== "current") {
    return Result.fail("This digest was replaced by a newer one.");
  }
  const answered = new Set(card.answers.map((answer) => answer.key));
  const submittedAt = DateTime.formatIso(now);
  const recorded: Array<OrchestrationV2DecisionDigestAnswer> = [];
  const sent: Array<Record<string, string | null>> = [];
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
    if (decision.kind === "choice" && option === undefined) {
      return Result.fail(`Decision ${answer.key} needs an option.`);
    }
    if (decision.kind === "question" && comment === undefined) {
      return Result.fail(`Decision ${answer.key} needs a written answer.`);
    }
    const answerId = decisionDigestAnswerId(card.id, answer.key);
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
      label: option?.label ?? null,
      comment: comment ?? null,
      version: decision.version,
      answerId,
    });
  }
  const answers = [...card.answers, ...recorded];
  const remaining = decisionDigestUnansweredCount({ digest: card.digest, answers });
  const json = JSON.stringify({
    groupKey: card.digest.groupKey,
    digestId: card.digest.digestId,
    generation: card.digest.generation,
    answers: sent,
    remaining,
  });
  const next: DecisionDigestItem = { ...card, answers, updatedAt: now };
  const status = itemStatus(next);
  return Result.succeed({
    card: {
      ...next,
      status,
      completedAt: status === "completed" ? (card.completedAt ?? now) : card.completedAt,
    },
    text: `[Decision digest submitted] ${card.digest.title}\n\`\`\`json\n${json}\n\`\`\``,
  });
}
