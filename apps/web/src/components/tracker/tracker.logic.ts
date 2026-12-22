import type {
  TrackerAutomationSummary,
  TrackerCard,
  TrackerDomain,
  TrackerDomainOrchestration,
  TrackerPhase,
  TrackerPortfolio,
  TrackerProgress,
  TrackerWatch,
  TrackerHoldWatch,
  TrackerWorkDetail,
  TrackerWorkSummary,
} from "@t3tools/contracts";
import { msg, type useGT } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

/** Hyphens, underscores and spaces all separate words, so "work memory" finds `work-memory-ownership`. */
const searchWords = (text: string) =>
  text
    .toLowerCase()
    .replace(/[-_\s]+/g, " ")
    .trim();

/** Eric searches by the title he sees or by the id an agent reported. */
export function workMatchesQuery(
  work: Pick<TrackerWorkSummary, "title" | "id" | "tagline"> & { goal?: string },
  query: string,
) {
  const needle = searchWords(query);
  return (
    needle === "" ||
    searchWords(`${work.title} ${work.id} ${work.tagline ?? ""} ${work.goal ?? ""}`).includes(
      needle,
    )
  );
}

/** Herdr terminals share the hub's link slot; T3 cannot open one. */
const HERDR_LINK_PREFIX = "herdr:";

export function linkedWorkIdForThread(
  portfolio: Pick<TrackerPortfolio, "links"> | null,
  threadId: string,
): string | null {
  return portfolio?.links.find((link) => link.threadId === threadId)?.workId ?? null;
}

/** The T3 thread to reopen, or null when the link lives on another host or in Herdr. */
export function resumableThreadId(work: Pick<TrackerWorkDetail, "thread" | "host">): string | null {
  const thread = work.thread;
  if (thread === null || thread.host !== work.host) return null;
  return thread.threadId.startsWith(HERDR_LINK_PREFIX) ? null : thread.threadId;
}

export interface TrackerDomainSection {
  readonly id: string;
  readonly label: string;
  readonly colour: string | null;
  readonly orchestration: TrackerDomainOrchestration | null;
  readonly orchestratorRecord: string | null;
  readonly routinePauseUntil: string | null;
  readonly needYou: number;
  readonly works: ReadonlyArray<TrackerWorkSummary>;
}

export type DomainRunState = "paused" | "stopped" | "live" | "manual";

function isRoutinePaused(
  routinePauseUntil: string | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!routinePauseUntil) return false;
  const until = Date.parse(routinePauseUntil);
  return Number.isFinite(until) && until > nowMs;
}

export function domainRunState(
  domain: Pick<TrackerDomain, "orchestration" | "routinePauseUntil">,
  automationEnabled: boolean | null | undefined,
  nowMs = Date.now(),
): DomainRunState {
  if (domain.orchestration === "manual") return "manual";
  if (isRoutinePaused(domain.routinePauseUntil, nowMs)) return "paused";
  if (automationEnabled === false) return "stopped";
  return "live";
}

export function domainRunStatus(
  state: DomainRunState,
  resolve: MessageResolver = m,
): { readonly label: string; readonly tone: TrackerTone } {
  switch (state) {
    case "paused":
      return {
        label: resolve(msg({ context: "domain automation state" })`Paused`),
        tone: "attention",
      };
    case "stopped":
      return {
        label: resolve(msg({ context: "domain automation state" })`Stopped`),
        tone: "problem",
      };
    case "live":
      return { label: resolve(msg({ context: "domain automation state" })`Live`), tone: "ok" };
    case "manual":
      return { label: resolve(msg({ context: "domain automation state" })`Manual`), tone: "quiet" };
  }
}

function compactNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(value);
}

export function formatAutomationSummary(
  automation: TrackerAutomationSummary,
  resolve: MessageResolver = m,
): { readonly label: string; readonly tone: TrackerTone } {
  if (!automation.enabled) {
    return {
      label: resolve(msg("Automation stopped")),
      tone: "problem",
    };
  }
  const hasAttempts =
    automation.weeklyAttemptsCap !== undefined && automation.weeklyAttemptsCap > 0;
  const hasTokens = automation.weeklyTokensCap !== undefined && automation.weeklyTokensCap > 0;
  if (hasAttempts && hasTokens) {
    return {
      label: resolve(
        msg`Automation live · ${{ attempts: `${automation.weeklyAttemptsUsed ?? 0}/${automation.weeklyAttemptsCap}` }} runs · ${{ tokens: `${compactNumber(automation.weeklyTokensUsed ?? 0)}/${compactNumber(automation.weeklyTokensCap!)}` }} tok`,
      ),
      tone: "ok",
    };
  }
  if (hasAttempts) {
    return {
      label: resolve(
        msg`Automation live · ${{ attempts: `${automation.weeklyAttemptsUsed ?? 0}/${automation.weeklyAttemptsCap}` }} runs`,
      ),
      tone: "ok",
    };
  }
  if (hasTokens) {
    return {
      label: resolve(
        msg`Automation live · ${{ tokens: `${compactNumber(automation.weeklyTokensUsed ?? 0)}/${compactNumber(automation.weeklyTokensCap!)}` }} tok`,
      ),
      tone: "ok",
    };
  }
  return {
    label: resolve(msg("Automation live")),
    tone: "ok",
  };
}

const UNFILED_DOMAIN = "unfiled";

/**
 * Domains in hub order, each with its work that can still move. Work the hub
 * files under no group still shows, so nothing live is hidden by a missing domain.
 */
export function domainSections(
  portfolio: TrackerPortfolio,
  domainFilter: string | null,
  resolve: MessageResolver = m,
): ReadonlyArray<TrackerDomainSection> {
  const byId = new Map(portfolio.works.map((work) => [work.id, work]));
  const placed = new Set<string>();
  const sections: Array<TrackerDomainSection> = portfolio.domains.map((domain) => {
    const works = domain.workIds.flatMap((id) => {
      const work = byId.get(id);
      if (work === undefined) return [];
      placed.add(id);
      return [work];
    });
    const orchestratorId =
      domain.orchestration === undefined || domain.orchestration === "orchestrated"
        ? domain.orchestratorRecord
        : null;
    if (orchestratorId) {
      const index = works.findIndex((work) => work.id === orchestratorId);
      if (index > 0) {
        const [orchestrator] = works.splice(index, 1);
        if (orchestrator !== undefined) works.unshift(orchestrator);
      }
    }
    return {
      id: domain.id,
      label: domain.label,
      colour: domain.colour,
      orchestration: domain.orchestration ?? null,
      orchestratorRecord: domain.orchestratorRecord ?? null,
      routinePauseUntil: domain.routinePauseUntil ?? null,
      needYou: works.filter((work) => work.waitingOnYou).length,
      works,
    };
  });
  const unfiled = portfolio.works.filter((work) => !placed.has(work.id));
  if (unfiled.length > 0) {
    sections.push({
      id: UNFILED_DOMAIN,
      label: resolve(msg("Parked and unfiled")),
      colour: null,
      orchestration: null,
      orchestratorRecord: null,
      routinePauseUntil: null,
      needYou: unfiled.filter((work) => work.waitingOnYou).length,
      works: unfiled,
    });
  }
  return sections.filter(
    (section) => section.works.length > 0 && (domainFilter === null || section.id === domainFilter),
  );
}

export type TrackerTone = "attention" | "problem" | "quiet" | "ok";

/** One status word per work item: the thing Eric acts on first wins. */
export function workStatus(
  work: Pick<TrackerWorkSummary, "waitingOnYou" | "overdue" | "status" | "state" | "pulseState">,
  resolve: MessageResolver = m,
): { readonly label: string; readonly tone: TrackerTone } {
  if (work.waitingOnYou || work.pulseState === "waiting-on-eric")
    return { label: resolve(msg("Waiting on you")), tone: "attention" };
  if (work.pulseState === "blocked") return { label: resolve(msg("Blocked")), tone: "problem" };
  if (work.pulseState === "hold") return { label: resolve(msg("On hold")), tone: "attention" };
  if (work.status === "parked") {
    return { label: resolve(msg({ context: "tracker work status" })`Parked`), tone: "quiet" };
  }
  if (work.pulseState === "pr-watch") return { label: resolve(msg("Monitoring")), tone: "quiet" };
  if (work.pulseState === "running") return { label: resolve(msg("In progress")), tone: "ok" };
  if (work.pulseState === "idle") return { label: resolve(msg("Idle")), tone: "quiet" };
  if (work.overdue) return { label: resolve(msg("Overdue")), tone: "problem" };
  if (work.state === "stale") return { label: resolve(msg("Stale")), tone: "quiet" };
  // Older hubs only report the project lifecycle.
  return { label: resolve(msg("Active")), tone: "quiet" };
}

/** A fraction only where phases exist; a task without phases has no percentage to show. */
export function progressFraction(progress: TrackerProgress): number | null {
  if (progress.total <= 0) return null;
  return Math.min(1, Math.max(0, progress.done / progress.total));
}

/** The hub's own document view, which renders Markdown and serves HTML, PDFs and images. */
export { TRACKER_PUBLIC_URL } from "@t3tools/contracts";

export function trackerDocUrl(hubUrl: string, workId: string, path: string): string {
  return `${hubUrl}/p/${encodeURIComponent(workId)}/docs?doc=${encodeURIComponent(path)}`;
}

/** The sidebar's one line: a tagline when the record has one, else the goal. */
export function trackerSummary(work: Pick<TrackerWorkDetail, "tagline" | "goal">): string {
  return work.tagline.trim() || work.goal.trim();
}

/** The phase being worked on: one marked active, else the first not yet done or dropped. */
export function currentPhase(phases: ReadonlyArray<TrackerPhase>): TrackerPhase | null {
  return (
    phases.find((phase) => phase.status === "active") ??
    phases.find((phase) => phase.status !== "done" && phase.status !== "dropped") ??
    null
  );
}

/** Tracker compares local calendar days because briefs have no time of day. */
export function projectUpdate(
  work: Pick<TrackerWorkDetail, "statusSummary" | "statusAt" | "briefs">,
) {
  const brief = work.briefs[0];
  const date = work.statusAt?.slice(0, 10);
  if (work.statusSummary?.trim() && (!brief?.date || (date && date >= brief.date))) {
    return { text: work.statusSummary, date };
  }
  return { text: brief?.title, date: brief?.date };
}

export function projectStatus(
  work: TrackerWorkDetail,
  resolve: MessageResolver = m,
): ReturnType<typeof workStatus> {
  const phase = currentPhase(work.phases);
  const waitingOnYou = work.waitingOnYou || work.cards.some((card) => card.status === "open");
  if (waitingOnYou || work.status === "parked")
    return workStatus({ ...work, waitingOnYou, overdue: false, state: "" }, resolve);
  if (work.status === "complete") return { label: resolve(msg("Completed")), tone: "ok" };
  if (work.status !== "active") return { label: work.status, tone: "quiet" };
  if (work.pulseState)
    return workStatus({ ...work, overdue: work.overdue ?? false, state: "" }, resolve);
  if (work.statusState === "blocked") return { label: resolve(msg("Blocked")), tone: "problem" };
  if (work.statusState === "hold") return { label: resolve(msg("On hold")), tone: "attention" };
  if (work.overdue) return { label: resolve(msg("Overdue")), tone: "problem" };
  if (isWaiting(work) || phase?.status === "waiting")
    return { label: resolve(msg("Waiting")), tone: "attention" };
  if (work.needsReview) return { label: resolve(msg("Stale")), tone: "quiet" };
  return { label: resolve(msg("In progress")), tone: "quiet" };
}

type WaitState = Pick<TrackerWorkDetail, "statusState" | "pulseState"> &
  Partial<Pick<TrackerWorkDetail, "watches">>;
function isWaiting(work: WaitState) {
  if (work.pulseState)
    return ["blocked", "pr-watch", "hold", "waiting-on-eric"].includes(work.pulseState);
  return (
    ["waiting", "blocked", "hold", "pr-watch"].includes(work.statusState ?? "") ||
    (work.statusState !== "working" && Boolean(work.watches?.length))
  );
}

export type LoopStage = "setup" | "looping" | "review" | "waiting" | "done";

/** High-level lifecycle stage of a work item's autonomous loop. */
export function deriveLoopStage(
  work: Pick<TrackerWorkDetail, "phases" | "cards" | "waitingOnYou"> & WaitState,
): LoopStage {
  if (work.phases.length === 0) return "setup";
  const phase = currentPhase(work.phases);
  if (phase === null) return "done";
  if (phase.status === "waiting") {
    return phase.gate === "review" ? "review" : "waiting";
  }
  const hasOpenCard = work.cards.some((card) => card.status === "open");
  if (hasOpenCard || work.waitingOnYou || isWaiting(work)) return "waiting";
  return "looping";
}

export function loopStageLabel(stage: LoopStage, resolve: MessageResolver = m): string {
  switch (stage) {
    case "setup":
      return resolve(msg({ context: "loop lifecycle stage" })`Setup`);
    case "looping":
      return resolve(msg({ context: "loop lifecycle stage" })`Looping`);
    case "review":
      return resolve(msg({ context: "loop lifecycle stage" })`Review`);
    case "waiting":
      return resolve(msg({ context: "loop lifecycle stage" })`Waiting`);
    case "done":
      return resolve(msg({ context: "loop lifecycle stage" })`Done`);
  }
}

/**
 * Why this conversation may not act on the record, or null when it owns it. The record's
 * own `thread` is the hub's owner; one released by settling has none.
 */
export function trackerActionRefusal(
  work: Pick<TrackerWorkDetail, "thread">,
  threadId: string,
  resolve: MessageResolver = m,
): string | null {
  const owner = work.thread;
  if (owner === null) return resolve(msg("This record has no conversation. Link this one first."));
  if (owner.threadId === threadId) return null;
  return resolve(
    msg`This record belongs to ${{ owner: owner.title || owner.threadId }}. Open that conversation or move the link here.`,
  );
}

function shortRepo(repo: string): string {
  return repo.includes("/") ? repo.slice(repo.indexOf("/") + 1) : repo;
}

/** The plain-English line saying what a watch waits for. */
export function watchWaitingFor(
  watch: TrackerHoldWatch | TrackerWatch,
  gt: ReturnType<typeof useGT>,
): string {
  const pr =
    watch.repo && watch.number && watch.number > 0
      ? `${shortRepo(watch.repo)}#${watch.number}`
      : watch.id;
  switch (watch.kind) {
    case "pr-merged":
      return gt`${{ pr }} to merge or close`;
    case "pr-deployed":
      return watch.served !== undefined
        ? gt`${{ pr }} to reach ${{ branch: watch.branch ?? "?" }} and be served by ${{ served: watch.served }}`
        : gt`${{ pr }} to reach ${{ branch: watch.branch ?? "?" }}`;
    case "ticket-resolved":
      return gt`Ticket ${{ ticket: watch.ticket ?? watch.id }} to be verified or dropped`;
    case "project-phase":
      return gt`${{ project: watch.project ?? "?" }} to finish phase ${{ phase: watch.phase ?? "?" }}`;
    case "project-closed":
      return gt`${{ project: watch.project ?? "?" }} to close`;
    default:
      return watch.id;
  }
}

export function watchStateLabel(
  watch: Pick<TrackerWatch, "snoozedUntil" | "delivery">,
  formatTime: (iso: string) => string,
  resolve: MessageResolver = m,
): string {
  if (watch.delivery === "pending") return resolve(msg("Fired · waking the agent"));
  if (watch.delivery === "failed") return resolve(msg("Fired · the wake failed, retrying"));
  if (watch.snoozedUntil !== null) {
    return resolve(msg`Snoozed until ${{ time: formatTime(watch.snoozedUntil) }}`);
  }
  return resolve(msg("Watching · checked every 15 minutes"));
}

export function phaseStatusLabel(
  phase: Pick<TrackerPhase, "status" | "wait">,
  resolve: MessageResolver = m,
): string {
  switch (phase.status) {
    case "done":
      return resolve(msg({ context: "roadmap phase status" })`Done`);
    case "dropped":
      return resolve(msg({ context: "roadmap phase status" })`Dropped`);
    case "waiting":
      return phase.wait
        ? resolve(msg`Waiting: ${{ wait: phase.wait }}`)
        : resolve(msg({ context: "roadmap phase status" })`Waiting`);
    case "next":
      return resolve(msg({ context: "roadmap phase status" })`Next`);
    case "active":
      return resolve(msg("In progress"));
    default:
      // A status this build does not know stays in the hub's words.
      return phase.status === ""
        ? resolve(msg({ context: "roadmap phase status" })`Planned`)
        : phase.status;
  }
}

const DECIDED = new Set(["approved", "rejected", "answered"]);

/** Cards still waiting on Eric, and those he answered that the agent has not finished. */
export function decisionCards(cards: ReadonlyArray<TrackerCard>): {
  readonly open: ReadonlyArray<TrackerCard>;
  readonly decided: ReadonlyArray<TrackerCard>;
} {
  return {
    open: cards.filter((card) => card.status === "open"),
    decided: cards.filter((card) => DECIDED.has(card.status)),
  };
}

export function cardStatusLabel(
  card: Pick<TrackerCard, "status">,
  resolve: MessageResolver = m,
): string {
  switch (card.status) {
    case "open":
      return resolve(msg("Waiting on you"));
    case "approved":
      return resolve(msg({ context: "decision card status" })`Approved`);
    case "rejected":
      return resolve(msg({ context: "decision card status" })`Rejected`);
    case "answered":
      return resolve(msg({ context: "decision card status" })`Answered`);
    default:
      return card.status;
  }
}

/** The hub's minute stamps, read as a date and a time. */
export function trackerWhen(at: string): string {
  return at.replace("T", " ").slice(0, 16);
}

/** The Done deciding line, in the hub page's words. Each case is one whole sentence. */
export function doneDecidingText(
  work: Pick<TrackerWorkDetail, "handoff" | "thread">,
  resolve: MessageResolver = m,
): string {
  const { handoff, thread } = work;
  const title = thread?.title || null;
  const host = thread?.host ?? null;
  const at = handoff.at === null ? null : trackerWhen(handoff.at);
  if (!handoff.waiting) {
    if (thread === null) {
      return resolve(
        msg("Send your saved answers. No conversation is linked, so the hub starts one."),
      );
    }
    return title === null
      ? resolve(msg`Send your saved answers to the linked conversation on ${{ host }}.`)
      : resolve(msg`Send your saved answers to ${{ title }} on ${{ host }}.`);
  }
  switch (handoff.delivery) {
    case "pending":
      if (at === null) {
        return host === null
          ? resolve(msg("Recorded; waiting for the relay to post it."))
          : resolve(msg`Recorded; waiting for ${{ host }} to post it.`);
      }
      return host === null
        ? resolve(msg`Recorded ${{ at }}; waiting for the relay to post it.`)
        : resolve(msg`Recorded ${{ at }}; waiting for ${{ host }} to post it.`);
    case "stale": {
      const reason = handoff.reason;
      if (at === null) {
        return reason === null
          ? resolve(msg("Recorded, not posted yet: no reason given."))
          : resolve(msg`Recorded, not posted yet: ${{ reason }}.`);
      }
      return reason === null
        ? resolve(msg`Recorded ${{ at }}, not posted yet: no reason given.`)
        : resolve(msg`Recorded ${{ at }}, not posted yet: ${{ reason }}.`);
    }
    case "sent":
      if (thread === null) {
        return at === null ? resolve(msg("Sent.")) : resolve(msg`Sent ${{ at }}.`);
      }
      if (title === null) {
        return at === null
          ? resolve(msg`Sent to the linked conversation on ${{ host }}.`)
          : resolve(msg`Sent ${{ at }} to the linked conversation on ${{ host }}.`);
      }
      return at === null
        ? resolve(msg`Sent to ${{ title }} on ${{ host }}.`)
        : resolve(msg`Sent ${{ at }} to ${{ title }} on ${{ host }}.`);
    default: {
      const reason = handoff.reason;
      if (at === null) {
        return reason === null
          ? resolve(msg("Saved, but not sent: no delivery yet."))
          : resolve(msg`Saved, but not sent: ${{ reason }}.`);
      }
      return reason === null
        ? resolve(msg`Saved ${{ at }}, but not sent: no delivery yet.`)
        : resolve(msg`Saved ${{ at }}, but not sent: ${{ reason }}.`);
    }
  }
}
