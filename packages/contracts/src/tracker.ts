import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

/**
 * The tracker hub owns these records. T3 reads them through its own server so a
 * remote browser never needs a route to the hub, and never stores a copy.
 */
/** The hub's end states: a record in one of them is closed and takes no close again. */
export const TRACKER_TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  "complete",
  "archived",
  "superseded",
  "dropped",
  "retired",
]);

export const TrackerWorkId = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
);
export type TrackerWorkId = typeof TrackerWorkId.Type;

export const TrackerProgress = Schema.Struct({
  done: Schema.Number,
  total: Schema.Number,
});
export type TrackerProgress = typeof TrackerProgress.Type;

export const TrackerDomainOrchestration = Schema.Literals(["manual", "driver", "orchestrated"]);
export type TrackerDomainOrchestration = typeof TrackerDomainOrchestration.Type;

export const TrackerDomain = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  colour: Schema.NullOr(Schema.String),
  /** Domain automation mode from the hub (`manual`, `driver`, `orchestrated`); absent on older servers. */
  orchestration: Schema.optionalKey(Schema.NullOr(TrackerDomainOrchestration)),
  /** Standing orchestrator record pinned to the domain when orchestrated; absent on older servers. */
  orchestratorRecord: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** RFC3339 timestamp while routine dispatch for this domain is paused; absent on older servers. */
  routinePauseUntil: Schema.optionalKey(Schema.NullOr(Schema.String)),
  count: Schema.Number,
  needYou: Schema.Number,
  workIds: Schema.Array(Schema.String),
  subdomains: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.NullOr(Schema.String),
        label: Schema.String,
        workIds: Schema.Array(Schema.String),
      }),
    ),
  ),
});
export type TrackerDomain = typeof TrackerDomain.Type;

export const TrackerWorkSummary = Schema.Struct({
  /** The same activity signal used by Pulse, absent on older hubs. */
  pulseState: Schema.optionalKey(Schema.String),
  tagline: Schema.optionalKey(Schema.String),
  id: Schema.String,
  title: Schema.String,
  goal: Schema.String,
  domain: Schema.NullOr(Schema.String),
  status: Schema.String,
  /** The hub's own verdict: `ok`, `overdue`, `stale`, `complete`, and so on. */
  state: Schema.String,
  openCards: Schema.Number,
  waitingOnYou: Schema.Boolean,
  overdue: Schema.Boolean,
  lastWork: Schema.NullOr(Schema.String),
  progress: TrackerProgress,
  /** True for permanent standing records; absent on older servers. */
  standing: Schema.optionalKey(Schema.Boolean),
});
export type TrackerWorkSummary = typeof TrackerWorkSummary.Type;

export const TrackerAttentionItem = Schema.Struct({
  key: Schema.String,
  workId: Schema.String,
  workTitle: Schema.String,
  title: Schema.String,
  kind: Schema.String,
  due: Schema.NullOr(Schema.String),
  expired: Schema.Boolean,
});
export type TrackerAttentionItem = typeof TrackerAttentionItem.Type;

/** A hub link between one work item and a conversation on this server's host. */
export const TrackerThreadLink = Schema.Struct({
  workId: Schema.String,
  threadId: Schema.String,
});
export type TrackerThreadLink = typeof TrackerThreadLink.Type;

/**
 * Where a conversation on this server's host is filed: the record it owns, by the record's
 * own `thread`, or (`workId` null) a placement, the hub's label for a conversation with no record.
 */
export const TrackerThreadRecord = Schema.Struct({
  threadId: Schema.String,
  workId: Schema.NullOr(Schema.String),
  /** Finished records also own threads, even though they are absent from works. */
  workTitle: Schema.optionalKey(Schema.String),
  domain: Schema.String,
  /** The hub's name for the domain, or its id when the hub names none. */
  domainLabel: Schema.String,
  subdomain: Schema.NullOr(Schema.String),
  /** The owning record's folder; null for a placement, absent from an older server. */
  folder: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type TrackerThreadRecord = typeof TrackerThreadRecord.Type;

/** A domain a conversation can be moved to, with every listed subdomain (empty ones too). */
export const TrackerCatalogueDomain = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  subdomains: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
});
export type TrackerCatalogueDomain = typeof TrackerCatalogueDomain.Type;

export const TrackerAutomationSummary = Schema.Struct({
  enabled: Schema.Boolean,
  /** Input plus output tokens providers reported this week; usage only, it blocks nothing. */
  weeklyReportedTokens: Schema.optionalKey(Schema.Number),
  /** The part of `weeklyReportedTokens` read from cache. */
  weeklyCachedInputTokens: Schema.optionalKey(Schema.Number),
  weeklyAttemptsUsed: Schema.optionalKey(Schema.Number),
  weeklyAttemptsCap: Schema.optionalKey(Schema.Number),
});
export type TrackerAutomationSummary = typeof TrackerAutomationSummary.Type;

export const TrackerPortfolio = Schema.Struct({
  /** The host name this server reports to the hub; links are scoped to it. */
  host: Schema.String,
  hubUrl: Schema.String,
  fetchedAt: Schema.String,
  today: Schema.String,
  liveCap: Schema.NullOr(Schema.Number),
  liveProjects: Schema.Number,
  /** Global unattended automation stop, weekly start guard and recorded usage from the hub; absent on older servers. */
  automation: Schema.optionalKey(Schema.NullOr(TrackerAutomationSummary)),
  domains: Schema.Array(TrackerDomain),
  works: Schema.Array(TrackerWorkSummary),
  attention: Schema.Array(TrackerAttentionItem),
  links: Schema.Array(TrackerThreadLink),
  /** One entry per conversation on this host that owns a record (finished ones included) or is placed. */
  threads: Schema.Array(TrackerThreadRecord),
  /** Absent from a server older than placements. */
  catalogue: Schema.optionalKey(Schema.Array(TrackerCatalogueDomain)),
});
export type TrackerPortfolio = typeof TrackerPortfolio.Type;

const TrackerPhaseGate = Schema.Literals(["auto", "review"]);

export const TrackerPhase = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  planned: Schema.NullOr(Schema.String),
  done: Schema.NullOr(Schema.String),
  terminal: Schema.Boolean,
  wait: Schema.NullOr(Schema.String),
  /** Absent from a server older than autonomous loop fields. */
  detail: Schema.optionalKey(Schema.NullOr(Schema.String)),
  check: Schema.optionalKey(Schema.NullOr(Schema.String)),
  gate: Schema.optionalKey(Schema.NullOr(TrackerPhaseGate)),
  budget: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type TrackerPhase = typeof TrackerPhase.Type;

export const TrackerCardComment = Schema.Struct({
  at: Schema.NullOr(Schema.String),
  text: Schema.String,
});
export type TrackerCardComment = typeof TrackerCardComment.Type;

export const TrackerCardOption = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  consequence: Schema.optionalKey(Schema.String),
  recommended: Schema.optionalKey(Schema.Boolean),
  tone: Schema.optionalKey(Schema.Literals(["primary", "neutral", "danger"])),
});

export const TrackerCard = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  title: Schema.String,
  ask: Schema.String,
  status: Schema.String,
  phase: Schema.String,
  context: Schema.String,
  plan: Schema.String,
  risk: Schema.String,
  recommend: Schema.String,
  decidedAt: Schema.NullOr(Schema.String),
  comments: Schema.Array(TrackerCardComment),
  options: Schema.optionalKey(Schema.Array(TrackerCardOption)),
  optionsHash: Schema.optionalKey(Schema.String),
  selectedLabel: Schema.optionalKey(Schema.String),
  /** False for bulk and review cards: their forms live on the hub's own page. */
  answerable: Schema.Boolean,
});
export type TrackerCard = typeof TrackerCard.Type;

export const TrackerBrief = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  date: Schema.NullOr(Schema.String),
  wrong: Schema.Array(Schema.String),
  fixed: Schema.optionalKey(
    Schema.Array(Schema.Struct({ title: Schema.String, detail: Schema.String })),
  ),
});
export type TrackerBrief = typeof TrackerBrief.Type;

export const TrackerLinkedThread = Schema.Struct({
  host: Schema.String,
  threadId: Schema.String,
  title: Schema.String,
  linkedAt: Schema.NullOr(Schema.String),
});
export type TrackerLinkedThread = typeof TrackerLinkedThread.Type;

export const TrackerHandoffState = Schema.Struct({
  /** Done deciding was pressed and the agent has not picked the answers up yet. */
  waiting: Schema.Boolean,
  at: Schema.NullOr(Schema.String),
  /** "pending" or "stale" while the relay works; "sent" or "failed" once it reports. */
  delivery: Schema.NullOr(Schema.Literals(["pending", "stale", "sent", "failed"])),
  reason: Schema.NullOr(Schema.String),
});
export type TrackerHandoffState = typeof TrackerHandoffState.Type;

/** A release train this work waits for (tracker K8): its repo, the live check and how many wait. */
export const TrackerTrainWait = Schema.Struct({
  repo: Schema.String,
  check: Schema.String,
  waiting: Schema.Number,
});
export type TrackerTrainWait = typeof TrackerTrainWait.Type;

/** A dependency that wakes the agent. Older T3 servers only supplied PR fields. */
export const TrackerWatch = Schema.Struct({
  ticketTitle: Schema.optionalKey(Schema.String),
  ticketOwner: Schema.optionalKey(Schema.String),
  id: Schema.String,
  kind: Schema.optionalKey(Schema.String),
  ticket: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
  phase: Schema.optionalKey(Schema.String),
  served: Schema.optionalKey(Schema.String),
  repo: Schema.String,
  number: Schema.Number,
  /** A deploy watch's branch: it fires once the merge reaches it. Absent or null waits for the merge. */
  branch: Schema.optional(Schema.NullOr(Schema.String)),
  note: Schema.String,
  /** Set while snoozed: the hub holds the wake until then. */
  snoozedUntil: Schema.NullOr(Schema.String),
  /** After it fired: the wake's delivery, "pending" or "failed" (the hub retries). */
  delivery: Schema.NullOr(Schema.String),
});
export type TrackerWatch = typeof TrackerWatch.Type;

/** One agent action of a record, as the hub defines it; the text it sends stays English. */
export const TrackerAction = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** The sentence Eric confirms before it is sent, or null when it needs none. */
  confirm: Schema.NullOr(Schema.String),
  /** The full message sent into the record's conversation. */
  message: Schema.String,
});
export type TrackerAction = typeof TrackerAction.Type;

export const TrackerWorkDetail = Schema.Struct({
  host: Schema.String,
  hubUrl: Schema.String,
  fetchedAt: Schema.String,
  id: Schema.String,
  title: Schema.String,
  /** The record's folder on the hub's host; absent from an older hub. */
  folder: Schema.optionalKey(Schema.NullOr(Schema.String)),
  goal: Schema.String,
  /** The record's one-line summary when it has one; empty otherwise. */
  tagline: Schema.String,
  pulseState: Schema.optionalKey(Schema.String),
  hasScreenedCards: Schema.optionalKey(Schema.Boolean),
  statusState: Schema.optionalKey(Schema.String),
  statusSummary: Schema.optionalKey(Schema.String),
  statusAt: Schema.optionalKey(Schema.String),
  overdue: Schema.optionalKey(Schema.Boolean),
  domain: Schema.NullOr(Schema.String),
  status: Schema.String,
  updated: Schema.NullOr(Schema.String),
  lastWork: Schema.NullOr(Schema.String),
  waitingOnYou: Schema.Boolean,
  progress: TrackerProgress,
  phases: Schema.Array(TrackerPhase),
  cards: Schema.Array(TrackerCard),
  briefs: Schema.Array(TrackerBrief),
  /** Documents the record lists, as paths inside the hub's project folder. */
  docs: Schema.Array(Schema.Struct({ label: Schema.String, path: Schema.String })),
  /** Set when the hub judges the record stale against its inputs; holds the hub's reasons. */
  needsReview: Schema.NullOr(Schema.Struct({ reasons: Schema.Array(Schema.String) })),
  /** Release trains the work is ready to ship on and still waits for; empty when none. */
  trains: Schema.Array(TrackerTrainWait),
  /** What the agent waits on outside the hub; empty when nothing. */
  watches: Schema.Array(TrackerWatch),
  /** The one conversation the hub delivers Eric's decisions to. */
  thread: Schema.NullOr(TrackerLinkedThread),
  /**
   * The hub's sentence for why no close may end this record now (a standing record),
   * or null. The sidebar shows it in place of Close Out; it never words its own.
   */
  closeRefusal: Schema.NullOr(Schema.String),
  /**
   * The record's agent actions as the hub lists them (`agent::record_actions`): the one
   * producer, which the hub page draws too. Absent when the hub serves none (an older hub);
   * the side pane then says so and offers no buttons, rather than keep a list of its own.
   */
  actions: Schema.optionalKey(Schema.Array(TrackerAction)),
  /** Eric's last "Done deciding" and how its delivery went. */
  handoff: TrackerHandoffState,
});
export type TrackerWorkDetail = typeof TrackerWorkDetail.Type;

export const TrackerGetPortfolioInput = Schema.Struct({});
export type TrackerGetPortfolioInput = typeof TrackerGetPortfolioInput.Type;

export const TrackerGetWorkInput = Schema.Struct({ workId: TrackerWorkId });
export type TrackerGetWorkInput = typeof TrackerGetWorkInput.Type;

/** Asks the hub to start a new agent that owns the record; the host's relay creates its thread. */
export const TrackerStartAgentInput = Schema.Struct({
  workId: TrackerWorkId,
  /** One per press: the hub answers a repeated key with the same start and starts nothing new. */
  key: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  /** Eric's note for the new agent. */
  request: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
  model: Schema.optionalKey(ModelSelection),
});
export type TrackerStartAgentInput = typeof TrackerStartAgentInput.Type;

export const TrackerAgentStart = Schema.Struct({
  host: Schema.String,
  /** The new agent's conversation; null while the host's relay is still creating it. */
  threadId: Schema.NullOr(Schema.String),
});
export type TrackerAgentStart = typeof TrackerAgentStart.Type;

export const TrackerThreadOwnerInput = Schema.Struct({ threadId: ThreadId });
export type TrackerThreadOwnerInput = typeof TrackerThreadOwnerInput.Type;

/** The live record a conversation on this host owns, or null when it owns none. */
export const TrackerThreadOwner = Schema.Struct({ workId: Schema.NullOr(Schema.String) });
export type TrackerThreadOwner = typeof TrackerThreadOwner.Type;

export const TrackerLinkThreadInput = Schema.Struct({
  workId: TrackerWorkId,
  threadId: ThreadId,
  title: Schema.String,
  /**
   * The thread the caller saw linked, or null for none. The hub keeps one link per
   * work item, so a stale view must not silently replace someone else's link.
   */
  expectedThreadId: Schema.NullOr(Schema.String),
});
export type TrackerLinkThreadInput = typeof TrackerLinkThreadInput.Type;

/**
 * Files a conversation under a domain and subdomain: the record it owns moves, or it gets a
 * placement. A null target removes a placement; a record always keeps a subdomain.
 */
export const TrackerPlaceThreadInput = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  target: Schema.NullOr(
    Schema.Struct({ domain: TrimmedNonEmptyString, subdomain: TrimmedNonEmptyString }),
  ),
});
export type TrackerPlaceThreadInput = typeof TrackerPlaceThreadInput.Type;

export const TrackerCreateSubdomainInput = Schema.Struct({
  domain: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(60)),
});
export type TrackerCreateSubdomainInput = typeof TrackerCreateSubdomainInput.Type;

/** Starts a repository's release train now, as the hub page's Run train does. */
export const TrackerRunTrainInput = Schema.Struct({ repo: TrimmedNonEmptyString });
export type TrackerRunTrainInput = typeof TrackerRunTrainInput.Type;

/** `started`: the hub took the request; the others mean one is already on its way. */
export const TrackerTrainRun = Schema.Struct({
  state: Schema.Literals(["started", "alreadyRequested", "running"]),
});
export type TrackerTrainRun = typeof TrackerTrainRun.Type;

/** The new subdomain's id, made from its label. */
export const TrackerCreatedSubdomain = Schema.Struct({ id: Schema.String });
export type TrackerCreatedSubdomain = typeof TrackerCreatedSubdomain.Type;

/** This conversation leaves the record it owns; the record then has no conversation. */
export const TrackerUnlinkThreadInput = Schema.Struct({
  workId: TrackerWorkId,
  threadId: ThreadId,
});
export type TrackerUnlinkThreadInput = typeof TrackerUnlinkThreadInput.Type;

/** What Eric read on a card; the hub write is refused when the card has moved on. */
export const TrackerCardSeen = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  title: Schema.String,
  ask: Schema.String,
  comments: Schema.Number,
  optionsHash: Schema.optionalKey(Schema.String),
});
export type TrackerCardSeen = typeof TrackerCardSeen.Type;

export function trackerCardSeen(card: TrackerCard): TrackerCardSeen {
  return {
    id: card.id,
    status: card.status,
    title: card.title,
    ask: card.ask,
    comments: card.comments.length,
    ...(card.optionsHash === undefined ? {} : { optionsHash: card.optionsHash }),
  };
}

export const TrackerAnswerCardInput = Schema.Struct({
  workId: TrackerWorkId,
  card: TrackerCardSeen,
  /** Omitted or null for a comment, question answer, named choice, or free-text override. */
  status: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["open", "approved", "rejected", "answered"])),
  ),
  option: Schema.optionalKey(Schema.String),
  comment: Schema.String,
});
export type TrackerAnswerCardInput = typeof TrackerAnswerCardInput.Type;

export const TrackerDomainPulseCounts = Schema.Struct({
  active: Schema.Number,
  running: Schema.Number,
  waitingOnEric: Schema.Number,
  blocked: Schema.Number,
  prWatch: Schema.Number,
  hold: Schema.Number,
  idle: Schema.Number,
});
export type TrackerDomainPulseCounts = typeof TrackerDomainPulseCounts.Type;

export const TrackerDomainPulseDecisionOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  consequence: Schema.optionalKey(Schema.String),
  recommended: Schema.optionalKey(Schema.Boolean),
});
export type TrackerDomainPulseDecisionOption = typeof TrackerDomainPulseDecisionOption.Type;

export const TrackerDomainPulseDecision = Schema.Struct({
  key: Schema.String,
  project: Schema.String,
  projectTitle: Schema.String,
  cardId: Schema.String,
  title: Schema.String,
  question: Schema.String,
  context: Schema.optionalKey(Schema.String),
  kind: Schema.Literals(["choice", "question", "hub"]),
  options: Schema.Array(TrackerDomainPulseDecisionOption),
  replyReview: Schema.optionalKey(Schema.Number),
  messengerReviewAttention: Schema.optionalKey(Schema.Number),
  urgency: Schema.Literals(["blocking", "normal"]),
  version: Schema.String,
  link: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  createdAt: Schema.optionalKey(Schema.String),
});
export type TrackerDomainPulseDecision = typeof TrackerDomainPulseDecision.Type;

export const TrackerWaitActionTerminal = Schema.Struct({
  kind: Schema.Literal("terminal"),
  command: Schema.String,
  why: Schema.String,
  url: Schema.optionalKey(Schema.String),
  steps: Schema.optionalKey(Schema.Array(Schema.String)),
  context: Schema.optionalKey(Schema.String),
});

export const TrackerWaitActionBrowser = Schema.Struct({
  kind: Schema.Literal("browser"),
  url: Schema.String,
  steps: Schema.Array(Schema.String),
  why: Schema.String,
  context: Schema.optionalKey(Schema.String),
});

export const TrackerWaitActionErrand = Schema.Struct({
  kind: Schema.Literal("errand"),
  why: Schema.String,
  context: Schema.optionalKey(Schema.String),
});

export const TrackerWaitAction = Schema.Union([
  TrackerWaitActionTerminal,
  TrackerWaitActionBrowser,
  TrackerWaitActionErrand,
]);
export type TrackerWaitAction = typeof TrackerWaitAction.Type;

export const TrackerDomainPulseWait = Schema.Struct({
  key: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
  projectTitle: Schema.optionalKey(Schema.String),
  phase: Schema.optionalKey(Schema.String),
  on: Schema.optionalKey(Schema.String),
  need: Schema.optionalKey(Schema.String),
  where: Schema.optionalKey(Schema.String),
  action: Schema.optionalKey(TrackerWaitAction),
  text: Schema.String,
  due: Schema.optionalKey(Schema.String),
  severity: Schema.optionalKey(Schema.Literals(["red", "amber"])),
  acknowledgedUntil: Schema.optionalKey(Schema.String),
  link: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
});
export type TrackerDomainPulseWait = typeof TrackerDomainPulseWait.Type;

export const TrackerTicketActivity = Schema.Literals([
  "working",
  "queued",
  "verifying",
  "triaging",
  "unassigned",
  "unknown",
]);
export type TrackerTicketActivity = typeof TrackerTicketActivity.Type;

export const TrackerDomainPulseTicket = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  kind: Schema.optionalKey(Schema.String),
  title: Schema.String,
  anchor: Schema.optionalKey(Schema.String),
  check: Schema.optionalKey(Schema.String),
  owner: Schema.optionalKey(Schema.String),
  ownerLink: Schema.optionalKey(Schema.String),
  host: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  urgent: Schema.optionalKey(Schema.Boolean),
  revision: Schema.optionalKey(Schema.String),
  attempts: Schema.optionalKey(Schema.Number),
  updatedAt: Schema.optionalKey(Schema.String),
  /**
   * Owner activity may be `working`, `queued` (observed idle), or `unknown` (assigned
   * without an activity observation). Other states are `verifying` (claimed), `triaging`
   * (unowned during a sweep), and `unassigned`. Absent on older hubs.
   */
  activity: Schema.optionalKey(TrackerTicketActivity),
  /** The owner project's one-line status, when it has one. */
  ownerSummary: Schema.optionalKey(Schema.String),
});
export type TrackerDomainPulseTicket = typeof TrackerDomainPulseTicket.Type;

/** The drop (or failing release) a requeued train entry retries. */
export const TrackerHoldTrainRetry = Schema.Struct({
  state: Schema.optionalKey(Schema.String),
  /** The dropped head, shortened to 12 characters. */
  head: Schema.optionalKey(Schema.String),
  /** Why it dropped, without the log path; capped by the hub. */
  reason: Schema.optionalKey(Schema.String),
  /** The run that dropped it, e.g. `fleet-20261214T131419-603`. */
  runId: Schema.optionalKey(Schema.String),
  at: Schema.optionalKey(Schema.String),
});
export type TrackerHoldTrainRetry = typeof TrackerHoldTrainRetry.Type;

/** One project's entry on a release train (`GET /api/v1/trains/{repo}`), this domain only. */
export const TrackerHoldTrainItem = Schema.Struct({
  state: Schema.Literals(["waiting", "in-flight"]),
  item: Schema.String,
  title: Schema.String,
  branch: Schema.optionalKey(Schema.String),
  head: Schema.optionalKey(Schema.String),
  check: Schema.optionalKey(Schema.String),
  requires: Schema.optionalKey(Schema.String),
  hosts: Schema.optionalKey(Schema.Array(Schema.String)),
  at: Schema.optionalKey(Schema.String),
  /** In flight: when the train took it (`ageSec` counts from here). */
  since: Schema.optionalKey(Schema.String),
  ageSec: Schema.optionalKey(Schema.Number),
  /** The conversation that queued it. */
  ownerTitle: Schema.optionalKey(Schema.String),
  link: Schema.optionalKey(Schema.String),
  /** In flight: the run that took it, e.g. `fleet-20261214T131419-603`. */
  runId: Schema.optionalKey(Schema.String),
  /** This entry was pushed again after a drop: the drop it retries. */
  retryOf: Schema.optionalKey(TrackerHoldTrainRetry),
});
export type TrackerHoldTrainItem = typeof TrackerHoldTrainItem.Type;

/** The release train running now (fleet-wide, the same in every domain). */
export const TrackerHoldTrainRun = Schema.Struct({
  /** What it runs: `fleet`, `nixos`, `harness` or `t3`. */
  train: Schema.String,
  /** Its run id and log folder name, e.g. `fleet-20261214T131419-603`; absent until known. */
  id: Schema.optionalKey(Schema.String),
  startedAt: Schema.optionalKey(Schema.String),
  /** The newest log in the run's folder, e.g. `tracker-gate1`, `gate4-hwc-work`, `publish`. */
  stage: Schema.optionalKey(Schema.String),
  stageAt: Schema.optionalKey(Schema.String),
});
export type TrackerHoldTrainRun = typeof TrackerHoldTrainRun.Type;

/** A train entry of this domain that a run in the last day dropped or left failing. */
export const TrackerHoldTrainDrop = Schema.Struct({
  /** `dropped` or `live-but-failing`. */
  state: Schema.String,
  item: Schema.String,
  title: Schema.String,
  repo: Schema.String,
  branch: Schema.optionalKey(Schema.String),
  head: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  runId: Schema.optionalKey(Schema.String),
  at: Schema.optionalKey(Schema.String),
  ageSec: Schema.optionalKey(Schema.Number),
  link: Schema.optionalKey(Schema.String),
});
export type TrackerHoldTrainDrop = typeof TrackerHoldTrainDrop.Type;

export const TrackerHoldTrain = Schema.Struct({
  repo: Schema.String,
  /** What starts the train: `count` (threshold), `command` (Run train) or `rides-with`. */
  start: Schema.optionalKey(Schema.String),
  threshold: Schema.optionalKey(Schema.Number),
  maxWaitHours: Schema.optionalKey(Schema.Number),
  idleWaitSeconds: Schema.optionalKey(Schema.Number),
  autoStart: Schema.optionalKey(Schema.Boolean),
  /** The release-turn file was unreadable, so an in-flight entry may show as waiting. */
  turnsUnknown: Schema.optionalKey(Schema.Boolean),
  oldestAt: Schema.optionalKey(Schema.String),
  /** Whole-queue counts across every domain. */
  waiting: Schema.Number,
  inFlight: Schema.Number,
  items: Schema.Array(TrackerHoldTrainItem),
});
export type TrackerHoldTrain = typeof TrackerHoldTrain.Type;

/** An open hub watch: a PR merge/deploy/served build, a ticket, a phase or a project close. */
export const TrackerHoldWatch = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  /** The project that holds the watch (its conversation wakes). */
  item: Schema.String,
  itemTitle: Schema.String,
  repo: Schema.optionalKey(Schema.String),
  number: Schema.optionalKey(Schema.Number),
  branch: Schema.optionalKey(Schema.String),
  served: Schema.optionalKey(Schema.String),
  ticket: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
  phase: Schema.optionalKey(Schema.String),
  /** What to do once it fires. */
  note: Schema.optionalKey(Schema.String),
  /** The project that handed the watch over. */
  fromProject: Schema.optionalKey(Schema.String),
  at: Schema.optionalKey(Schema.String),
  snoozedUntil: Schema.optionalKey(Schema.String),
  /** Set while the met condition's wake is being delivered (`pending`) or failed. */
  fired: Schema.optionalKey(Schema.String),
  /** The conversation that set the watch, and its host. */
  ownerTitle: Schema.optionalKey(Schema.String),
  host: Schema.optionalKey(Schema.String),
  /** The holder has no linked conversation, so the watch cannot wake anyone. */
  unlinked: Schema.optionalKey(Schema.Boolean),
  url: Schema.optionalKey(Schema.String),
  link: Schema.optionalKey(Schema.String),
});
export type TrackerHoldWatch = typeof TrackerHoldWatch.Type;

export const TrackerHoldSoakStep = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  check: Schema.optionalKey(Schema.String),
  gate: Schema.optionalKey(Schema.String),
  /** A waiting step: who it waits on and until when. */
  on: Schema.optionalKey(Schema.String),
  until: Schema.optionalKey(Schema.String),
});
export type TrackerHoldSoakStep = typeof TrackerHoldSoakStep.Type;

/** A phase waiting on an outside party or a date (soak, parked-until, upstream review). */
export const TrackerHoldSoak = Schema.Struct({
  project: Schema.String,
  projectTitle: Schema.String,
  on: Schema.String,
  phase: Schema.optionalKey(Schema.String),
  phaseTitle: Schema.optionalKey(Schema.String),
  ask: Schema.optionalKey(Schema.String),
  since: Schema.optionalKey(Schema.String),
  until: Schema.optionalKey(Schema.String),
  /** Where the wait happens (a site, a vendor, a host). */
  where: Schema.optionalKey(Schema.String),
  severity: Schema.optionalKey(Schema.Literals(["red", "amber"])),
  check: Schema.optionalKey(Schema.String),
  gate: Schema.optionalKey(Schema.String),
  budget: Schema.optionalKey(Schema.String),
  next: Schema.optionalKey(Schema.Array(TrackerHoldSoakStep)),
  link: Schema.optionalKey(Schema.String),
});
export type TrackerHoldSoak = typeof TrackerHoldSoak.Type;

/** Everything in a domain waiting on time or an outside trigger (the sidebar's Trains tab). */
export const TrackerDomainHolds = Schema.Struct({
  trains: Schema.Array(TrackerHoldTrain),
  watches: Schema.Array(TrackerHoldWatch),
  soaks: Schema.Array(TrackerHoldSoak),
  /** The release train running now; absent when none runs or on older hubs. */
  trainRun: Schema.optionalKey(TrackerHoldTrainRun),
  /** This domain's entries dropped or failing in the last day, newest first. */
  trainDrops: Schema.optionalKey(Schema.Array(TrackerHoldTrainDrop)),
  watchesTruncated: Schema.optionalKey(Schema.Boolean),
  soaksTruncated: Schema.optionalKey(Schema.Boolean),
});
export type TrackerDomainHolds = typeof TrackerDomainHolds.Type;

export const TrackerDomainPulseTicketCounts = Schema.Struct({
  open: Schema.Number,
  owned: Schema.Number,
  claimed: Schema.Number,
  reopened: Schema.optionalKey(Schema.Number),
  stalled: Schema.optionalKey(Schema.Number),
  blocked: Schema.optionalKey(Schema.Number),
  urgent: Schema.optionalKey(Schema.Number),
  total: Schema.optionalKey(Schema.Number),
  /** Activity totals for every active ticket, keyed by activity. */
  activity: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
});
export type TrackerDomainPulseTicketCounts = typeof TrackerDomainPulseTicketCounts.Type;

export const TrackerDomainPulseActiveProject = Schema.Struct({
  project: Schema.String,
  title: Schema.String,
  state: Schema.Literals(["running", "waiting-on-eric", "blocked", "pr-watch", "hold", "idle"]),
  summary: Schema.String,
  watches: Schema.Number,
  link: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
});
export type TrackerDomainPulseActiveProject = typeof TrackerDomainPulseActiveProject.Type;

export const TrackerDomainPulseHeld = Schema.Struct({
  project: Schema.String,
  askKey: Schema.String,
  title: Schema.String,
  heldAt: Schema.optionalKey(Schema.String),
  releaseAt: Schema.optionalKey(Schema.String),
});
export type TrackerDomainPulseHeld = typeof TrackerDomainPulseHeld.Type;

export const TrackerPendingRelease = Schema.Struct({
  id: Schema.String,
  repo: Schema.String,
  commitSha: Schema.String,
  checksHash: Schema.String,
  riskyPaths: Schema.Array(Schema.String),
  summary: Schema.String,
  status: Schema.String,
  requestedAt: Schema.String,
});
export type TrackerPendingRelease = typeof TrackerPendingRelease.Type;

/**
 * Live read of a domain's pulse from `GET /api/v1/domains/{domain}/pulse`.
 * Unlike queued chat deliveries, this read digest omits delivery-only `digestId`/`generation`/`generatedAt`
 * and permits null `orchestrator`, `target`, and `cursor`.
 */
export const TrackerPermissionGrantStatus = Schema.Literals([
  "pending",
  "approved",
  "denied",
  "revoked",
  "expired",
  "exhausted",
]);
export type TrackerPermissionGrantStatus = typeof TrackerPermissionGrantStatus.Type;

export const TrackerPermissionGrantSummary = Schema.Struct({
  id: Schema.String,
  enforcer: Schema.String,
  action: Schema.String,
  resource: Schema.String,
  scopeHash: Schema.String,
  ttlSeconds: Schema.Number,
  maxUses: Schema.NullOr(Schema.Number),
  uses: Schema.Number,
  reason: Schema.String,
  status: TrackerPermissionGrantStatus,
  threadId: Schema.String,
  host: Schema.String,
  domain: Schema.NullOr(Schema.String),
  project: Schema.NullOr(Schema.String),
  projectTitle: Schema.optionalKey(Schema.String),
  threadLink: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  expiresAt: Schema.NullOr(Schema.String),
  decidedBy: Schema.NullOr(Schema.String),
  decidedAt: Schema.NullOr(Schema.String),
  revokedAt: Schema.NullOr(Schema.String),
});
export type TrackerPermissionGrantSummary = typeof TrackerPermissionGrantSummary.Type;

export const TrackerDomainPulseSweepOutcome = Schema.Struct({
  status: Schema.Literals(["completed", "failed", "delivered"]),
  at: Schema.String,
  reason: Schema.optionalKey(Schema.String),
  /** When the sweep's wake was delivered; absent on older hubs. */
  startedAt: Schema.optionalKey(Schema.String),
  /** Tickets moved from triage to an owner since the sweep started. */
  assigned: Schema.optionalKey(Schema.Number),
  /** Tickets still open, reopened or stalled. */
  open: Schema.optionalKey(Schema.Number),
});
export type TrackerDomainPulseSweepOutcome = typeof TrackerDomainPulseSweepOutcome.Type;

export const TrackerPulsePanel = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  source: Schema.Literals(["tickets", "projects", "decisions"]),
  filter: Schema.String.check(Schema.isMaxLength(160)),
});
export const TrackerOutcome = Schema.Struct({
  project: TrackerWorkId,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
  date: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  runs: NonNegativeInt,
  retries: NonNegativeInt,
  delegates: NonNegativeInt,
  tokens: NonNegativeInt,
  usd: Schema.NullOr(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
  partial: Schema.Boolean,
});

export const TrackerDomainPulse = Schema.Struct({
  host: Schema.String,
  hubUrl: Schema.String,
  fetchedAt: Schema.String,
  domain: Schema.String,
  decisionSurface: Schema.Literals(["t3", "hub"]),
  orchestrator: Schema.NullOr(Schema.String),
  target: Schema.NullOr(Schema.Struct({ host: Schema.String, threadId: Schema.String })),
  hash: Schema.String,
  attentionHash: Schema.optionalKey(Schema.String),
  counts: Schema.optionalKey(TrackerDomainPulseCounts),
  /** Full unclipped content fingerprints keyed by `<project>/<cardId>` for exact stale-card checks. */
  cardHashes: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  held: Schema.Array(TrackerDomainPulseHeld),
  /**
   * The hub-wide "Auto-run trains" switch (`trains.json` `autoStart`). Absent on a hub that
   * predates the switch, where the sidebar shows it disabled.
   */
  trainAutoStart: Schema.optionalKey(Schema.Boolean),
  /** Pending risky-release approvals from `GET /api/v1/releases` (`status === "pending"`). */
  pendingReleases: Schema.optionalKey(Schema.Array(TrackerPendingRelease)),
  /** Scoped permission grants in this domain (pending and active approved), if hub supports them. */
  permissionGrants: Schema.optionalKey(Schema.Array(TrackerPermissionGrantSummary)),
  /** Trains, watches and soaks in this domain; absent on older hubs. */
  holds: Schema.optionalKey(TrackerDomainHolds),
  /** True while the domain orchestrator's sweep is pending delivery or actively running. */
  sweepActive: Schema.optionalKey(Schema.Boolean),
  /** With `sweepActive`: `queued` (wake not yet delivered) or `running`. */
  sweepState: Schema.optionalKey(Schema.Literals(["queued", "running"])),
  /** Last completed/failed/delivered sweep outcome when no sweep is active (infra-309). */
  sweepOutcome: Schema.optionalKey(TrackerDomainPulseSweepOutcome),
  /** Active domain tickets (open/owned/claimed/reopened/stalled); absent on older hubs. */
  tickets: Schema.optionalKey(Schema.Array(TrackerDomainPulseTicket)),
  ticketCounts: Schema.optionalKey(TrackerDomainPulseTicketCounts),
  ticketsTruncated: Schema.optionalKey(Schema.Boolean),
  ticketsUnavailable: Schema.optionalKey(Schema.Boolean),
  digest: Schema.Struct({
    insightsIncomplete: Schema.optionalKey(Schema.Boolean),
    panels: Schema.optionalKey(Schema.Array(TrackerPulsePanel).check(Schema.isMaxLength(6))),
    outcomes: Schema.optionalKey(Schema.Array(TrackerOutcome).check(Schema.isMaxLength(12))),
    groupKey: Schema.String,
    title: Schema.String,
    decisions: Schema.Array(TrackerDomainPulseDecision),
    waits: Schema.Array(TrackerDomainPulseWait),
    acknowledgedWaits: Schema.Array(TrackerDomainPulseWait),
    activeProjects: Schema.Array(TrackerDomainPulseActiveProject),
    moved: Schema.Array(Schema.String),
    watching: Schema.Array(Schema.String),
  }),
  cursor: Schema.NullOr(
    Schema.Struct({
      lastPushedAt: Schema.NullOr(Schema.String),
      lastDigestId: Schema.NullOr(Schema.String),
      lastThreadId: Schema.NullOr(Schema.String),
      generation: Schema.Number,
      lastError: Schema.NullOr(Schema.String),
    }),
  ),
});
export type TrackerDomainPulse = typeof TrackerDomainPulse.Type;

export const TrackerGetDomainPulseInput = Schema.Struct({
  domain: TrimmedNonEmptyString.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/)),
});
export type TrackerGetDomainPulseInput = typeof TrackerGetDomainPulseInput.Type;

/**
 * Turns the hub's automatic release-train starts on or off for every domain, and returns
 * the refreshed pulse of the domain the sidebar shows. Run train and release approvals
 * are unaffected.
 */
export const TrackerSetTrainAutoStartInput = Schema.Struct({
  domain: TrimmedNonEmptyString.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/)),
  autoStart: Schema.Boolean,
});
export type TrackerSetTrainAutoStartInput = typeof TrackerSetTrainAutoStartInput.Type;

export const TrackerInvestigateTicketsInput = Schema.Struct({
  domain: TrimmedNonEmptyString.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/)),
});
export type TrackerInvestigateTicketsInput = typeof TrackerInvestigateTicketsInput.Type;

export const TrackerInvestigateTicketsResult = Schema.Struct({
  state: Schema.Literals(["queued", "alreadyRunning", "noOpenTickets", "coolingDown", "blocked"]),
  reason: Schema.NullOr(Schema.String),
  openCount: Schema.Number,
});
export type TrackerInvestigateTicketsResult = typeof TrackerInvestigateTicketsResult.Type;

export const TrackerAnswerDomainCardInput = Schema.Struct({
  domain: TrimmedNonEmptyString.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/)),
  workId: TrackerWorkId,
  cardId: TrimmedNonEmptyString,
  /** The card's optionsHash (`version`) as seen in the pulse, or empty for non-option cards. */
  expectedVersion: Schema.String,
  /** Full unclipped card content fingerprint from `pulse.cardHashes[key]`, when present. */
  expectedFingerprint: Schema.optionalKey(Schema.String),
  /** Displayed card wording/kind snapshot fallback for older hubs without `cardHashes`. */
  expectedTitle: Schema.optionalKey(Schema.String),
  expectedQuestion: Schema.optionalKey(Schema.String),
  expectedKind: Schema.optionalKey(Schema.Literals(["choice", "question", "hub"])),
  status: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["open", "approved", "rejected", "answered"])),
  ),
  option: Schema.optionalKey(Schema.String),
  comment: Schema.String,
  /** When true and Tracker reports `routing: "none"` (e.g. orchestrator's own card), trigger handoff. */
  autoHandoff: Schema.optionalKey(Schema.Boolean),
});
export type TrackerAnswerDomainCardInput = typeof TrackerAnswerDomainCardInput.Type;

export const TrackerAckDomainWaitInput = Schema.Struct({
  domain: TrimmedNonEmptyString.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/)),
  project: TrackerWorkId,
  key: TrimmedNonEmptyString,
  action: Schema.Literals(["acknowledge", "unacknowledge", "done", "reply"]),
  phase: Schema.optionalKey(TrimmedNonEmptyString),
  comment: Schema.optionalKey(Schema.String),
  /** Required stale-check guard for `acknowledge` (matches displayed wait text). */
  text: Schema.optionalKey(Schema.String),
  /** Stale-check guard for `unacknowledge` (matches displayed snooze expiry). */
  acknowledgedUntil: Schema.optionalKey(Schema.String),
});
export type TrackerAckDomainWaitInput = typeof TrackerAckDomainWaitInput.Type;

export const TrackerDoneDecidingInput = Schema.Struct({
  workId: TrackerWorkId,
  /** Every card Eric saw; Done deciding is refused when any of them changed. */
  cards: Schema.Array(TrackerCardSeen),
});
export type TrackerDoneDecidingInput = typeof TrackerDoneDecidingInput.Type;

/**
 * Eric's cancel on one watch. There is no snooze here: he snoozes the T3 conversation,
 * and the tracker relay ends that snooze when the watch fires.
 */
export const TrackerUpdateWatchInput = Schema.Struct({
  workId: TrackerWorkId,
  watch: Schema.String,
  action: Schema.Literals(["cancel"]),
});
export type TrackerUpdateWatchInput = typeof TrackerUpdateWatchInput.Type;

export class TrackerHubError extends Schema.TaggedError<TrackerHubError>()("TrackerHubError", {
  reason: Schema.Literals([
    "unreachable",
    "refused",
    "notFound",
    "invalidResponse",
    "linkChanged",
    "cardChanged",
  ]),
  detail: TrimmedNonEmptyString,
}) {
  override get message(): string {
    return `Tracker hub ${this.reason}: ${this.detail}`;
  }
}
