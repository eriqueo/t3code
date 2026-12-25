import type {
  TrackerV2Actor,
  TrackerV2EventRef,
  TrackerV2WorkOutcome,
  TrackerV2WorkPanelResult,
  TrackerV2WorkStatus,
  TrackerV2WorkSummary,
} from "@t3tools/contracts";
import { msg } from "gt-react";

export const WORK_STATUSES: readonly TrackerV2WorkStatus[] = [
  "inbox",
  "active",
  "waiting",
  "blocked",
  "parked",
  "done",
];

export const WORK_STATUS_LABEL = {
  inbox: msg({ context: "work status: not started or sorted yet" })`New`,
  active: msg({ context: "work status" })`Active`,
  waiting: msg({ context: "work status" })`Waiting`,
  blocked: msg({ context: "work status" })`Blocked`,
  parked: msg({ context: "work status" })`Parked`,
  done: msg({ context: "work status" })`Done`,
} satisfies Record<TrackerV2WorkStatus, unknown>;

export const ACTOR_LABEL = {
  eric: msg("Eric"),
  agent: msg({ context: "who wrote a log entry" })`Agent`,
  system: msg({ context: "who wrote a log entry" })`System`,
} satisfies Record<TrackerV2Actor, unknown>;

/** What a result row draws. The hub may name a kind or state this build does not know. */
export type OutcomeLook =
  | "live"
  | "failed"
  | "dropped"
  | "waiting"
  | "rolling"
  | "closed"
  | "decision"
  | "problem"
  | "result";

export function outcomeLook(outcome: Pick<TrackerV2WorkOutcome, "kind" | "state">): OutcomeLook {
  switch (outcome.kind) {
    case "release":
      switch (outcome.state) {
        case "live":
        case "failed":
        case "dropped":
        case "waiting":
        case "rolling":
          return outcome.state;
        default:
          return "result";
      }
    case "closed":
    case "decision":
    case "problem":
      return outcome.kind;
    default:
      return "result";
  }
}

export const OUTCOME_LABEL = {
  live: msg({ context: "a release's state" })`Live`,
  failed: msg({ context: "a release's state" })`Failed`,
  dropped: msg({ context: "a release's state: given up, never shipped" })`Dropped`,
  waiting: msg({ context: "a release's state" })`Waiting`,
  rolling: msg({ context: "a release's state" })`Rolling out`,
  closed: msg({ context: "a kind of finished work: a ticket was closed" })`Closed`,
  decision: msg({ context: "a kind of log entry" })`Decision`,
  problem: msg({ context: "a kind of log entry" })`Problem`,
  result: msg({ context: "a kind of log entry" })`Result`,
} satisfies Record<OutcomeLook, unknown>;

/** How many things on the panel wait on Eric. */
export function needCount(
  panel: Pick<TrackerV2WorkPanelResult, "needs" | "grants" | "asks" | "waiting">,
): number {
  const { needs, grants, asks, waiting } = panel;
  return grants.length + asks.length + (needs === null ? 0 : 1) + waiting.length;
}

/** Rows newer than the last look, without Eric's own. A first visit marks none: with everything new, marks say nothing. */
export function isNewOutcome(
  outcome: Pick<TrackerV2WorkOutcome, "id" | "own">,
  seenEventId: number | null,
): boolean {
  return seenEventId !== null && outcome.id > seenEventId && !outcome.own;
}

const FIRST_ROWS = 5;
const FIRST_ROWS_WHEN_QUIET = 3;
const FIRST_ROWS_WHEN_BUSY = 8;
const ROW_STEP = 30;
/** Each row carries its full text and the panel polls, so the first request stays small. */
const FIRST_LIMIT = 10;

/**
 * Rows before "Show earlier" is pressed: five on a first visit, up to eight when more are new, and
 * three when nothing is, so the next step stays on a phone's first screen.
 */
export function firstRowCount(newCount: number, firstVisit: boolean): number {
  if (newCount === 0 && !firstVisit) return FIRST_ROWS_WHEN_QUIET;
  return Math.min(FIRST_ROWS_WHEN_BUSY, Math.max(FIRST_ROWS, newCount));
}

/** Rows after another press, a page at a time so a long history is not polled whole. */
export function nextRowCount(shown: number): number {
  return (Math.floor(shown / ROW_STEP) + 1) * ROW_STEP;
}

/** The `limit` to ask the hub for; the hub refuses more than 500. */
export function outcomeLimit(rows: number | null): number {
  return Math.min(500, rows ?? FIRST_LIMIT);
}

export interface OutcomeDay {
  readonly label: string;
  readonly outcomes: readonly TrackerV2WorkOutcome[];
}

/** Rows under one heading per day, in the order the hub sent them. */
export function outcomeDays(
  outcomes: readonly TrackerV2WorkOutcome[],
  labelOf: (at: string) => string,
): readonly OutcomeDay[] {
  const days: { label: string; outcomes: TrackerV2WorkOutcome[] }[] = [];
  for (const outcome of outcomes) {
    const label = labelOf(outcome.at);
    const last = days.at(-1);
    if (last?.label === label) last.outcomes.push(outcome);
    else days.push({ label, outcomes: [outcome] });
  }
  return days;
}

/** A domain's configured tags, then any its work still carries, each once. */
export function domainTags(
  configured: readonly string[],
  items: readonly Pick<TrackerV2WorkSummary, "tag">[],
): readonly string[] {
  return [...new Set([...configured, ...items.map((item) => item.tag)])].filter(
    (tag) => tag !== "",
  );
}

export interface WorkSection {
  /** Null for the flat list, which has no heading. */
  readonly tag: string | null;
  readonly items: readonly TrackerV2WorkSummary[];
}

/** The rows to show: one flat list, or a section per tag that has work. */
export function workSections(
  items: readonly TrackerV2WorkSummary[],
  options: {
    readonly tag: string | null;
    readonly grouped: boolean;
    readonly tags: readonly string[];
  },
): readonly WorkSection[] {
  const shown = options.tag === null ? items : items.filter((item) => item.tag === options.tag);
  if (!options.grouped) return shown.length === 0 ? [] : [{ tag: null, items: shown }];
  return options.tags
    .map((tag) => ({ tag, items: shown.filter((item) => item.tag === tag) }))
    .filter((section) => section.items.length > 0);
}

/** A readable id for new work. `suffix` keeps two items with one title apart. */
export function newWorkId(title: string, suffix: string): string {
  const slug = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 48)
    .replace(/^-+|-+$/g, "");
  return `${slug || "work"}-${suffix}`;
}

/** Work whose title, summary or id holds every word typed. */
export function searchWork(
  items: readonly TrackerV2WorkSummary[],
  query: string,
): readonly TrackerV2WorkSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    const text = `${item.title} ${item.summary} ${item.id}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** A log reference as Markdown, so chat's renderer opens pull requests, files and threads in T3. */
export function eventRefMarkdown(ref: TrackerV2EventRef): string {
  const label = ref.label.replace(/[\\[\]]/g, "\\$&");
  const target = ref.url ?? ref.path;
  return target === null ? label : `[${label}](<${target.replace(/[<>\n]/g, encodeURIComponent)}>)`;
}
