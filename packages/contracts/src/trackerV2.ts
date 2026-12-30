/**
 * Wire contract for Tracker v2 (`/api/v2/*`). Each result is the hub's own JSON envelope, so the
 * server passes one through without reshaping it. The hub rejects fields it does not know.
 */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { OrchestrationV2PermissionRequestStatus } from "./orchestrationV2.ts";

const grantTime = Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.Number, Schema.String])));
const grantId = TrimmedNonEmptyString.check(Schema.isPattern(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/));

// Only public grant fields cross the client RPC boundary. Creation also returns a private claim secret.
export const TrackerPermissionGrantSummary = Schema.Struct({
  grantId,
  enforcer: TrimmedNonEmptyString,
  action: TrimmedNonEmptyString,
  resource: TrimmedNonEmptyString,
  scopeHash: TrimmedNonEmptyString,
  ttlSeconds: Schema.Int,
  maxUses: Schema.NullOr(Schema.Int),
  uses: Schema.optionalKey(Schema.Int),
  reason: Schema.String,
  status: OrchestrationV2PermissionRequestStatus,
  threadId: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.NullOr(Schema.String)),
  expiresAt: grantTime,
  approvedAt: grantTime,
  deniedAt: grantTime,
  revokedAt: grantTime,
});
export type TrackerPermissionGrantSummary = typeof TrackerPermissionGrantSummary.Type;
export const TrackerV2GrantsResult = Schema.Struct({
  grants: Schema.Array(TrackerPermissionGrantSummary),
});
export const TrackerV2GrantInput = Schema.Struct({ grantId });
export const TrackerV2GrantDecisionInput = Schema.Union([
  Schema.Struct({
    grantId,
    decision: Schema.Literal("approve"),
    expectedScopeHash: TrimmedNonEmptyString,
    ttlSeconds: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
  Schema.Struct({ grantId, decision: Schema.Literals(["deny", "revoke"]) }),
]);

export const TrackerV2GrantOperation = Schema.Union([
  Schema.Literal("pending"),
  TrackerV2GrantDecisionInput,
]);

export const TrackerV2WorkStatus = Schema.Literals([
  "inbox",
  "active",
  "waiting",
  "blocked",
  "done",
  "parked",
]);
export type TrackerV2WorkStatus = typeof TrackerV2WorkStatus.Type;

export const TrackerV2AskState = Schema.Literals(["open", "answered", "dismissed"]);
export type TrackerV2AskState = typeof TrackerV2AskState.Type;

export const TrackerV2EventKind = Schema.Literals([
  "brief",
  "status",
  "plan",
  "tag",
  "ask_created",
  "ask_answered",
  "evidence",
  "note",
]);
export type TrackerV2EventKind = typeof TrackerV2EventKind.Type;

export const TrackerV2Actor = Schema.Literals(["eric", "agent", "system"]);
export type TrackerV2Actor = typeof TrackerV2Actor.Type;

/** Where a work item's conversation lives. Opaque to the hub; T3 uses the surface `t3`. */
export const TrackerV2SessionRef = Schema.Struct({
  surface: Schema.String,
  host: Schema.String,
  id: Schema.String,
});
export type TrackerV2SessionRef = typeof TrackerV2SessionRef.Type;

export const TrackerV2Domain = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  paused: Schema.Boolean,
  pauseReason: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  activeCount: Schema.Number,
  openAskCount: Schema.Number,
  updatedAt: Schema.String,
});
export type TrackerV2Domain = typeof TrackerV2Domain.Type;

export const TrackerV2WorkSummary = Schema.Struct({
  id: Schema.String,
  domainId: Schema.String,
  title: Schema.String,
  tag: Schema.String,
  status: TrackerV2WorkStatus,
  summary: Schema.String,
  parentId: Schema.NullOr(Schema.String),
  session: Schema.NullOr(TrackerV2SessionRef),
  openAskCount: Schema.Number,
  hasPlan: Schema.Boolean,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type TrackerV2WorkSummary = typeof TrackerV2WorkSummary.Type;

export const TrackerV2WorkDetail = Schema.Struct({
  ...TrackerV2WorkSummary.fields,
  plan: Schema.String,
});
export type TrackerV2WorkDetail = typeof TrackerV2WorkDetail.Type;

export const TrackerV2AskOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  detail: Schema.String,
  recommended: Schema.Boolean,
});
export type TrackerV2AskOption = typeof TrackerV2AskOption.Type;

export const TrackerV2Ask = Schema.Struct({
  id: Schema.String,
  workId: Schema.String,
  domainId: Schema.String,
  title: Schema.String,
  question: Schema.String,
  options: Schema.Array(TrackerV2AskOption),
  state: TrackerV2AskState,
  answerOptionId: Schema.NullOr(Schema.String),
  answerNote: Schema.NullOr(Schema.String),
  answeredBy: Schema.NullOr(Schema.String),
  answeredAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type TrackerV2Ask = typeof TrackerV2Ask.Type;

export const TrackerV2InboxAsk = Schema.Struct({
  ...TrackerV2Ask.fields,
  workTitle: Schema.String,
  workTag: Schema.String,
  workSession: Schema.NullOr(TrackerV2SessionRef),
});
export type TrackerV2InboxAsk = typeof TrackerV2InboxAsk.Type;

export const TrackerV2EventRef = Schema.Struct({
  label: Schema.String,
  url: Schema.NullOr(Schema.String),
  path: Schema.NullOr(Schema.String),
  kind: Schema.String,
});
export type TrackerV2EventRef = typeof TrackerV2EventRef.Type;

export const TrackerV2Event = Schema.Struct({
  id: Schema.Number,
  workId: Schema.String,
  at: Schema.String,
  actor: TrackerV2Actor,
  kind: TrackerV2EventKind,
  summary: Schema.String,
  refs: Schema.Array(TrackerV2EventRef),
});
export type TrackerV2Event = typeof TrackerV2Event.Type;

const schemaVersion = Schema.Literal(2);

export const TrackerV2HealthInput = Schema.Struct({});
export const TrackerV2HealthResult = Schema.Struct({
  schemaVersion,
  status: Schema.Literal("ok"),
  release: Schema.String,
  counts: Schema.Struct({
    domains: Schema.Number,
    activeWork: Schema.Number,
    openAsks: Schema.Number,
  }),
});

export const TrackerV2DomainsInput = Schema.Struct({});
export const TrackerV2DomainsResult = Schema.Struct({
  schemaVersion,
  domains: Schema.Array(TrackerV2Domain),
});

export const TrackerV2UpdateDomainInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  paused: Schema.optionalKey(Schema.Boolean),
  pauseReason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type TrackerV2UpdateDomainInput = typeof TrackerV2UpdateDomainInput.Type;
export const TrackerV2DomainResult = Schema.Struct({ schemaVersion, domain: TrackerV2Domain });

export const TrackerV2WorkListInput = Schema.Struct({
  domain: Schema.optionalKey(Schema.String),
  tag: Schema.optionalKey(Schema.String),
  /** `all` or comma-separated statuses; the hub leaves out `done` when absent. */
  status: Schema.optionalKey(Schema.String),
  q: Schema.optionalKey(Schema.String),
  sessionId: Schema.optionalKey(Schema.String),
});
export type TrackerV2WorkListInput = typeof TrackerV2WorkListInput.Type;
export const TrackerV2WorkListResult = Schema.Struct({
  schemaVersion,
  items: Schema.Array(TrackerV2WorkSummary),
});

export const TrackerV2WorkDetailInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  /** `full` asks for every raw event; without it the hub may answer with results alone. */
  log: Schema.optionalKey(Schema.Literal("full")),
});
export type TrackerV2WorkDetailInput = typeof TrackerV2WorkDetailInput.Type;
export const TrackerV2WorkDetailResult = Schema.Struct({
  schemaVersion,
  work: TrackerV2WorkDetail,
  asks: Schema.Array(TrackerV2Ask),
  events: Schema.Array(TrackerV2Event),
});

/** An open question on another work item, for the orchestrator that waits on it. */
export const TrackerV2WaitingAsk = Schema.Struct({
  workId: Schema.String,
  title: Schema.String,
  ask: Schema.String,
  createdAt: Schema.String,
});
export type TrackerV2WaitingAsk = typeof TrackerV2WaitingAsk.Type;

/**
 * One outcome the hub drew from the log. `kind` and `state` stay plain strings, so a hub that
 * names a new one does not cost an older T3 the whole panel.
 */
export const TrackerV2WorkOutcome = Schema.Struct({
  id: Schema.Number,
  at: Schema.String,
  kind: Schema.String,
  state: Schema.NullOr(Schema.String),
  headline: Schema.String,
  detail: Schema.String,
  refs: Schema.Array(TrackerV2EventRef),
  /** Eric's own decision, which is no news to him. */
  own: Schema.Boolean,
});
export type TrackerV2WorkOutcome = typeof TrackerV2WorkOutcome.Type;

const TrackerV2Seen = Schema.Struct({ eventId: Schema.Number, at: Schema.String });

export const TrackerV2WorkPanelInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  /** How many results to send, newest first. */
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(500)),
  ),
});
export type TrackerV2WorkPanelInput = typeof TrackerV2WorkPanelInput.Type;
export const TrackerV2WorkPanelResult = Schema.Struct({
  schemaVersion,
  work: TrackerV2WorkSummary,
  now: Schema.String,
  /** When `now` was written, so a reader can tell whether it knows about something newer. */
  nowAt: Schema.String,
  next: Schema.NullOr(
    Schema.Struct({
      text: Schema.String,
      source: Schema.String,
      /** `eric`, `agent`, or null when the text names someone else or nobody has to act. */
      who: Schema.NullOr(Schema.String),
    }),
  ),
  /** What the item's own words ask of Eric when no question or permission request does. */
  needs: Schema.NullOr(Schema.String),
  /** Why nothing needs Eric even though the item looks stuck. */
  needsNote: Schema.NullOr(Schema.String),
  asks: Schema.Array(TrackerV2Ask),
  grants: Schema.Array(TrackerPermissionGrantSummary),
  waiting: Schema.Array(TrackerV2WaitingAsk),
  results: Schema.Array(TrackerV2WorkOutcome),
  resultCount: Schema.Number,
  eventCount: Schema.Number,
  planUpdatedAt: Schema.NullOr(Schema.String),
  seen: Schema.NullOr(TrackerV2Seen),
});
export type TrackerV2WorkPanelResult = typeof TrackerV2WorkPanelResult.Type;

/** Marks everything up to `eventId` as read. The hub never moves the mark backwards. */
export const TrackerV2WorkSeenInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  eventId: Schema.Number,
});
export type TrackerV2WorkSeenInput = typeof TrackerV2WorkSeenInput.Type;
export const TrackerV2WorkSeenResult = Schema.Struct({ schemaVersion, seen: TrackerV2Seen });

const workPatchFields = {
  tag: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(TrackerV2WorkStatus),
  summary: Schema.optionalKey(Schema.String),
  plan: Schema.optionalKey(Schema.String),
  next: Schema.optionalKey(Schema.NullOr(Schema.String)),
  parentId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  session: Schema.optionalKey(Schema.NullOr(TrackerV2SessionRef)),
  actor: Schema.optionalKey(TrackerV2Actor),
};

export const TrackerV2WorkCreateInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  domainId: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  ...workPatchFields,
});
export type TrackerV2WorkCreateInput = typeof TrackerV2WorkCreateInput.Type;

export const TrackerV2WorkUpdateInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: Schema.optionalKey(TrimmedNonEmptyString),
  domainId: Schema.optionalKey(TrimmedNonEmptyString),
  ...workPatchFields,
});
export type TrackerV2WorkUpdateInput = typeof TrackerV2WorkUpdateInput.Type;
export const TrackerV2WorkResult = Schema.Struct({ schemaVersion, work: TrackerV2WorkDetail });

export const TrackerV2InboxInput = Schema.Struct({ domain: Schema.optionalKey(Schema.String) });
export type TrackerV2InboxInput = typeof TrackerV2InboxInput.Type;
export const TrackerV2InboxResult = Schema.Struct({
  schemaVersion,
  asks: Schema.Array(TrackerV2InboxAsk),
});

export const TrackerV2AskCreateInput = Schema.Struct({
  workId: TrimmedNonEmptyString,
  id: Schema.optionalKey(TrimmedNonEmptyString),
  title: TrimmedNonEmptyString,
  question: TrimmedNonEmptyString,
  options: Schema.optionalKey(Schema.Array(TrackerV2AskOption)),
  actor: Schema.optionalKey(TrackerV2Actor),
});
export type TrackerV2AskCreateInput = typeof TrackerV2AskCreateInput.Type;

export const TrackerV2AskAnswerInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  optionId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  note: Schema.optionalKey(Schema.NullOr(Schema.String)),
  by: Schema.optionalKey(Schema.String),
});
export type TrackerV2AskAnswerInput = typeof TrackerV2AskAnswerInput.Type;

/** What the hub posts to `/api/tracker/wake` once an ask is answered. `wakeId` is `ask:<askId>`. */
export const TrackerAskAnsweredWake = Schema.Struct({
  schemaVersion,
  event: Schema.Literal("ask_answered"),
  wakeId: TrimmedNonEmptyString,
  workId: Schema.String,
  domainId: Schema.String,
  workTitle: Schema.String,
  askId: Schema.String,
  askTitle: Schema.String,
  answerOptionId: Schema.NullOr(Schema.String),
  answerLabel: Schema.NullOr(Schema.String),
  answerNote: Schema.NullOr(Schema.String),
  answeredBy: Schema.NullOr(Schema.String),
  session: Schema.NullOr(TrackerV2SessionRef),
});
export type TrackerAskAnsweredWake = typeof TrackerAskAnsweredWake.Type;

export const TrackerWorkInboxWake = Schema.Struct({
  schemaVersion,
  event: Schema.Literal("work_inbox"),
  wakeId: TrimmedNonEmptyString,
  workId: Schema.String,
  domainId: Schema.String,
  workTitle: Schema.String,
  workTag: Schema.String,
  summary: Schema.String,
  session: Schema.NullOr(TrackerV2SessionRef),
});
export const TrackerV2Wake = Schema.Union([TrackerAskAnsweredWake, TrackerWorkInboxWake]);
export type TrackerV2Wake = typeof TrackerV2Wake.Type;

/**
 * What the hub posts to `/api/tracker/thread-lifecycle` when linked work changes status. `since` is
 * when it changed: whatever the user did to the thread after that wins.
 */
export const TrackerThreadLifecycle = Schema.Struct({
  schemaVersion,
  /**
   * `reopen` ends a settlement and a snooze. `unsettle`, for newly linked work, only the first.
   * `release` leaves the thread as if no work had been linked to it.
   */
  action: Schema.Literals(["settle", "snooze", "reopen", "unsettle", "release"]),
  /** With `snooze`: also end a settlement. Without it, the user settled the thread. */
  unsettle: Schema.optionalKey(Schema.Boolean),
  since: Schema.DateTimeUtcFromString,
  session: TrackerV2SessionRef,
});
export type TrackerThreadLifecycle = typeof TrackerThreadLifecycle.Type;

/** A session may have several links. Prefer live work, then the most recently updated item. */
export function trackerWorkByThread(items: readonly TrackerV2WorkSummary[]) {
  const inactive = (work: TrackerV2WorkSummary) =>
    work.status === "done" || work.status === "parked";
  const linked = new Map<string, TrackerV2WorkSummary>();
  for (const item of items) {
    if (item.session?.surface !== "t3" || !item.session.id.trim()) continue;
    const id = item.session.id;
    const previous = linked.get(id);
    if (
      !previous ||
      (inactive(previous) && !inactive(item)) ||
      (inactive(previous) === inactive(item) &&
        Date.parse(item.updatedAt) > Date.parse(previous.updatedAt))
    ) {
      linked.set(id, item);
    }
  }
  return linked;
}

export const TrackerV2AskDismissInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  by: Schema.optionalKey(Schema.String),
});
export type TrackerV2AskDismissInput = typeof TrackerV2AskDismissInput.Type;
export const TrackerV2AskResult = Schema.Struct({ schemaVersion, ask: TrackerV2Ask });

export const TrackerV2EventAddInput = Schema.Struct({
  workId: TrimmedNonEmptyString,
  kind: TrackerV2EventKind,
  summary: TrimmedNonEmptyString,
  refs: Schema.optionalKey(Schema.Array(TrackerV2EventRef)),
  actor: Schema.optionalKey(TrackerV2Actor),
});
export type TrackerV2EventAddInput = typeof TrackerV2EventAddInput.Type;
export const TrackerV2EventResult = Schema.Struct({ schemaVersion, event: TrackerV2Event });

export class TrackerV2Error extends Schema.TaggedError<TrackerV2Error>()("TrackerV2Error", {
  reason: Schema.Literals(["unreachable", "notFound", "conflict", "refused", "invalidResponse"]),
  /** The hub's HTTP status; null when no answer arrived. */
  status: Schema.NullOr(Schema.Number),
  /** The hub's own refusal, or what the server saw, short enough to show. */
  detail: TrimmedNonEmptyString,
}) {
  override get message(): string {
    return this.detail;
  }
}
