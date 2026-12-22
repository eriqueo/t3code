import {
  TrackerHubError,
  TrackerPulsePanel,
  TrackerOutcome,
  trackerCardSeen,
  type TrackerAckDomainWaitInput,
  type TrackerAnswerCardInput,
  type TrackerAnswerDomainCardInput,
  type TrackerCardSeen,
  type TrackerDomainPulse,
  type TrackerDomainPulseSweepOutcome,
  type TrackerDoneDecidingInput,
  type TrackerAgentStart,
  type TrackerCreatedSubdomain,
  type TrackerCreateSubdomainInput,
  type TrackerDomainOrchestration,
  type TrackerGetDomainPulseInput,
  type TrackerGetWorkInput,
  type TrackerPlaceThreadInput,
  type TrackerRunTrainInput,
  type TrackerSetTrainAutoStartInput,
  type TrackerInvestigateTicketsInput,
  type TrackerInvestigateTicketsResult,
  type TrackerTrainRun,
  type TrackerLinkedThread,
  type TrackerLinkThreadInput,
  type TrackerPendingRelease,
  type TrackerPermissionGrantStatus,
  type TrackerPermissionGrantSummary,
  type TrackerDomainHolds,
  TrackerTicketActivity,
  type TrackerUnlinkThreadInput,
  type TrackerPortfolio,
  TRACKER_TERMINAL_STATUSES,
  type TrackerUpdateWatchInput,
  type TrackerStartAgentInput,
  type TrackerThreadOwner,
  type TrackerThreadOwnerInput,
  type TrackerWorkDetail,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  changedDomainCard,
  formatHubFailure,
  hubRefusal,
  parseHubJson,
  sameSeen,
  trackerAnswerFields,
  trackerBatchFailure,
  trackerCardFromHub,
  trackerWaitBatch,
} from "@t3tools/shared/trackerHubProtocol";
import * as Cache from "effect/Cache";
import * as Schema from "effect/Schema";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";

const HUB_TIMEOUT = "8 seconds";
// A start waits about 30 s for the relay to name the new thread, then reports it as still starting.
const START_POLLS = 30;
const START_POLL = "1 second";
const DEFAULT_HUB_URL = "http://hwc-work:8765";
// Records the hub will not change again; the Tracker shows work that can still move.
const TERMINAL_STATUSES = TRACKER_TERMINAL_STATUSES;

export interface TrackerAnswerBatch {
  readonly answers: ReadonlyArray<{
    readonly project: string;
    readonly cardId: string;
    readonly optionId: string | null;
    readonly comment: string | null;
    readonly version: string;
    readonly answerId: string;
  }>;
  readonly waitActions: ReadonlyArray<{
    readonly project: string;
    readonly key: string;
    readonly action: TrackerAckDomainWaitInput["action"];
    readonly phase?: string | null;
    readonly text?: string;
    readonly comment?: string | null;
    readonly actionId?: string;
    readonly acknowledgedUntil?: string;
  }>;
}

export interface TrackerDomainStructureIcon {
  readonly name: string;
  readonly color: string;
}

export interface TrackerDomainStructureEntry {
  readonly id: string;
  readonly label: string;
  readonly builtin: boolean;
  readonly configured: boolean;
  readonly retired: boolean;
  readonly live: number;
  readonly closed: number;
  readonly orchestration: string | null;
  readonly icon: TrackerDomainStructureIcon | null;
  readonly repos: ReadonlyArray<string>;
  readonly responsibilities: ReadonlyArray<string>;
}

export interface TrackerStructure {
  readonly revision: string;
  readonly domains: ReadonlyArray<TrackerDomainStructureEntry>;
}

export class TrackerHub extends Context.Service<
  TrackerHub,
  {
    readonly portfolio: Effect.Effect<TrackerPortfolio, TrackerHubError>;
    readonly structure: Effect.Effect<TrackerStructure, TrackerHubError>;
    readonly work: (
      input: TrackerGetWorkInput,
    ) => Effect.Effect<TrackerWorkDetail, TrackerHubError>;
    /** Live read of one domain's pulse (status, active projects, pending decisions, waits). */
    readonly domainPulse: (
      input: TrackerGetDomainPulseInput,
    ) => Effect.Effect<TrackerDomainPulse, TrackerHubError>;
    /** One ticket by id, or null when the hub has none by that id. */
    readonly ticket: (input: {
      readonly id: string;
    }) => Effect.Effect<TrackerTicketSummary | null, TrackerHubError>;
    /**
     * The domains of the live records this host's thread works for, as their conversation or
     * their hidden background thread. Fails when the hub cannot say.
     */
    readonly threadDomains: (input: {
      readonly threadId: string;
    }) => Effect.Effect<ReadonlyArray<string>, TrackerHubError>;
    /**
     * The live Tracker thread that replaced `threadId`, or null when there is no replacement.
     * Fails when the hub cannot establish a destination for a retired thread.
     */
    readonly scheduledTaskSuccessor: (input: {
      readonly threadId: string;
    }) => Effect.Effect<string | null, TrackerHubError>;
    /** Fails when the hub cannot say; an unreachable hub never reads as "owns nothing". */
    readonly threadOwner: (
      input: TrackerThreadOwnerInput,
    ) => Effect.Effect<TrackerThreadOwner, TrackerHubError>;
    /** The hub starts the agent through this host's relay and moves the record to its thread. */
    readonly startAgent: (
      input: TrackerStartAgentInput,
    ) => Effect.Effect<TrackerAgentStart, TrackerHubError>;
    readonly linkThread: (
      input: TrackerLinkThreadInput,
    ) => Effect.Effect<TrackerLinkedThread, TrackerHubError>;
    /** This conversation leaves the record; the hub refuses when another one owns it. */
    readonly unlinkThread: (
      input: TrackerUnlinkThreadInput,
    ) => Effect.Effect<void, TrackerHubError>;
    /** Saves Eric's answer on one card, as the hub's own page does. */
    readonly answerCard: (
      input: TrackerAnswerCardInput,
    ) => Effect.Effect<TrackerWorkDetail, TrackerHubError>;
    /** Saves Eric's answer on a domain pulse decision and returns the refreshed domain pulse. */
    readonly answerDomainCard: (
      input: TrackerAnswerDomainCardInput,
    ) => Effect.Effect<TrackerDomainPulse, TrackerHubError>;
    readonly answerBatch: (input: TrackerAnswerBatch) => Effect.Effect<void, TrackerHubError>;
    /** Acts on an Eric wait and returns the refreshed domain pulse. */
    readonly ackDomainWait: (
      input: TrackerAckDomainWaitInput,
    ) => Effect.Effect<TrackerDomainPulse, TrackerHubError>;
    /** Eric's "Done deciding": the hub queues his answers for the linked conversation. */
    readonly doneDeciding: (
      input: TrackerDoneDecidingInput,
    ) => Effect.Effect<TrackerWorkDetail, TrackerHubError>;
    /** Eric's cancel on a watch, as the hub's own page does. */
    readonly updateWatch: (
      input: TrackerUpdateWatchInput,
    ) => Effect.Effect<TrackerWorkDetail, TrackerHubError>;
    /** Files a conversation: the record it owns moves, otherwise the hub places it. */
    readonly placeThread: (input: TrackerPlaceThreadInput) => Effect.Effect<void, TrackerHubError>;
    /** Asks the hub host to start a repository's release train now. */
    readonly runTrain: (
      input: TrackerRunTrainInput,
    ) => Effect.Effect<TrackerTrainRun, TrackerHubError>;
    /** Turns the hub-wide automatic train starts on or off; returns the refreshed domain pulse. */
    readonly setTrainAutoStart: (
      input: TrackerSetTrainAutoStartInput,
    ) => Effect.Effect<TrackerDomainPulse, TrackerHubError>;
    /** Triggers an immediate ticket-investigation sweep on a domain's orchestrator. */
    readonly investigateTickets: (
      input: TrackerInvestigateTicketsInput,
    ) => Effect.Effect<TrackerInvestigateTicketsResult, TrackerHubError>;
    /** Adds a subdomain to the hub's structure; one already listed is reused. */
    readonly createSubdomain: (
      input: TrackerCreateSubdomainInput,
    ) => Effect.Effect<TrackerCreatedSubdomain, TrackerHubError>;
  }
>()("t3/tracker/TrackerHub") {}

type Json = Readonly<Record<string, unknown>>;

const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);
const text = (value: unknown): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
const textOrNull = (value: unknown): string | null => {
  const read = text(value);
  return read === "" ? null : read;
};
const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const progressOf = (value: unknown) => {
  const progress = record(value);
  return { done: count(progress.done), total: count(progress.total) };
};
const orchestrationOf = (value: unknown): TrackerDomainOrchestration | null =>
  value === "manual" || value === "driver" || value === "orchestrated" ? value : null;

export interface HubPortfolioSources {
  readonly portfolio: unknown;
  readonly attention: unknown;
  readonly observations: unknown;
}

export interface HubReadContext {
  readonly host: string;
  readonly hubUrl: string;
  readonly fetchedAt: string;
}

/** The hub's portfolio, attention and per-host link routes as one view. */
export const portfolioFromHub = (
  sources: HubPortfolioSources,
  context: HubReadContext,
): TrackerPortfolio => {
  const portfolio = record(sources.portfolio);
  const domainMeta = new Map<
    string,
    {
      readonly orchestration: TrackerDomainOrchestration | null;
      readonly orchestratorRecord: string | null;
      readonly routinePauseUntil: string | null;
    }
  >();
  for (const domain of list(portfolio.domains).map(record)) {
    const id = text(domain.id);
    if (id === "") continue;
    const policy = record(domain.policy);
    domainMeta.set(id, {
      orchestration: orchestrationOf(domain.orchestration),
      orchestratorRecord: textOrNull(domain.orchestratorRecord),
      routinePauseUntil:
        textOrNull(policy.routinePauseUntil) ?? textOrNull(domain.routinePauseUntil),
    });
  }
  const works = Object.values(record(portfolio.projects))
    .map(record)
    .filter((work) => !TERMINAL_STATUSES.has(text(work.status)))
    .map((work) => ({
      id: text(work.id),
      title: text(work.title).trim() || text(work.id),
      goal: text(work.goal),
      ...optionalTexts(work, ["pulseState", "tagline"]),
      domain: textOrNull(work.domain),
      status: text(work.status),
      state: text(work.state),
      openCards: count(work.open),
      waitingOnYou: text(work.pulseState)
        ? work.pulseState === "waiting-on-eric"
        : work.waitingOnEric === true || count(work.open) > 0,
      overdue: work.overdue === true,
      lastWork: textOrNull(work.lastWork),
      progress: progressOf(work.progress),
      standing: work.standing === true,
    }))
    .filter((work) => work.id !== "");
  const shown = new Set(works.map((work) => work.id));
  const automationRaw = record(portfolio.automation);
  const automation =
    typeof automationRaw.enabled === "boolean"
      ? {
          enabled: automationRaw.enabled,
          ...(typeof automationRaw.weeklyTokensUsed === "number"
            ? { weeklyTokensUsed: automationRaw.weeklyTokensUsed }
            : {}),
          ...(typeof automationRaw.weeklyTokensCap === "number"
            ? { weeklyTokensCap: automationRaw.weeklyTokensCap }
            : {}),
          ...(typeof automationRaw.weeklyAttemptsUsed === "number"
            ? { weeklyAttemptsUsed: automationRaw.weeklyAttemptsUsed }
            : {}),
          ...(typeof automationRaw.weeklyAttemptsCap === "number"
            ? { weeklyAttemptsCap: automationRaw.weeklyAttemptsCap }
            : {}),
        }
      : undefined;
  return {
    ...context,
    today: text(portfolio.today),
    liveCap: typeof portfolio.liveCap === "number" ? portfolio.liveCap : null,
    liveProjects: count(record(portfolio.counts).projects),
    ...(automation === undefined ? {} : { automation }),
    domains: list(portfolio.groups)
      .map(record)
      .map((group) => {
        const id = text(group.domain) || text(group.group);
        const meta = domainMeta.get(id);
        const routinePauseUntil =
          textOrNull(record(group.policy).routinePauseUntil) ??
          textOrNull(group.routinePauseUntil) ??
          meta?.routinePauseUntil ??
          null;
        return {
          id,
          label: text(group.label) || text(group.domain),
          colour: textOrNull(group.colour),
          orchestration: orchestrationOf(group.orchestration) ?? meta?.orchestration ?? null,
          orchestratorRecord:
            textOrNull(group.orchestratorRecord) ?? meta?.orchestratorRecord ?? null,
          ...(routinePauseUntil === null ? {} : { routinePauseUntil }),
          count: count(group.count),
          needYou: count(group.needYou),
          subdomains: list(group.subdomains)
            .map(record)
            .map((sub) => ({
              id: textOrNull(sub.id),
              label: text(sub.label),
              workIds: list(sub.projects)
                .map(text)
                .filter((workId) => shown.has(workId)),
            })),
          workIds: list(group.projects)
            .map(text)
            .filter((workId) => shown.has(workId)),
        };
      }),
    works,
    attention: list(record(sources.attention).cards)
      .map(record)
      .map((card) => ({
        key: text(card.key),
        workId: text(card.project),
        workTitle: text(card.projectTitle),
        title: text(card.title),
        kind: text(card.kind),
        due: textOrNull(card.due),
        expired: card.expired === true,
      }))
      .filter((card) => card.key !== "" && card.workId !== ""),
    links: list(record(sources.observations).targets)
      .map(record)
      .map((target) => ({ workId: text(target.project), threadId: text(target.threadId) }))
      .filter((link) => link.workId !== "" && link.threadId !== ""),
    threads: threadRecords(portfolio, context.host),
    // Only a hub that answers `placements` can file a conversation; an older one would refuse
    // the move, so its portfolio offers no destinations and "Move to" stays hidden.
    ...("placements" in portfolio ? { catalogue: catalogueFromHub(portfolio) } : {}),
  };
};

const catalogueFromHub = (portfolio: Json): NonNullable<TrackerPortfolio["catalogue"]> =>
  list(portfolio.domains)
    .map(record)
    .map((domain) => ({
      id: text(domain.id),
      label: text(domain.label) || text(domain.id),
      subdomains: list(domain.subdomains)
        .map(record)
        .map((sub) => ({ id: text(sub.id), label: text(sub.label) || text(sub.id) }))
        .filter((sub) => sub.id !== ""),
    }))
    .filter((domain) => domain.id !== "" && domain.subdomains.length > 0);

/**
 * Each conversation on `host` with the record it owns, so the sidebar can group by domain.
 * Finished records count too: their conversation is still tracked work, not loose. A thread
 * that owns several records takes the first that can still move, else the first finished.
 */
const threadRecords = (portfolio: Json, host: string): TrackerPortfolio["threads"] => {
  const labels = new Map<string, string>();
  for (const group of list(portfolio.groups).map(record)) {
    labels.set(text(group.domain) || text(group.group), text(group.label));
  }
  // The hub's domain list names every domain, including ones no live record uses.
  for (const domain of list(portfolio.domains).map(record)) {
    labels.set(text(domain.id), text(domain.label));
  }
  const chosen = new Map<string, { live: boolean; entry: TrackerPortfolio["threads"][number] }>();
  for (const work of Object.values(record(portfolio.projects)).map(record)) {
    const thread = record(work.thread);
    const threadId = text(thread.threadId);
    const domain = text(work.domain);
    if (threadId === "" || text(thread.host) !== host || text(work.id) === "" || domain === "") {
      continue;
    }
    const live = !TERMINAL_STATUSES.has(text(work.status));
    const current = chosen.get(threadId);
    if (current !== undefined && (current.live || !live)) continue;
    const workTitle = text(work.title).trim();
    chosen.set(threadId, {
      live,
      entry: {
        threadId,
        workId: text(work.id),
        ...(workTitle ? { workTitle } : {}),
        domain,
        domainLabel: labels.get(domain) || domain,
        subdomain: textOrNull(work.subdomain),
        folder: textOrNull(work.folder),
      },
    });
  }
  // A placement files a conversation that owns no record; a record always wins.
  for (const placement of list(portfolio.placements).map(record)) {
    const threadId = text(placement.threadId);
    const domain = text(placement.domain);
    if (threadId === "" || text(placement.host) !== host || domain === "" || chosen.has(threadId)) {
      continue;
    }
    chosen.set(threadId, {
      live: true,
      entry: {
        threadId,
        workId: null,
        domain,
        domainLabel: labels.get(domain) || domain,
        subdomain: textOrNull(placement.subdomain),
        folder: null,
      },
    });
  }
  return [...chosen.values()].map(({ entry }) => entry);
};

/**
 * The record `threadId` on `host` owns, live first, whatever its domain: the hub refuses a
 * placement for any owned thread, so a record with no domain must still be the one that moves.
 */
const recordOwning = (portfolio: Json, host: string, threadId: string): string | null => {
  let finished: string | null = null;
  for (const work of Object.values(record(portfolio.projects)).map(record)) {
    const thread = record(work.thread);
    if (text(thread.threadId) !== threadId || text(thread.host) !== host || text(work.id) === "")
      continue;
    if (!TERMINAL_STATUSES.has(text(work.status))) return text(work.id);
    finished ??= text(work.id);
  }
  return finished;
};

// The hub's subdomain id rule: 2 to 24 characters, a letter first, then letters, digits or -.
const subdomainIdFromLabel = (label: string): string | null => {
  const id = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return /^[a-z][a-z0-9-]{1,23}$/.test(id) ? id : null;
};

/**
 * Linked work normally uses its record id as its thread title. SR gauntlet threads
 * retain the customer and issue title selected when they are filed.
 */
export const linkedWorkTitles = (
  portfolio: Pick<TrackerPortfolio, "threads">,
): ReadonlyMap<string, string> =>
  new Map(
    portfolio.threads.flatMap((entry) => {
      const supportCase =
        entry.domain === "datax" &&
        entry.subdomain === "support" &&
        entry.workId?.startsWith("sr-");
      return entry.workId === null || supportCase ? [] : [[entry.threadId, entry.workId] as const];
    }),
  );

/**
 * The last thread-to-work-title map the hub gave this host. Title generation reads it so a
 * linked thread keeps its work's title; the default knows no links.
 */
export class LinkedWorkTitles extends Context.Reference<{
  readonly titleFor: (threadId: string) => string | undefined;
  readonly replace: (titles: ReadonlyMap<string, string>) => void;
}>("t3/tracker/LinkedWorkTitles", {
  defaultValue: () => ({ titleFor: () => undefined, replace: () => undefined }),
}) {}

export const layerLinkedWorkTitles = Layer.sync(LinkedWorkTitles, () => {
  let current: ReadonlyMap<string, string> = new Map();
  return {
    titleFor: (threadId) => current.get(threadId),
    replace: (titles) => {
      current = titles;
    },
  };
});

const linkedThreadFromHub = (value: unknown): TrackerLinkedThread | null => {
  const thread = record(value);
  const threadId = text(thread.threadId);
  return threadId === ""
    ? null
    : {
        host: text(thread.host),
        threadId,
        title: text(thread.title),
        linkedAt: textOrNull(thread.linkedAt),
      };
};

/** The hub's project view; `null` when the body is not a project record. */
export const workFromHub = (value: unknown, context: HubReadContext): TrackerWorkDetail | null => {
  const work = record(value);
  const id = text(work.project);
  if (id === "") return null;
  const clock = record(work.clock);
  const allCards = list(work.cards).map(record);
  const cards = allCards.filter((card) => card.screen == null);
  return {
    ...context,
    id,
    title: text(work.title) || id,
    goal: text(work.goal),
    tagline: text(work.tagline),
    ...(cards.length < allCards.length ? { hasScreenedCards: true } : {}),
    ...optionalTexts(work, ["pulseState", "statusState", "statusSummary", "statusAt"]),
    overdue: clock.overdue === true,
    domain: textOrNull(work.domain),
    // The hub stores no status on a record that was never parked or closed.
    status: text(work.status) || "active",
    updated: textOrNull(work.updated),
    lastWork: textOrNull(clock.lastWork),
    waitingOnYou: text(work.pulseState)
      ? work.pulseState === "waiting-on-eric"
      : clock.waitingOnEric === true || cards.some((card) => text(card.status) === "open"),
    progress: progressOf(clock.progress),
    phases: list(work.phases)
      .map(record)
      .map((phase) => {
        const rawGate = textOrNull(phase.gate);
        const gate = rawGate === "auto" || rawGate === "review" ? rawGate : null;
        return {
          id: text(phase.id),
          title: text(phase.title),
          status: text(phase.status),
          planned: textOrNull(phase.planned),
          done: textOrNull(phase.done),
          terminal: phase.terminal === true,
          wait: textOrNull(record(phase.wait).ask ?? record(phase.wait).what ?? phase.wait),
          detail: textOrNull(phase.detail),
          check: textOrNull(phase.check),
          gate,
          budget: textOrNull(phase.budget),
        };
      }),
    cards: cards.map(trackerCardFromHub),
    briefs: list(work.briefs)
      .map(record)
      .map((brief) => ({
        id: text(brief.id),
        kind: text(brief.kind),
        title: text(brief.title),
        summary: text(brief.summary),
        // Older briefs carry a full timestamp; the day is what the views show.
        date: textOrNull(brief.date)?.slice(0, 10) ?? null,
        fixed: list(brief.fixed)
          .map(record)
          .map((item) => ({ title: text(item.title).trim(), detail: text(item.detail).trim() }))
          .filter((item) => item.title && item.detail),
        wrong: list(brief.wrong).map((entry) => text(entry) || text(record(entry).title)),
      })),
    docs: list(work.docs)
      .map(record)
      .map((doc) => ({ label: text(doc.label) || text(doc.path), path: text(doc.path) }))
      .filter((doc) => doc.path !== ""),
    needsReview: needsReviewFromHub(work.freshness),
    // Tracker K8: entries the train has not taken yet (result state "ready").
    trains: list(work.ready)
      .map(record)
      .filter((entry) => text(record(entry.result).state) === "ready" && text(entry.repo) !== "")
      .map((entry) => ({
        repo: text(entry.repo),
        check: text(entry.check),
        waiting: count(entry.waiting),
      })),
    // Tracker watches: the hub lists those not yet done. A hub without them sends none.
    watches: list(work.watches)
      .map(record)
      .filter((entry) => text(entry.id) !== "")
      .map((entry) => ({
        id: text(entry.id),
        ...optionalTexts(entry, ["kind", "ticket", "project", "phase", "served"]),
        repo: text(entry.repo),
        number: count(entry.number),
        branch: textOrNull(entry.branch),
        note: text(entry.note),
        snoozedUntil: entry.snoozed === true ? textOrNull(entry.snoozedUntil) : null,
        delivery: textOrNull(entry.delivery),
      })),
    thread: linkedThreadFromHub(record(work.handoff).thread),
    closeRefusal: textOrNull(work.closeRefusal),
    folder: textOrNull(work.folder),
    // The hub's own list; an older hub sends none, which is not the same as an empty list.
    ...(Array.isArray(work.actions)
      ? {
          actions: list(work.actions)
            .map(record)
            .map((action) => ({
              id: text(action.id),
              label: text(action.label),
              confirm: textOrNull(action.confirm),
              message: text(action.message),
            }))
            .filter((action) => action.id !== "" && action.message !== ""),
        }
      : {}),
    handoff: handoffFromHub(work.handoff),
  };
};

const isPulseProjectState = (
  value: string,
): value is TrackerDomainPulse["digest"]["activeProjects"][number]["state"] =>
  value === "running" ||
  value === "waiting-on-eric" ||
  value === "blocked" ||
  value === "pr-watch" ||
  value === "hold" ||
  value === "idle";

const isPulseDecisionKind = (
  value: string,
): value is TrackerDomainPulse["digest"]["decisions"][number]["kind"] =>
  value === "choice" || value === "question" || value === "hub";

const waitActionFromHub = (
  value: unknown,
): TrackerDomainPulse["digest"]["waits"][number]["action"] | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = record(value);
  const kind = text(raw.kind);
  const why = text(raw.why);
  if (why === "") return null;
  const context = textOrNull(raw.context);
  if (kind === "terminal") {
    const command = text(raw.command);
    if (command === "") return null;
    const url = textOrNull(raw.url);
    const steps = list(raw.steps)
      .map(text)
      .filter((step) => step !== "");
    return {
      kind: "terminal",
      command,
      why,
      ...(url === null ? {} : { url }),
      ...(steps.length === 0 ? {} : { steps }),
      ...(context === null ? {} : { context }),
    };
  }
  if (kind === "browser") {
    const url = text(raw.url);
    const steps = list(raw.steps)
      .map(text)
      .filter((step) => step !== "");
    if (url === "" || steps.length === 0) return null;
    return {
      kind: "browser",
      url,
      steps,
      why,
      ...(context === null ? {} : { context }),
    };
  }
  if (kind === "errand") {
    return {
      kind: "errand",
      why,
      ...(context === null ? {} : { context }),
    };
  }
  return null;
};

const pulseWaitFromHub = (raw: Json): TrackerDomainPulse["digest"]["waits"][number] => {
  const key = textOrNull(raw.key);
  const project = textOrNull(raw.project);
  const projectTitle = textOrNull(raw.projectTitle);
  const phase = textOrNull(raw.phase);
  const on = textOrNull(raw.on);
  const need = textOrNull(raw.need);
  const where = textOrNull(raw.where);
  const action = waitActionFromHub(raw.action);
  const due = textOrNull(raw.due);
  const severity = raw.severity === "red" || raw.severity === "amber" ? raw.severity : null;
  const acknowledgedUntil = textOrNull(raw.acknowledgedUntil);
  const link = textOrNull(raw.link);
  const url = textOrNull(raw.url);
  return {
    text: text(raw.text),
    ...(key === null ? {} : { key }),
    ...(project === null ? {} : { project }),
    ...(projectTitle === null ? {} : { projectTitle }),
    ...(phase === null ? {} : { phase }),
    ...(on === null ? {} : { on }),
    ...(need === null ? {} : { need }),
    ...(where === null ? {} : { where }),
    ...(action == null ? {} : { action }),
    ...(due === null ? {} : { due }),
    ...(severity === null ? {} : { severity }),
    ...(acknowledgedUntil === null ? {} : { acknowledgedUntil }),
    ...(link === null ? {} : { link }),
    ...(url === null ? {} : { url }),
  };
};

const pendingReleasesFromHub = (value: unknown): ReadonlyArray<TrackerPendingRelease> =>
  list(record(value).pending)
    .map(record)
    .filter((entry) => text(entry.status) === "pending" && text(entry.id) !== "")
    .map((entry) => ({
      id: text(entry.id),
      repo: text(entry.repo),
      commitSha: text(entry.commitSha),
      checksHash: text(entry.checksHash),
      riskyPaths: list(entry.riskyPaths)
        .map(text)
        .filter((path) => path !== ""),
      summary: text(entry.summary),
      status: text(entry.status),
      requestedAt: text(entry.requestedAt),
    }));

const PERMISSION_GRANT_STATUSES = new Set<TrackerPermissionGrantStatus>([
  "pending",
  "approved",
  "denied",
  "revoked",
  "expired",
  "exhausted",
]);

const grantIsoTime = (value: unknown): string | null => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return DateTime.formatIso(DateTime.makeUnsafe(value * 1000));
  }
  return textOrNull(value);
};

const permissionGrantsFromHub = (
  value: unknown,
): ReadonlyArray<TrackerPermissionGrantSummary> | null => {
  if (!Array.isArray(value)) return null;
  const out: Array<TrackerPermissionGrantSummary> = [];
  for (const rawEntry of value) {
    const entry = record(rawEntry);
    const id = textOrNull(entry.grantId) ?? textOrNull(entry.id);
    if (id === null) continue;
    const rawStatus = text(entry.status);
    const status: TrackerPermissionGrantStatus = PERMISSION_GRANT_STATUSES.has(
      rawStatus as TrackerPermissionGrantStatus,
    )
      ? (rawStatus as TrackerPermissionGrantStatus)
      : "pending";
    const approvedAt = grantIsoTime(entry.approvedAt);
    const deniedAt = grantIsoTime(entry.deniedAt);
    const revokedAt = grantIsoTime(entry.revokedAt);
    const projectTitle = textOrNull(entry.projectTitle);
    const threadLink = textOrNull(entry.threadLink);
    out.push({
      id,
      enforcer: text(entry.enforcer),
      action: text(entry.action),
      resource: text(entry.resource),
      scopeHash: text(entry.scopeHash),
      ttlSeconds: count(entry.ttlSeconds),
      maxUses: typeof entry.maxUses === "number" ? entry.maxUses : null,
      uses: count(entry.uses),
      reason: text(entry.reason),
      status,
      threadId: text(entry.threadId),
      host: text(entry.host),
      domain: textOrNull(entry.domain),
      project: textOrNull(entry.project),
      ...(projectTitle === null ? {} : { projectTitle }),
      ...(threadLink === null ? {} : { threadLink }),
      createdAt: grantIsoTime(entry.createdAt) ?? DateTime.formatIso(DateTime.makeUnsafe(0)),
      expiresAt: grantIsoTime(entry.expiresAt),
      decidedBy: textOrNull(entry.decidedBy),
      decidedAt: approvedAt ?? deniedAt ?? revokedAt,
      revokedAt,
    });
  }
  return out;
};

const isTicketActivity = Schema.is(TrackerTicketActivity);

/** Copies each named field that is a non-empty string. */
const optionalTexts = <K extends string>(
  entry: Record<string, unknown>,
  keys: ReadonlyArray<K>,
): Partial<Record<K, string>> => {
  const out: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = textOrNull(entry[key]);
    if (value !== null) out[key] = value;
  }
  return out;
};

/** The pulse's `holds` (trains, watches, soaks), or `null` on a hub that predates it. */
const holdsFromHub = (value: unknown): TrackerDomainHolds | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = record(value);
  const trains = list(raw.trains)
    .map(record)
    .filter((train) => text(train.repo) !== "")
    .map((train) => ({
      repo: text(train.repo),
      ...optionalTexts(train, ["start", "oldestAt"] as const),
      ...(typeof train.idleWaitSeconds === "number"
        ? { idleWaitSeconds: train.idleWaitSeconds }
        : {}),
      ...(train.turnsUnknown === true ? { turnsUnknown: true } : {}),
      ...(typeof train.threshold === "number" ? { threshold: train.threshold } : {}),
      ...(typeof train.maxWaitHours === "number" ? { maxWaitHours: train.maxWaitHours } : {}),
      ...(typeof train.autoStart === "boolean" ? { autoStart: train.autoStart } : {}),
      waiting: count(train.waiting),
      inFlight: count(train.inFlight),
      items: list(train.items)
        .map(record)
        .filter((item) => text(item.item) !== "")
        .map((item) => ({
          state: item.state === "in-flight" ? ("in-flight" as const) : ("waiting" as const),
          item: text(item.item),
          title: text(item.title) || text(item.item),
          ...optionalTexts(item, [
            "branch",
            "head",
            "check",
            "requires",
            "at",
            "since",
            "ownerTitle",
            "link",
          ] as const),
          ...(Array.isArray(item.hosts)
            ? {
                hosts: list(item.hosts)
                  .map(text)
                  .filter((host) => host !== ""),
              }
            : {}),
          ...(typeof item.ageSec === "number" ? { ageSec: item.ageSec } : {}),
          ...optionalTexts(item, ["runId"] as const),
          ...(typeof item.retryOf === "object" &&
          item.retryOf !== null &&
          !Array.isArray(item.retryOf)
            ? {
                retryOf: optionalTexts(record(item.retryOf), [
                  "state",
                  "head",
                  "reason",
                  "runId",
                  "at",
                ] as const),
              }
            : {}),
        })),
    }));
  const rawRun = record(raw.trainRun);
  const trainRun =
    text(rawRun.train) === ""
      ? null
      : {
          train: text(rawRun.train),
          ...optionalTexts(rawRun, ["id", "startedAt", "stage", "stageAt"] as const),
        };
  const trainDrops = list(raw.trainDrops)
    .map(record)
    .filter((drop) => text(drop.item) !== "" && text(drop.repo) !== "")
    .map((drop) => ({
      state: text(drop.state) || "dropped",
      item: text(drop.item),
      title: text(drop.title) || text(drop.item),
      repo: text(drop.repo),
      ...optionalTexts(drop, ["branch", "head", "reason", "runId", "at", "link"] as const),
      ...(typeof drop.ageSec === "number" ? { ageSec: drop.ageSec } : {}),
    }));
  const watches = list(raw.watches)
    .map(record)
    .filter((watch) => text(watch.id) !== "" && text(watch.item) !== "")
    .map((watch) => ({
      id: text(watch.id),
      kind: text(watch.kind),
      item: text(watch.item),
      itemTitle: text(watch.itemTitle) || text(watch.item),
      ...optionalTexts(watch, [
        "repo",
        "branch",
        "served",
        "ticket",
        "project",
        "phase",
        "note",
        "fromProject",
        "at",
        "snoozedUntil",
        "fired",
        "ownerTitle",
        "host",
        "url",
        "link",
      ] as const),
      ...(typeof watch.number === "number" ? { number: watch.number } : {}),
      ...(watch.unlinked === true ? { unlinked: true } : {}),
    }));
  const soaks = list(raw.soaks)
    .map(record)
    .filter((soak) => text(soak.project) !== "")
    .map((soak) => ({
      project: text(soak.project),
      projectTitle: text(soak.projectTitle) || text(soak.project),
      on: text(soak.on) || "external",
      ...optionalTexts(soak, [
        "phase",
        "phaseTitle",
        "ask",
        "since",
        "until",
        "where",
        "check",
        "gate",
        "budget",
        "link",
      ] as const),
      ...(soak.severity === "red" || soak.severity === "amber"
        ? { severity: soak.severity as "red" | "amber" }
        : {}),
      ...(Array.isArray(soak.next)
        ? {
            next: list(soak.next)
              .map(record)
              .map((step) =>
                optionalTexts(step, [
                  "id",
                  "title",
                  "status",
                  "check",
                  "gate",
                  "on",
                  "until",
                ] as const),
              ),
          }
        : {}),
    }));
  return {
    trains,
    watches,
    soaks,
    ...(raw.watchesTruncated === true ? { watchesTruncated: true } : {}),
    ...(raw.soaksTruncated === true ? { soaksTruncated: true } : {}),
    ...(trainRun === null ? {} : { trainRun }),
    ...(trainDrops.length === 0 ? {} : { trainDrops }),
  };
};

/** The hub's live domain pulse read (`GET /api/v1/domains/{domain}/pulse`), or `null` if malformed. */
/** The hub's last-sweep outcome, kept only when its status and time are present. */
function sweepOutcomeOf(value: unknown): { sweepOutcome?: TrackerDomainPulseSweepOutcome } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const status = raw.status;
  if (status !== "completed" && status !== "failed" && status !== "delivered") return {};
  if (typeof raw.at !== "string" || raw.at.trim() === "") return {};
  const reason = typeof raw.reason === "string" ? raw.reason.trim() : "";
  const startedAt = typeof raw.startedAt === "string" ? raw.startedAt.trim() : "";
  const tally = (n: unknown) =>
    typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : undefined;
  const assigned = tally(raw.assigned);
  const open = tally(raw.open);
  return {
    sweepOutcome: {
      status,
      at: raw.at,
      ...(reason !== "" ? { reason } : {}),
      ...(startedAt !== "" ? { startedAt } : {}),
      ...(assigned !== undefined ? { assigned } : {}),
      ...(open !== undefined ? { open } : {}),
    },
  };
}

const decodePanel = Schema.decodeUnknownOption(TrackerPulsePanel);
const decodeOutcome = Schema.decodeUnknownOption(TrackerOutcome);

// Bound validation work even for malformed responses. Invalid rows don't consume display slots.
function insightRows<A>(
  raw: unknown,
  limit: number,
  decode: (row: unknown) => { _tag: "Some"; value: A } | { _tag: "None" },
) {
  const rows: A[] = [];
  const source = list(raw);
  for (const row of source.slice(0, 64)) {
    const decoded = decode(row);
    if (decoded._tag === "Some") rows.push(decoded.value);
    if (rows.length === limit) break;
  }
  return {
    rows,
    incomplete: raw !== undefined && (!Array.isArray(raw) || rows.length !== source.length),
  };
}

export const domainPulseFromHub = (
  value: unknown,
  context: HubReadContext,
): TrackerDomainPulse | null => {
  const raw = record(value);
  const domain = text(raw.domain);
  if (domain === "") return null;
  const digestRaw = record(raw.digest);
  const panels = insightRows(digestRaw.panels, 6, decodePanel);
  const outcomes = insightRows(digestRaw.outcomes, 12, decodeOutcome);
  const targetRaw = raw.target === null || raw.target === undefined ? null : record(raw.target);
  const target =
    targetRaw !== null && text(targetRaw.host) !== "" && text(targetRaw.threadId) !== ""
      ? { host: text(targetRaw.host), threadId: text(targetRaw.threadId) }
      : null;
  const cursorRaw = raw.cursor === null || raw.cursor === undefined ? null : record(raw.cursor);
  const cursor =
    cursorRaw === null
      ? null
      : {
          lastPushedAt: textOrNull(cursorRaw.lastPushedAt),
          lastDigestId: textOrNull(cursorRaw.lastDigestId),
          lastThreadId: textOrNull(cursorRaw.lastThreadId),
          generation: count(cursorRaw.generation),
          lastError: textOrNull(cursorRaw.lastError),
        };
  const countsRaw =
    typeof raw.counts === "object" && raw.counts !== null && !Array.isArray(raw.counts)
      ? record(raw.counts)
      : null;
  const ticketCountsRaw =
    typeof raw.ticketCounts === "object" &&
    raw.ticketCounts !== null &&
    !Array.isArray(raw.ticketCounts)
      ? record(raw.ticketCounts)
      : null;
  const holds = holdsFromHub(raw.holds);
  const permissionGrants = permissionGrantsFromHub(raw.permissionGrants);
  const tickets = Array.isArray(raw.tickets)
    ? list(raw.tickets)
        .map(record)
        .filter((entry) => text(entry.id) !== "")
        .map((entry) => {
          const kind = textOrNull(entry.kind);
          const anchor = textOrNull(entry.anchor);
          const check = textOrNull(entry.check);
          const owner = textOrNull(entry.owner);
          const ownerLink = textOrNull(entry.ownerLink);
          const host = textOrNull(entry.host);
          const url = textOrNull(entry.url);
          const revision = textOrNull(entry.revision);
          const updatedAt = textOrNull(entry.updatedAt);
          const ownerSummary = textOrNull(entry.ownerSummary);
          const activity = entry.activity;
          return {
            ...(isTicketActivity(activity) ? { activity } : {}),
            ...(ownerSummary === null ? {} : { ownerSummary }),
            id: text(entry.id),
            status: text(entry.status) || "open",
            title: text(entry.title),
            ...(kind === null ? {} : { kind }),
            ...(anchor === null ? {} : { anchor }),
            ...(check === null ? {} : { check }),
            ...(owner === null ? {} : { owner }),
            ...(ownerLink === null ? {} : { ownerLink }),
            ...(host === null ? {} : { host }),
            ...(url === null ? {} : { url }),
            ...(entry.urgent === true ? { urgent: true } : {}),
            ...(revision === null ? {} : { revision }),
            ...(typeof entry.attempts === "number" ? { attempts: entry.attempts } : {}),
            ...(updatedAt === null ? {} : { updatedAt }),
          };
        })
    : null;
  return {
    ...context,
    domain,
    decisionSurface: raw.decisionSurface === "t3" ? "t3" : "hub",
    orchestrator: textOrNull(raw.orchestrator),
    target,
    hash: text(raw.hash),
    ...(typeof raw.attentionHash === "string" ? { attentionHash: raw.attentionHash } : {}),
    ...(typeof raw.trainAutoStart === "boolean" ? { trainAutoStart: raw.trainAutoStart } : {}),
    ...(raw.sweepActive === true ? { sweepActive: true } : {}),
    ...(raw.sweepActive === true && (raw.sweepState === "queued" || raw.sweepState === "running")
      ? { sweepState: raw.sweepState as "queued" | "running" }
      : {}),
    ...(raw.sweepActive !== true ? sweepOutcomeOf(raw.sweepOutcome) : {}),
    ...(holds === null ? {} : { holds }),
    ...(permissionGrants === null ? {} : { permissionGrants }),
    ...(tickets === null ? {} : { tickets }),
    ...(raw.ticketsTruncated === true ? { ticketsTruncated: true } : {}),
    ...(raw.ticketsUnavailable === true ? { ticketsUnavailable: true } : {}),
    ...(ticketCountsRaw === null
      ? {}
      : {
          ticketCounts: {
            open: count(ticketCountsRaw.open),
            owned: count(ticketCountsRaw.owned),
            claimed: count(ticketCountsRaw.claimed),
            ...(typeof ticketCountsRaw.reopened === "number"
              ? { reopened: count(ticketCountsRaw.reopened) }
              : {}),
            ...(typeof ticketCountsRaw.stalled === "number"
              ? { stalled: count(ticketCountsRaw.stalled) }
              : {}),
            ...(typeof ticketCountsRaw.blocked === "number"
              ? { blocked: count(ticketCountsRaw.blocked) }
              : {}),
            ...(typeof ticketCountsRaw.urgent === "number"
              ? { urgent: count(ticketCountsRaw.urgent) }
              : {}),
            ...(typeof ticketCountsRaw.total === "number"
              ? { total: count(ticketCountsRaw.total) }
              : {}),
            ...(typeof ticketCountsRaw.activity === "object" &&
            ticketCountsRaw.activity !== null &&
            !Array.isArray(ticketCountsRaw.activity)
              ? {
                  activity: Object.fromEntries(
                    Object.entries(ticketCountsRaw.activity as Record<string, unknown>)
                      .filter(([key]) => isTicketActivity(key))
                      .map(([key, value]) => [key, count(value)]),
                  ),
                }
              : {}),
          },
        }),
    ...(raw.cardHashes !== null &&
    typeof raw.cardHashes === "object" &&
    !Array.isArray(raw.cardHashes)
      ? {
          cardHashes: Object.fromEntries(
            Object.entries(raw.cardHashes as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          ),
        }
      : {}),
    ...(countsRaw === null
      ? {}
      : {
          counts: {
            active: count(countsRaw.active),
            running: count(countsRaw.running),
            waitingOnEric: count(countsRaw.waitingOnEric),
            blocked: count(countsRaw.blocked),
            prWatch: count(countsRaw.prWatch),
            hold: count(countsRaw.hold),
            idle: count(countsRaw.idle),
          },
        }),
    held: list(raw.held)
      .map(record)
      .filter((entry) => text(entry.askKey) !== "")
      .map((entry) => {
        const heldAt = textOrNull(entry.heldAt);
        const releaseAt = textOrNull(entry.releaseAt);
        return {
          project: text(entry.project),
          askKey: text(entry.askKey),
          title: text(entry.title),
          ...(heldAt === null ? {} : { heldAt }),
          ...(releaseAt === null ? {} : { releaseAt }),
        };
      }),
    digest: {
      ...(Array.isArray(digestRaw.panels) ? { panels: panels.rows } : {}),
      ...(Array.isArray(digestRaw.outcomes) ? { outcomes: outcomes.rows } : {}),
      ...(panels.incomplete || outcomes.incomplete ? { insightsIncomplete: true } : {}),
      groupKey: text(digestRaw.groupKey) || `domain-pulse:${domain}`,
      title: text(digestRaw.title) || `${domain} pulse`,
      decisions: list(digestRaw.decisions)
        .map(record)
        .filter((entry) => text(entry.key) !== "" && text(entry.project) !== "")
        .map((entry) => {
          const kindRaw = text(entry.kind);
          const decisionContext = textOrNull(entry.context);
          const link = textOrNull(entry.link);
          const url = textOrNull(entry.url);
          const createdAt = textOrNull(entry.createdAt);
          return {
            key: text(entry.key),
            project: text(entry.project),
            projectTitle: text(entry.projectTitle) || text(entry.project),
            cardId: text(entry.cardId),
            title: text(entry.title),
            question: text(entry.question),
            ...(decisionContext === null ? {} : { context: decisionContext }),
            kind: isPulseDecisionKind(kindRaw) ? kindRaw : "choice",
            ...(typeof entry.replyReview === "number" ? { replyReview: entry.replyReview } : {}),
            ...(typeof entry.messengerReviewAttention === "number"
              ? { messengerReviewAttention: entry.messengerReviewAttention }
              : {}),
            options: list(entry.options)
              .map(record)
              .filter((option) => text(option.id) !== "")
              .map((option) => {
                const consequence = textOrNull(option.consequence);
                return {
                  id: text(option.id),
                  label: text(option.label) || text(option.id),
                  ...(consequence === null ? {} : { consequence }),
                  ...(option.recommended === true ? { recommended: true } : {}),
                };
              }),
            urgency: entry.urgency === "blocking" ? ("blocking" as const) : ("normal" as const),
            version: text(entry.version),
            ...(link === null ? {} : { link }),
            ...(url === null ? {} : { url }),
            ...(createdAt === null ? {} : { createdAt }),
          };
        }),
      waits: list(digestRaw.waits).map(record).map(pulseWaitFromHub),
      acknowledgedWaits: list(digestRaw.acknowledgedWaits).map(record).map(pulseWaitFromHub),
      activeProjects: list(digestRaw.activeProjects)
        .map(record)
        .filter((entry) => text(entry.project) !== "")
        .map((entry) => {
          const stateRaw = text(entry.state);
          const link = textOrNull(entry.link);
          const url = textOrNull(entry.url);
          return {
            project: text(entry.project),
            title: text(entry.title) || text(entry.project),
            state: isPulseProjectState(stateRaw) ? stateRaw : "idle",
            summary: text(entry.summary),
            watches: count(entry.watches),
            ...(link === null ? {} : { link }),
            ...(url === null ? {} : { url }),
          };
        }),
      moved: list(digestRaw.moved)
        .map(text)
        .filter((line) => line !== ""),
      watching: list(digestRaw.watching)
        .map(text)
        .filter((line) => line !== ""),
    },
    cursor,
  };
};

/** The hub's delivery record for Done deciding, as the hub page words its states. */
const handoffFromHub = (value: unknown): TrackerWorkDetail["handoff"] => {
  const handoff = record(value);
  const delivery = record(handoff.delivery);
  const state = text(delivery.state);
  return {
    waiting: handoff.waiting === true,
    at: textOrNull(handoff.at),
    delivery:
      handoff.delivery === null || handoff.delivery === undefined
        ? null
        : state === "pending" || state === "stale"
          ? state
          : delivery.ok === true
            ? "sent"
            : "failed",
    reason: textOrNull(delivery.reason),
  };
};

/** The owner an `owned-by` refusal names, wherever this hub version puts it. */
const ownerFromRefusal = (body: unknown): TrackerLinkedThread | null => {
  const reply = record(body);
  const error = record(reply.error);
  for (const source of [error.detail, error.owner, reply.owner, reply]) {
    const owner = linkedThreadFromHub(source);
    if (owner !== null) return owner;
  }
  return null;
};

/** A ticket as a thread link names it. */
export interface TrackerTicketSummary {
  readonly id: string;
  readonly title: string;
  readonly domain: string;
  readonly status: string;
}

/** The hub's `GET /api/v1/tickets/{id}` reply as a summary, or null if malformed. */
export const ticketFromHub = (body: unknown): TrackerTicketSummary | null => {
  const ticket = record(record(body).ticket);
  const id = text(ticket.id);
  const title = text(ticket.title);
  const domain = text(ticket.domain);
  if (id === "" || title === "" || domain === "") return null;
  return { id, title, domain, status: text(ticket.status) };
};

/**
 * The domains of the live records whose conversation or background thread is `threadId` on
 * `host`: a domain orchestrator's hidden thread works for its domain as much as its pinned one.
 */
export const threadDomainsFromHub = (
  portfolio: unknown,
  host: string,
  threadId: string,
): ReadonlyArray<string> => {
  const domains = new Set<string>();
  for (const work of Object.values(record(record(portfolio).projects)).map(record)) {
    if (TERMINAL_STATUSES.has(text(work.status)) || text(work.domain) === "") continue;
    const runs = [record(work.thread), record(work.backgroundThread)].some(
      (thread) => text(thread.threadId) === threadId && text(thread.host) === host,
    );
    if (runs) domains.add(text(work.domain));
  }
  return [...domains].toSorted();
};

// Tracker names each background thread `tracker-bg-${id.slice(0, 48)}-${uuid}` and caps
// `backgroundThread.earlier` at 32 rotations, so older bindings carry only this prefix.
const TRACKER_BACKGROUND_THREAD =
  /^tracker-bg-([A-Za-z0-9][A-Za-z0-9_-]{0,47})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A replacement on this host, null if unrelated to a renewal, or undefined if Tracker
 * identifies the thread as retired but cannot name a single live destination.
 */
export const scheduledTaskSuccessorFromHub = (
  portfolio: unknown,
  host: string,
  threadId: string,
): string | null | undefined => {
  const projects = Object.entries(record(record(portfolio).projects)).flatMap(([key, value]) =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? [{ key, work: record(value) }]
      : [],
  );
  const successors = new Set<string>();
  let retired = false;
  for (const { work } of projects) {
    const live = !TERMINAL_STATUSES.has(text(work.status));
    for (const current of [record(work.thread), record(work.backgroundThread)]) {
      const currentId = text(current.threadId);
      if (currentId === "" || text(current.host) !== host) continue;
      if (live && currentId === threadId) return null;
      if (!list(current.earlier).includes(threadId)) continue;
      retired = true;
      if (live) successors.add(currentId);
    }
  }
  const backgroundPrefix = TRACKER_BACKGROUND_THREAD.exec(threadId)?.[1];
  if (backgroundPrefix !== undefined) {
    const listedInEarlier = retired;
    retired = true;
    const matching = projects.filter(({ key, work }) => {
      const workId = text(work.id) || key;
      return workId !== "" && workId.slice(0, 48) === backgroundPrefix;
    });
    const [onlyMatch, secondMatch] = matching;
    if (onlyMatch !== undefined && secondMatch === undefined) {
      const { work } = onlyMatch;
      const live = !TERMINAL_STATUSES.has(text(work.status));
      const background = record(work.backgroundThread);
      const currentId = text(background.threadId);
      if (live && currentId !== "" && text(background.host) === host) {
        successors.add(currentId);
      } else {
        successors.clear();
      }
    } else if (!listedInEarlier) {
      successors.clear();
    }
  }
  return retired ? (successors.size === 1 ? [...successors][0] : undefined) : null;
};

/**
 * The live record `threadId` on `host` owns, or null. A thread that owns only finished
 * records owns nothing a new agent could pick up.
 */
const threadOwnerFromHub = (portfolio: unknown, host: string, threadId: string): string | null => {
  for (const work of Object.values(record(record(portfolio).projects)).map(record)) {
    const thread = record(work.thread);
    if (
      text(thread.threadId) === threadId &&
      text(thread.host) === host &&
      text(work.id) !== "" &&
      !TERMINAL_STATUSES.has(text(work.status))
    ) {
      return text(work.id);
    }
  }
  return null;
};

/** Plain words for the hub's refusals of a start. */
const startRefusal = (code: string, host: string): string => {
  switch (code) {
    case "agent-start-pending":
      return "Another agent is already starting for this record. Wait for it to appear, then try again.";
    case "agent-start-unavailable":
      return `No tracker relay on ${host} can start agents right now. Check that the relay is running there.`;
    case "agent-model-unavailable":
      return `The tracker relay on ${host} is too old to take a model choice. Update the relay, or start without choosing a model.`;
    case "bad-start":
      return "The tracker hub refused the start as malformed. Shorten the note and try again.";
    default:
      return "The tracker hub did not start the agent.";
  }
};

/** The hub reports `matched`, `needs_review` or `unknown`; only `needs_review` asks for action. */
const needsReviewFromHub = (value: unknown): TrackerWorkDetail["needsReview"] => {
  const freshness = record(value);
  if (text(freshness.state) !== "needs_review") return null;
  const labels = list(freshness.reasonLabels)
    .map(text)
    .filter((label) => label !== "");
  return { reasons: labels.length > 0 ? labels : list(freshness.reasons).map(text) };
};

const make = Effect.fn("TrackerHub.make")(function* (hubUrl: string) {
  const client = yield* HttpClient.HttpClient;
  const host = yield* HostProcess.Hostname;

  const refused = (path: string) => () =>
    new TrackerHubError({
      reason: "refused",
      detail: `The tracker hub at ${hubUrl} refused ${path}.`,
    });

  const readReply = (response: HttpClientResponse.HttpClientResponse) =>
    response.text.pipe(
      Effect.orElseSucceed(() => ""),
      Effect.map((text) => ({
        ok: response.status >= 200 && response.status < 300,
        status: response.status,
        json: parseHubJson(text),
        text,
      })),
    );

  const send = (path: string, body?: unknown) => {
    const url = `${hubUrl}${path}`;
    const request =
      body === undefined
        ? HttpClientRequest.get(url)
        : HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(body));
    return client.execute(request).pipe(
      Effect.tapError((error) =>
        Effect.logDebug("Tracker request failed", { reason: error.reason._tag }),
      ),
      Effect.mapError(
        () =>
          new TrackerHubError({
            reason: "unreachable",
            detail: `Could not reach the tracker hub at ${hubUrl}.`,
          }),
      ),
      Effect.filterOrElse(
        (response) => response.status >= 200 && response.status < 300,
        (response) =>
          readReply(response).pipe(
            Effect.flatMap((reply) =>
              Effect.fail(
                new TrackerHubError({
                  reason: reply.status === 404 ? "notFound" : "refused",
                  detail: formatHubFailure(reply),
                }),
              ),
            ),
          ),
      ),
    );
  };

  const json = (path: string, body?: unknown) =>
    send(path, body).pipe(
      Effect.flatMap((response) => Effect.mapError(response.json, refused(path))),
      Effect.timeoutOrElse({
        duration: HUB_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new TrackerHubError({
              reason: "unreachable",
              detail: `The tracker hub at ${hubUrl} took too long to answer.`,
            }),
          ),
      }),
      Effect.scoped,
    );

  const context = Effect.map(DateTime.now, (now) => ({
    host,
    hubUrl,
    fetchedAt: DateTime.formatIso(now),
  }));

  // The project view identifies the watch recipient. Only the ticket identifies the fixer.
  // Share lookups across the two-second chat and panel refreshes.
  const watchedTickets = yield* Cache.makeWith(
    (id: string) =>
      json(`/api/v1/tickets/${encodeURIComponent(id)}`).pipe(
        Effect.map((reply) => {
          const ticket = record(record(reply).ticket);
          if (text(ticket.id) !== id || !text(ticket.title).trim()) return null;
          return {
            ticketTitle: text(ticket.title).trim(),
            ...(text(ticket.owner).trim() ? { ticketOwner: text(ticket.owner).trim() } : {}),
          };
        }),
        Effect.option,
      ),
    { capacity: 128, timeToLive: () => "20 seconds" },
  );

  const work = Effect.fn("TrackerHub.work")(function* ({ workId }: TrackerGetWorkInput) {
    const body = yield* json(`/api/projects/${encodeURIComponent(workId)}`);
    const detail = workFromHub(body, yield* context);
    if (detail === null) {
      return yield* new TrackerHubError({
        reason: "invalidResponse",
        detail: `The tracker hub answered ${workId} with something that is not a record.`,
      });
    }
    if (!detail.watches.length) return detail;
    const watches = yield* Effect.forEach(
      detail.watches,
      (watch) => {
        const id = watch.ticket ?? watch.id.match(/^ticket-([a-z0-9-]+-\d+)$/)?.[1];
        if (!id || (watch.kind && watch.kind !== "ticket-resolved")) return Effect.succeed(watch);
        return Cache.get(watchedTickets, id).pipe(
          Effect.map((result) => ({
            ...watch,
            kind: "ticket-resolved",
            ticket: id,
            ...(result._tag === "Some" ? result.value : null),
          })),
        );
      },
      { concurrency: 4 },
    ).pipe(
      Effect.timeoutOrElse({
        duration: "700 millis",
        orElse: () => Effect.succeed(detail.watches),
      }),
    );
    return { ...detail, watches };
  });

  const domainPulse = Effect.fn("TrackerHub.domainPulse")(function* ({
    domain,
  }: TrackerGetDomainPulseInput) {
    const [body, releasesBody] = yield* Effect.all(
      [
        json(`/api/v1/domains/${encodeURIComponent(domain)}/pulse`),
        json("/api/v1/releases").pipe(Effect.orElseSucceed(() => null)),
      ],
      { concurrency: "unbounded" },
    );
    const pulse = domainPulseFromHub(body, yield* context);
    if (pulse === null) {
      return yield* new TrackerHubError({
        reason: "invalidResponse",
        detail: `The tracker hub answered ${domain} pulse with an unexpected payload.`,
      });
    }
    if (releasesBody === null) {
      return pulse;
    }
    return {
      ...pulse,
      pendingReleases: pendingReleasesFromHub(releasesBody),
    };
  });

  // A write that may have reached the hub is never retried blindly: the caller reloads.
  const post = (path: string, body: unknown, method: "POST" | "DELETE" = "POST") =>
    client
      .execute(
        (method === "DELETE" ? HttpClientRequest.delete : HttpClientRequest.post)(
          `${hubUrl}${path}`,
        ).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
      )
      .pipe(
        Effect.tapError((error) =>
          Effect.logDebug("Tracker write failed", { reason: error.reason._tag }),
        ),
        Effect.mapError(
          () =>
            new TrackerHubError({
              reason: "unreachable",
              detail: `Could not reach the tracker hub at ${hubUrl}. Reload to see whether it was saved.`,
            }),
        ),
        Effect.flatMap(readReply),
        Effect.timeoutOrElse({
          duration: HUB_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new TrackerHubError({
                reason: "unreachable",
                detail: `The tracker hub at ${hubUrl} took too long to answer. Reload to see whether it was saved.`,
              }),
            ),
        }),
        Effect.scoped,
      );

  const answerBatch = Effect.fn("TrackerHub.answerBatch")(function* (input: TrackerAnswerBatch) {
    const reply = yield* post("/api/v1/answers/batch", input);
    if (!reply.ok) {
      return yield* new TrackerHubError({
        reason: "refused",
        detail: `${formatHubFailure(reply)}. Refresh to see what was saved.`,
      });
    }
    const failure = trackerBatchFailure(reply.json, input);
    if (failure !== null) return yield* new TrackerHubError(failure);
  });

  /**
   * One human write guarded twice, as the Herdr pane does: the cards must still read as Eric
   * saw them, and the hub refuses a revision that moved. A move that leaves his cards alone
   * is retried once on the new revision.
   */
  const humanWrite = Effect.fn("TrackerHub.humanWrite")(function* (
    workId: string,
    seen: ReadonlyArray<TrackerCardSeen>,
    /** Done deciding covers every card, so one Eric never saw also refuses it. */
    everyCard: boolean,
    path: string,
    body: Record<string, unknown>,
  ) {
    for (let attempt = 0; ; attempt += 1) {
      const revision = text(
        record(yield* json(`/api/v1/projects/${encodeURIComponent(workId)}`)).revision,
      );
      const fresh = yield* work({ workId });
      if (everyCard && fresh.hasScreenedCards) {
        return yield* new TrackerHubError({
          reason: "cardChanged",
          detail: "The orchestrator is reviewing a decision. Refresh before finishing.",
        });
      }
      const unseen = everyCard
        ? fresh.cards.find((card) => !seen.some((entry) => entry.id === card.id))
        : undefined;
      if (unseen !== undefined) {
        return yield* new TrackerHubError({
          reason: "cardChanged",
          detail: `A new decision arrived: ${unseen.title || unseen.id}. Look at it before Done deciding.`,
        });
      }
      for (const card of seen) {
        const now = fresh.cards.find((entry) => entry.id === card.id);
        if (now === undefined || !sameSeen(trackerCardSeen(now), card)) {
          return yield* new TrackerHubError({
            reason: "cardChanged",
            detail: `${card.title || card.id} changed while you read it. Read it again; your text is kept.`,
          });
        }
      }
      const reply = yield* post(path, {
        schemaVersion: 1,
        expectedRevision: revision,
        ...body,
      });
      if (reply.ok) return yield* work({ workId });
      const refusal = hubRefusal(reply.json, reply.text);
      if (refusal.code === "stale-revision" && attempt === 0) continue;
      return yield* new TrackerHubError({
        reason: refusal.code === "stale-revision" ? "cardChanged" : "refused",
        detail:
          refusal.code === "stale-revision"
            ? `The project keeps changing. Try again. ${formatHubFailure(reply)}`
            : `The tracker hub did not save it: ${formatHubFailure(reply)}.`,
      });
    }
  });

  return TrackerHub.of({
    portfolio: Effect.all(
      {
        portfolio: json("/api/portfolio"),
        attention: json("/api/attention"),
        observations: json(`/api/observations?host=${encodeURIComponent(host)}`),
      },
      { concurrency: 3 },
    ).pipe(Effect.zipWith(context, portfolioFromHub), Effect.withSpan("TrackerHub.portfolio")),
    structure: json("/api/v1/structure").pipe(
      Effect.flatMap((raw): Effect.Effect<TrackerStructure, TrackerHubError> => {
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
          return Effect.fail(
            new TrackerHubError({
              reason: "invalidResponse",
              detail: "Tracker /api/v1/structure did not return a JSON object.",
            }),
          );
        }
        const root = record(raw);
        if (!Array.isArray(root.domains)) {
          return Effect.fail(
            new TrackerHubError({
              reason: "invalidResponse",
              detail: "Tracker /api/v1/structure did not return a domains array.",
            }),
          );
        }
        const domains: Array<TrackerDomainStructureEntry> = [];
        for (const item of root.domains) {
          if (item === null || typeof item !== "object" || Array.isArray(item)) {
            return Effect.fail(
              new TrackerHubError({
                reason: "invalidResponse",
                detail: "Tracker /api/v1/structure contained a non-object domain entry.",
              }),
            );
          }
          const entry = record(item);
          const id = text(entry.id);
          if (!id) {
            return Effect.fail(
              new TrackerHubError({
                reason: "invalidResponse",
                detail: "Tracker /api/v1/structure contained a domain entry without an id.",
              }),
            );
          }
          const iconRaw =
            entry.icon !== null && typeof entry.icon === "object" ? record(entry.icon) : null;
          const iconName = iconRaw ? text(iconRaw.name) : "";
          const iconColor = iconRaw ? text(iconRaw.color) : "";
          const repos = list(entry.repos)
            .map(text)
            .filter((value) => value.length > 0);
          const responsibilities = list(entry.responsibilities)
            .map(text)
            .filter((value) => value.length > 0);
          const orchestration = text(entry.orchestration);
          domains.push({
            id,
            label: text(entry.label) || id,
            builtin: entry.builtin === true,
            configured: entry.configured === undefined ? true : entry.configured === true,
            retired: entry.retired === true,
            live: count(entry.live),
            closed: count(entry.closed),
            orchestration: orchestration || null,
            icon: iconName && iconColor ? { name: iconName, color: iconColor } : null,
            repos,
            responsibilities,
          });
        }
        return Effect.succeed({ revision: text(root.revision), domains });
      }),
      Effect.withSpan("TrackerHub.structure"),
    ),
    work,
    domainPulse,
    ticket: Effect.fn("TrackerHub.ticket")(function* ({ id }) {
      const body = yield* json(`/api/v1/tickets/${encodeURIComponent(id)}`).pipe(
        Effect.map((reply): unknown => reply),
        Effect.catchIf(
          (error) => error.reason === "notFound",
          () => Effect.succeed(null),
        ),
      );
      if (body === null) return null;
      const ticket = ticketFromHub(body);
      if (ticket === null) {
        return yield* new TrackerHubError({
          reason: "invalidResponse",
          detail: `The tracker hub's ticket ${id} has no id, title or domain.`,
        });
      }
      return ticket;
    }),
    threadDomains: Effect.fn("TrackerHub.threadDomains")(function* ({ threadId }) {
      const portfolio = record(yield* json("/api/portfolio"));
      if (typeof portfolio.projects !== "object" || portfolio.projects === null) {
        return yield* new TrackerHubError({
          reason: "invalidResponse",
          detail:
            "The tracker hub's portfolio lists no records, so the thread's domain is unknown.",
        });
      }
      return threadDomainsFromHub(portfolio, host, threadId);
    }),
    scheduledTaskSuccessor: Effect.fn("TrackerHub.scheduledTaskSuccessor")(function* ({
      threadId,
    }) {
      const portfolio = record(yield* json("/api/portfolio"));
      if (typeof portfolio.projects !== "object" || portfolio.projects === null) {
        return yield* new TrackerHubError({
          reason: "invalidResponse",
          detail: "The tracker hub's portfolio lists no records, so no thread replaced this one.",
        });
      }
      const successor = scheduledTaskSuccessorFromHub(portfolio, host, threadId);
      if (successor === undefined) {
        return yield* new TrackerHubError({
          reason: "invalidResponse",
          detail: "Tracker could not identify a single live successor for this retired thread.",
        });
      }
      return successor;
    }),
    threadOwner: Effect.fn("TrackerHub.threadOwner")(function* ({ threadId }) {
      const portfolio = record(yield* json("/api/portfolio"));
      if (typeof portfolio.projects !== "object" || portfolio.projects === null) {
        return yield* new TrackerHubError({
          reason: "invalidResponse",
          detail: "The tracker hub's portfolio lists no records, so ownership is unknown.",
        });
      }
      return { workId: threadOwnerFromHub(portfolio, host, threadId) };
    }),
    startAgent: Effect.fn("TrackerHub.startAgent")(function* (input) {
      const path = `/api/projects/${encodeURIComponent(input.workId)}/start`;
      const body = {
        schemaVersion: 1,
        app: "t3",
        mode: "direct",
        host,
        key: input.key,
        ...(input.request === undefined || input.request.trim() === ""
          ? {}
          : { request: input.request }),
        ...(input.model === undefined ? {} : { model: input.model }),
      };
      // Repeating the same key returns the stored start and starts nothing new, so asking
      // again is how the relay's progress is read.
      const starting = { host, threadId: null };
      for (let poll = 0; ; poll += 1) {
        // Once the hub took the start, a failed progress read means "still starting", not failure.
        const reply =
          poll === 0
            ? yield* post(path, body)
            : yield* Effect.orElseSucceed(post(path, body), () => null);
        if (reply === null || (poll > 0 && !reply.ok)) return starting;
        if (!reply.ok) {
          if (reply.status === 404) {
            return yield* new TrackerHubError({
              reason: "notFound",
              detail: `The tracker hub has no record ${input.workId}. ${formatHubFailure(reply)}`,
            });
          }
          const refusal = hubRefusal(reply.json, reply.text);
          return yield* new TrackerHubError({
            reason: "refused",
            detail: `${startRefusal(refusal.code, host)} ${formatHubFailure(reply)}`,
          });
        }
        const delivery = record(record(reply.json).delivery);
        const state = text(delivery.state);
        if (state === "failed") {
          return yield* new TrackerHubError({
            reason: "refused",
            detail: `The agent did not start: ${text(delivery.reason) || "the relay gave no reason"}.`,
          });
        }
        if (state !== "pending" && state !== "delivered") {
          return yield* new TrackerHubError({
            reason: "invalidResponse",
            detail: "The tracker hub did not confirm the start.",
          });
        }
        const threadId = textOrNull(delivery.threadId);
        const started = { host: text(delivery.host) || host, threadId };
        if (threadId !== null || poll + 1 >= START_POLLS) return started;
        yield* Effect.sleep(START_POLL);
      }
    }),
    linkThread: Effect.fn("TrackerHub.linkThread")(function* (input) {
      // Eric's Link moves ownership (`move`), so the hub would replace any owner. Compare
      // first, so a stale view never moves a link he did not see. Two callers can still
      // pass this check together; the hub then keeps the later one.
      const current = (yield* work({ workId: input.workId })).thread;
      if ((current?.threadId ?? null) !== input.expectedThreadId) {
        return yield* new TrackerHubError({
          reason: "linkChanged",
          detail:
            current === null
              ? "The link was removed while you were looking. Reload and try again."
              : `Another conversation was linked meanwhile: ${current.title || current.threadId}.`,
        });
      }
      const path = `/api/projects/${encodeURIComponent(input.workId)}/thread`;
      const reply = yield* post(path, {
        host,
        id: input.threadId,
        title: input.title,
        move: true,
      });
      if (!reply.ok) {
        const refusal = hubRefusal(reply.json, reply.text);
        if (refusal.code !== "owned-by") {
          return yield* new TrackerHubError({
            reason: "refused",
            detail: `The tracker hub did not link it: ${formatHubFailure(reply)}.`,
          });
        }
        // An older hub names no owner in its refusal; the record does.
        const owner =
          ownerFromRefusal(reply.json) ?? (yield* work({ workId: input.workId })).thread;
        return yield* new TrackerHubError({
          reason: "linkChanged",
          detail:
            owner === null
              ? `Another conversation owns this record. Reload and try again. ${formatHubFailure(reply)}`
              : `This record belongs to ${owner.title || owner.threadId}. The hub kept that link. ${formatHubFailure(reply)}`,
        });
      }
      const linked = linkedThreadFromHub(reply.json);
      if (linked === null) {
        return yield* new TrackerHubError({
          reason: "invalidResponse",
          detail: "The tracker hub did not confirm the link.",
        });
      }
      return linked;
    }),
    unlinkThread: Effect.fn("TrackerHub.unlinkThread")(function* (input) {
      const reply = yield* post(`/api/projects/${encodeURIComponent(input.workId)}/unlink`, {
        host,
        id: input.threadId,
      });
      if (!reply.ok) {
        const refusal = hubRefusal(reply.json, reply.text);
        return yield* new TrackerHubError({
          reason: refusal.code === "owned-by" ? "linkChanged" : "refused",
          detail:
            refusal.code === "owned-by"
              ? `Another conversation owns this record, so this one has nothing to unlink. ${formatHubFailure(reply)}`
              : `The tracker hub did not unlink it: ${formatHubFailure(reply)}.`,
        });
      }
    }),
    answerCard: Effect.fn("TrackerHub.answerCard")((input) =>
      humanWrite(
        input.workId,
        [input.card],
        false,
        `/api/v1/projects/${encodeURIComponent(input.workId)}/cards/${encodeURIComponent(input.card.id)}/answer`,
        trackerAnswerFields(input),
      ),
    ),
    answerDomainCard: Effect.fn("TrackerHub.answerDomainCard")(function* (input) {
      const workPath = `/api/v1/projects/${encodeURIComponent(input.workId)}`;
      const projectPath = `/api/projects/${encodeURIComponent(input.workId)}`;
      const answerPath = `${workPath}/cards/${encodeURIComponent(input.cardId)}/answer`;
      for (let attempt = 0; ; attempt += 1) {
        const revision = text(record(yield* json(workPath)).revision);
        const rawProject = record(yield* json(projectPath));
        const rawCard = list(rawProject.cards)
          .map(record)
          .find((entry) => entry.screen == null && text(entry.id) === input.cardId);
        const card = rawCard === undefined ? undefined : trackerCardFromHub(rawCard);
        const changed = yield* Effect.promise(() => changedDomainCard(input, card, rawCard));
        if (changed !== null) {
          return yield* new TrackerHubError({ reason: "cardChanged", detail: changed });
        }
        const reply = yield* post(answerPath, {
          schemaVersion: 1,
          expectedRevision: revision,
          ...trackerAnswerFields(input, card),
        });
        if (reply.ok) {
          const replyObj = record(reply.json);
          const cardObj = record(replyObj.card);
          const routing = text(cardObj.routing) || text(replyObj.routing);
          if (input.autoHandoff === true && routing === "none") {
            const committedRevision =
              text(replyObj.revision) || text(record(yield* json(workPath)).revision);
            if (committedRevision !== "") {
              const handoffReply = yield* post(`${workPath}/handoff`, {
                schemaVersion: 1,
                expectedRevision: committedRevision,
              });
              if (!handoffReply.ok) {
                return yield* new TrackerHubError({
                  reason: "refused",
                  detail: `Your answer was saved, but notifying the agent failed: ${formatHubFailure(handoffReply)}.`,
                });
              }
            }
          }
          return yield* domainPulse({ domain: input.domain });
        }
        const refusal = hubRefusal(reply.json, reply.text);
        if (refusal.code === "stale-revision" && attempt === 0) continue;
        return yield* new TrackerHubError({
          reason: refusal.code === "stale-revision" ? "cardChanged" : "refused",
          detail:
            refusal.code === "stale-revision"
              ? `The project keeps changing. Try again. ${formatHubFailure(reply)}`
              : `The tracker hub did not save it: ${formatHubFailure(reply)}.`,
        });
      }
    }),
    answerBatch,
    ackDomainWait: Effect.fn("TrackerHub.ackDomainWait")(function* (input) {
      yield* answerBatch(yield* Effect.promise(() => trackerWaitBatch(input)));
      return yield* domainPulse({ domain: input.domain });
    }),
    doneDeciding: Effect.fn("TrackerHub.doneDeciding")((input) =>
      humanWrite(
        input.workId,
        input.cards,
        true,
        `/api/v1/projects/${encodeURIComponent(input.workId)}/handoff`,
        {},
      ),
    ),
    placeThread: Effect.fn("TrackerHub.placeThread")(function* (input) {
      // A link can land between the ownership read and the placement; the hub refuses
      // that placement, so the second pass moves the record instead.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const owner = recordOwning(record(yield* json("/api/portfolio")), host, input.threadId);
        if (owner) {
          if (input.target === null) {
            return yield* new TrackerHubError({
              reason: "refused",
              detail:
                "This conversation owns a work item, which always keeps a subdomain. Move it instead.",
            });
          }
          const path = `/api/v1/projects/${encodeURIComponent(owner)}`;
          const revision = text(record(yield* json(path)).recordRevision);
          const at = DateTime.toEpochMillis(yield* DateTime.now);
          const reply = yield* post(`${path}/commands`, {
            schemaVersion: 1,
            // The hub replays a repeated id; one move per thread per millisecond is unique.
            commandId: `t3-place-${input.threadId}-${at}`,
            expectedRecordRevision: revision,
            command: { type: "setMetadata", set: input.target },
          });
          if (!reply.ok) {
            return yield* new TrackerHubError({
              reason: "refused",
              detail: `The tracker hub did not move its work item: ${formatHubFailure(reply)}.`,
            });
          }
          return;
        }
        const reply = yield* post("/api/v1/placements", {
          schemaVersion: 1,
          via: "t3",
          command:
            input.target === null
              ? { type: "unplace", host, threadId: input.threadId }
              : {
                  type: "place",
                  host,
                  threadId: input.threadId,
                  title: input.title,
                  ...input.target,
                },
        });
        if (reply.ok) return;
        const refusal = hubRefusal(reply.json, reply.text);
        if (refusal.code === "owned-by-record" && attempt === 0) continue;
        return yield* new TrackerHubError({
          reason: reply.status === 404 && refusal.code === "" ? "notFound" : "refused",
          detail: `The tracker hub did not file it: ${formatHubFailure(reply)}.`,
        });
      }
      return yield* new TrackerHubError({
        reason: "linkChanged",
        detail: "This conversation's work item changed while it was being moved. Try again.",
      });
    }),
    runTrain: Effect.fn("TrackerHub.runTrain")(function* (input) {
      const reply = yield* post(`/api/v1/trains/${encodeURIComponent(input.repo)}`, {});
      if (reply.ok) return { state: "started" as const };
      const refusal = hubRefusal(reply.json, reply.text);
      if (refusal.code === "train-requested") return { state: "alreadyRequested" as const };
      if (refusal.code === "train-running") return { state: "running" as const };
      return yield* new TrackerHubError({
        reason: "refused",
        detail: `The tracker hub did not start the ${input.repo} train: ${formatHubFailure(reply)}.`,
      });
    }),
    setTrainAutoStart: Effect.fn("TrackerHub.setTrainAutoStart")(function* (input) {
      const reply = yield* post("/api/v1/trains/auto", { autoStart: input.autoStart });
      if (!reply.ok) {
        return yield* new TrackerHubError({
          reason: "refused",
          // A hub before the switch reads `auto` as a repository (422) or has no route (404).
          detail:
            reply.status === 404 || reply.status === 422
              ? `This tracker hub does not have the automatic trains switch yet. Update the hub, then try again. ${formatHubFailure(reply)}`
              : `The tracker hub did not change automatic trains: ${formatHubFailure(reply)}.`,
        });
      }
      return yield* domainPulse({ domain: input.domain });
    }),
    investigateTickets: Effect.fn("TrackerHub.investigateTickets")(function* (input) {
      const reply = yield* post(
        `/api/v1/domains/${encodeURIComponent(input.domain)}/tickets/investigate`,
        {},
      );
      if (!reply.ok) {
        const refusal = hubRefusal(reply.json, reply.text);
        if ((reply.status === 404 || reply.status === 405) && refusal.code === "") {
          return yield* new TrackerHubError({
            reason: "refused",
            detail: `This tracker hub does not support ticket investigation yet. Update the hub, then try again. ${formatHubFailure(reply)}`,
          });
        }
        return yield* new TrackerHubError({
          reason: reply.status === 404 ? "notFound" : "refused",
          detail: `The tracker hub did not start ticket investigation for ${input.domain}: ${formatHubFailure(reply)}.`,
        });
      }
      const body = record(reply.json);
      const eligible = body.eligible === true;
      const reason = textOrNull(body.reason);
      const openCount = count(body.openCount);
      const state = eligible
        ? ("queued" as const)
        : reason === "orchestrator-delivery-pending" || reason === "orchestrator-thread-busy"
          ? ("alreadyRunning" as const)
          : reason === "no-open-tickets"
            ? ("noOpenTickets" as const)
            : reason === "wake-cooldown"
              ? ("coolingDown" as const)
              : ("blocked" as const);
      return { state, reason, openCount };
    }),
    createSubdomain: Effect.fn("TrackerHub.createSubdomain")(function* (input) {
      const id = subdomainIdFromLabel(input.label);
      if (id === null) {
        return yield* new TrackerHubError({
          reason: "refused",
          detail: "A subdomain name needs 2 to 24 letters or digits, starting with a letter.",
        });
      }
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const structure = record(yield* json("/api/v1/structure"));
        const listed = list(structure.domains)
          .map(record)
          .find((domain) => text(domain.id) === input.domain);
        if (list(listed?.subdomains).some((sub) => text(record(sub).id) === id)) return { id };
        const reply = yield* post("/api/v1/structure", {
          schemaVersion: 1,
          expectedRevision: text(structure.revision),
          via: "t3",
          command: { type: "createSubdomain", domain: input.domain, id, label: input.label },
        });
        if (reply.ok) return { id };
        const refusal = hubRefusal(reply.json, reply.text);
        if (refusal.code === "already-listed") return { id };
        if (refusal.code !== "stale-revision" || attempt === 1) {
          return yield* new TrackerHubError({
            reason: "refused",
            detail: `The tracker hub did not add the subdomain: ${formatHubFailure(reply)}.`,
          });
        }
      }
      return { id };
    }),
    updateWatch: Effect.fn("TrackerHub.updateWatch")(function* (input) {
      const reply = yield* post(
        `/api/v1/watches/${encodeURIComponent(input.workId)}`,
        { schemaVersion: 1, watch: input.watch },
        "DELETE",
      );
      if (!reply.ok) {
        const refusal = hubRefusal(reply.json, reply.text);
        return yield* new TrackerHubError({
          reason: refusal.code === "no-such-watch" ? "notFound" : "refused",
          detail:
            refusal.code === "no-such-watch"
              ? `That watch is already gone: it fired or was cancelled. ${formatHubFailure(reply)}`
              : `The tracker hub did not save it: ${formatHubFailure(reply)}.`,
        });
      }
      return yield* work({ workId: input.workId });
    }),
  });
});

export const explicitHubUrlConfig = Config.String("T3CODE_TRACKER_HUB_URL").pipe(
  // The harness tools on the same host already read TRACKER_URL.
  Config.orElse(() => Config.String("TRACKER_URL")),
);
const hubUrlConfig = explicitHubUrlConfig.pipe(
  Config.withDefault(DEFAULT_HUB_URL),
  Config.map((url) => url.replace(/\/+$/, "")),
);

export const layer = Layer.effect(TrackerHub, Effect.flatMap(hubUrlConfig, make));

export const layerWithHubUrl = (hubUrl: string) => Layer.effect(TrackerHub, make(hubUrl));
