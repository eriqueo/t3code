import { createFileRoute } from "@tanstack/react-router";

import { TrackerV2Workspace } from "../components/tracker-v2/TrackerV2Workspace";

export interface TrackerV2Search {
  /** Shows the inbox in place of a domain's work. */
  view?: "inbox";
  /** Absent shows the first domain. */
  domain?: string;
  /** Only this tag's work; absent shows all. */
  tag?: string;
  /** Splits the list into one section per tag. */
  grouped?: true;
  /** Adds finished work to the list. */
  done?: true;
  /** The work item open in the inspector. */
  work?: string;
}

const text = (value: unknown, max: number) =>
  typeof value === "string" && value !== "" ? value.slice(0, max) : undefined;

export const Route = createFileRoute("/_chat/tracker-v2")({
  validateSearch: (raw: Record<string, unknown>): TrackerV2Search => {
    const domain = text(raw.domain, 128);
    const tag = text(raw.tag, 128);
    const work = text(raw.work, 256);
    return {
      ...(raw.view === "inbox" ? { view: "inbox" as const } : {}),
      ...(domain === undefined ? {} : { domain }),
      ...(tag === undefined ? {} : { tag }),
      ...(raw.grouped === true ? { grouped: true as const } : {}),
      ...(raw.done === true ? { done: true as const } : {}),
      ...(work === undefined ? {} : { work }),
    };
  },
  component: TrackerV2Workspace,
});
