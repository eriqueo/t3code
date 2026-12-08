import {
  TrackerCardOption,
  type TrackerAckDomainWaitInput,
  type TrackerAnswerCardInput,
  type TrackerAnswerDomainCardInput,
  type TrackerCard,
  type TrackerCardSeen,
  type TrackerHubError,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export function hubRecord(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}

export function hubList(value: unknown): ReadonlyArray<unknown> {
  return Array.isArray(value) ? value : [];
}

export function hubText(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

const textOrNull = (value: unknown) => hubText(value) || null;
const isCardOption = Schema.is(TrackerCardOption);

export function parseHubJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function hubRefusal(body: unknown, rawText = "") {
  const top = hubRecord(body);
  if (typeof top.error === "string" && top.error.trim() !== "") {
    const error = top.error.trim();
    return { code: error, detail: error };
  }
  const nested = hubRecord(top.error);
  const code = hubText(nested.code).trim() || hubText(top.code).trim();
  const detail = [
    nested.detail,
    nested.reason,
    nested.message,
    top.reason,
    top.detail,
    top.message,
    code,
  ]
    .map((part) => hubText(part).trim())
    .find(Boolean);
  return { code, detail: detail || rawText.trim().slice(0, 240) };
}

export function formatHubFailure(reply: {
  readonly status: number;
  readonly json: unknown;
  readonly text: string;
}): string {
  const { detail } = hubRefusal(reply.json, reply.text);
  return detail ? `HTTP ${reply.status}: ${detail}` : `HTTP ${reply.status}`;
}

export function trackerCardFromHub(card: Readonly<Record<string, unknown>>): TrackerCard {
  return {
    id: hubText(card.id),
    kind: hubText(card.kind),
    title: hubText(card.title),
    ask: hubText(card.ask),
    status: hubText(card.status),
    phase: hubText(card.phase),
    context: hubText(card.context),
    plan: hubText(card.plan),
    risk: hubText(card.risk),
    recommend: hubText(card.recommend),
    decidedAt: textOrNull(card.decidedAt),
    comments: hubList(card.comments)
      .map(hubRecord)
      .map((comment) => ({ at: textOrNull(comment.at), text: hubText(comment.text) })),
    ...(Array.isArray(card.options) ? { options: card.options.filter(isCardOption) } : {}),
    ...(typeof card.optionsHash === "string" ? { optionsHash: card.optionsHash } : {}),
    ...(typeof card.selectedLabel === "string" ? { selectedLabel: card.selectedLabel } : {}),
    answerable: !card.bulk && !card.review,
  };
}

export const sameSeen = (left: TrackerCardSeen, right: TrackerCardSeen) =>
  left.id === right.id &&
  left.status === right.status &&
  left.title === right.title &&
  left.ask === right.ask &&
  left.comments === right.comments &&
  left.optionsHash === right.optionsHash;

const matchesClipped = (live: string, expected: string): boolean => {
  const liveNorm = live.trim().replace(/\s+/g, " ");
  const expNorm = expected.trim().replace(/\s+/g, " ");
  if (expNorm === "") return true;
  if (expNorm.endsWith("…")) {
    return liveNorm.startsWith(expNorm.slice(0, -1));
  }
  return liveNorm === expNorm;
};

async function trackerFingerprint(parts: ReadonlyArray<string>): Promise<string> {
  return sha256(JSON.stringify(parts));
}

export async function changedDomainCard(
  input: TrackerAnswerDomainCardInput,
  card: TrackerCard | undefined,
  rawCard: Readonly<Record<string, unknown>> | undefined,
): Promise<string | null> {
  if (card === undefined || card.status !== "open") {
    return `${card?.title || input.cardId} is no longer open. Reload to see its current state.`;
  }
  if (input.expectedVersion !== "" && card.optionsHash !== input.expectedVersion) {
    return `${card.title || input.cardId} changed while you read it. Read the updated choices first.`;
  }
  const liveKind =
    card.answerable === false ? "hub" : card.kind === "question" ? "question" : "choice";
  const liveQuestion = hubText(rawCard?.summary).trim() || card.ask;
  if (input.expectedFingerprint !== undefined && input.expectedFingerprint !== "") {
    const liveFingerprint = await trackerFingerprint([
      card.title,
      liveQuestion,
      liveKind,
      card.optionsHash ?? "",
    ]);
    if (liveFingerprint !== input.expectedFingerprint) {
      return `${card.title || input.cardId} changed while you read it. Refresh to read the updated prompt.`;
    }
  }
  if (input.expectedKind !== undefined && liveKind !== input.expectedKind) {
    return `${card.title || input.cardId} changed while you read it. Refresh to see its current form.`;
  }
  if (input.expectedTitle !== undefined && !matchesClipped(card.title, input.expectedTitle)) {
    return `${card.title || input.cardId} changed while you read it. Refresh to read the updated prompt.`;
  }
  if (
    input.expectedQuestion !== undefined &&
    !matchesClipped(liveQuestion, input.expectedQuestion)
  ) {
    return `${card.title || input.cardId} changed while you read it. Refresh to read the updated question.`;
  }
  return null;
}

export function trackerAnswerFields(
  input: Pick<TrackerAnswerCardInput, "status" | "option" | "comment">,
  domainCard?: TrackerCard,
) {
  // Pulse offers synthetic approve/reject choices for legacy cards without named options.
  const synthetic =
    domainCard !== undefined &&
    (domainCard.options?.length ?? 0) === 0 &&
    (input.option === "approved" || input.option === "rejected");
  const status = synthetic ? input.option : input.status;
  const option = synthetic ? undefined : input.option;
  return {
    ...(status == null ? {} : { status }),
    ...(option === undefined ? {} : { option }),
    ...(input.comment.trim() === "" ? {} : { comment: input.comment }),
  };
}

async function sha256(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function waitActionSeed(
  groupKey: string,
  key: string,
  text: string,
  action: string,
  comment: string | undefined,
  acknowledgedUntil?: string | undefined,
): string {
  const seed = `${groupKey}|wait|${key}|${text}|${action}|${comment ?? ""}`;
  return acknowledgedUntil === undefined ? seed : `${seed}|${acknowledgedUntil}`;
}

export async function trackerWaitBatch({ domain, ...waitAction }: TrackerAckDomainWaitInput) {
  const comment = waitAction.comment?.trim() || undefined;
  const hash = await sha256(
    waitActionSeed(
      `domain-pulse:${domain}`,
      waitAction.key,
      waitAction.text ?? "",
      waitAction.action,
      comment,
      waitAction.acknowledgedUntil,
    ),
  );
  return {
    answers: [],
    waitActions: [
      { ...waitAction, comment: comment ?? null, actionId: `ddw-${hash.slice(0, 32)}` },
    ],
  };
}

export function trackerBatchFailure(
  body: unknown,
  input: { readonly answers: ReadonlyArray<unknown>; readonly waitActions: ReadonlyArray<unknown> },
): Pick<TrackerHubError, "reason" | "detail"> | null {
  const result = hubRecord(body);
  const answers = hubList(result.results).map(hubRecord);
  const waits = hubList(result.waitResults).map(hubRecord);
  const rows = [...answers, ...waits];
  const failed = rows.find((row) => row.ok !== true);
  if (failed !== undefined) {
    const error = hubRecord(failed.error);
    const refusal = hubRefusal(typeof error.detail === "object" ? { error: error.detail } : failed);
    const partial = rows.some((row) => row.ok === true);
    return {
      reason: /^(?:card|wait|ack)-changed$/.test(refusal.code) ? "cardChanged" : "refused",
      detail: `Tracker refused ${partial ? "part of the submission" : "the submission"}${refusal.detail ? `: ${refusal.detail}` : ""}. Refresh to see what was saved.`,
    };
  }
  if (answers.length !== input.answers.length || waits.length !== input.waitActions.length) {
    return {
      reason: "invalidResponse",
      detail: "Tracker did not confirm every submitted item. Refresh to see what was saved.",
    };
  }
  return null;
}
