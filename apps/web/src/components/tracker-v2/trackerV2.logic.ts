import type {
  TrackerV2Actor,
  TrackerV2EventRef,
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
