import {
  isActionableDecisionDigestWait,
  TrackerCardOption,
  type OrchestrationV2Command,
  type OrchestrationV2DecisionDigestDecision,
  type OrchestrationV2DecisionDigestWait,
  type OrchestrationV2TurnItem,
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
    answerable: !card.bulk && !card.review && !card.replyReview,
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

export async function sha256(value: string): Promise<string> {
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

class TrackerProxyUnavailable extends Schema.TaggedError<TrackerProxyUnavailable>()(
  "TrackerProxyUnavailable",
  {},
) {}

class TrackerProxyRefusal extends Schema.TaggedError<TrackerProxyRefusal>()("TrackerProxyRefusal", {
  code: Schema.String,
  message: Schema.String,
}) {}

const isUnavailable = Schema.is(TrackerProxyUnavailable);
export const isTrackerProxyRefusal = Schema.is(TrackerProxyRefusal);

type ProxyConnection = {
  readonly origin: string;
  readonly fetch: (
    url: string,
    init: RequestInit,
  ) => Promise<Pick<Response, "status" | "headers" | "ok" | "text">>;
};

export async function requestTrackerEricProxy(
  path: string,
  body?: unknown,
  allowFallback = true,
  connection?: ProxyConnection,
) {
  const send = connection?.fetch ?? fetch;
  const response = await send(`${connection?.origin ?? ""}/api/tracker-eric${path}`, {
    credentials: connection ? "omit" : "same-origin",
    redirect: "error",
    ...(body === undefined
      ? { method: "GET" }
      : {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(connection ? { Origin: connection.origin } : {}),
          },
          body: JSON.stringify(body),
        }),
  });
  if (
    allowFallback &&
    (response.status === 404 || response.status === 405) &&
    response.headers.get("X-Hwc-Tracker-Proxy") !== "1"
  ) {
    throw new TrackerProxyUnavailable();
  }
  const text = await response.text().catch(() => "");
  const json = parseHubJson(text);
  if (!response.ok) {
    throw new TrackerProxyRefusal({
      code: hubRefusal(json, text).code,
      message: formatHubFailure({ status: response.status, json, text }),
    });
  }
  return hubRecord(json);
}

/** Undefined means the caller should use its existing RPC. */
export async function withTrackerProxyRequest<A>(
  operation: () => Promise<A>,
  protocol: string | undefined,
): Promise<A | undefined> {
  if (protocol !== "https:") return undefined;
  try {
    return await operation();
  } catch (error) {
    if (isUnavailable(error)) return undefined;
    throw error;
  }
}

type DigestItem = Extract<OrchestrationV2TurnItem, { type: "decision_digest" }>;
type DigestSubmission = Extract<OrchestrationV2Command, { type: "thread.decisionDigest.submit" }>;
type DigestWaitAction = DigestSubmission["waitActions"][number];

export const digestAnswerSeed = (groupKey: string, key: string, version: string) =>
  `${groupKey}|${key}|${version}`;

export function digestBatchAnswer(
  decision: OrchestrationV2DecisionDigestDecision,
  optionId: string | undefined,
  comment: string | undefined,
  answerId: string,
) {
  return {
    project: decision.project,
    cardId: decision.cardId,
    optionId: optionId ?? null,
    comment: comment ?? null,
    version: decision.version,
    answerId,
  };
}

export function digestBatchWait(
  wait: OrchestrationV2DecisionDigestWait & { readonly key: string; readonly project: string },
  action: DigestWaitAction["action"],
  comment: string | undefined,
  actionId: string,
) {
  return {
    key: wait.key,
    project: wait.project,
    phase: wait.phase ?? null,
    text: wait.text,
    action,
    comment: comment ?? null,
    actionId,
    ...(action === "unacknowledge" && wait.acknowledgedUntil !== undefined
      ? { acknowledgedUntil: wait.acknowledgedUntil }
      : {}),
  };
}

export async function submitTrackerDigestBatch(
  item: DigestItem,
  submission: Pick<DigestSubmission, "answers" | "waitActions">,
  connection?: ProxyConnection,
  hash = sha256,
) {
  const { digest } = item;
  const answers = await Promise.all(
    submission.answers.map(async ({ key, optionId, comment }) => {
      const decision = digest.decisions.find((candidate) => candidate.key === key);
      if (decision === undefined || decision.kind === "hub") {
        throw new Error(`Decision ${key} cannot be answered from this card.`);
      }
      const id = await hash(digestAnswerSeed(digest.groupKey, key, decision.version));
      return digestBatchAnswer(
        decision,
        optionId,
        comment?.trim() || undefined,
        `dd-${id.slice(0, 32)}`,
      );
    }),
  );
  const waitActions = await Promise.all(
    submission.waitActions.map(async ({ key, action, comment }) => {
      const pool = action === "unacknowledge" ? (digest.acknowledgedWaits ?? []) : digest.waits;
      const wait = pool.find(
        (candidate) => candidate.key === key && isActionableDecisionDigestWait(candidate),
      );
      if (wait === undefined || !isActionableDecisionDigestWait(wait)) {
        throw new Error(`Wait ${key} cannot be acted on from this card.`);
      }
      const note = comment?.trim() || undefined;
      const until = action === "unacknowledge" ? wait.acknowledgedUntil : undefined;
      const id = await hash(waitActionSeed(digest.groupKey, key, wait.text, action, note, until));
      return digestBatchWait(wait, action, note, `ddw-${id.slice(0, 32)}`);
    }),
  );
  const batch = { answers, waitActions };
  const result = await requestTrackerEricProxy("/v1/answers/batch", batch, true, connection);
  const failure = trackerBatchFailure(result, batch);
  if (failure !== null) throw new Error(failure.detail);
  return true;
}
