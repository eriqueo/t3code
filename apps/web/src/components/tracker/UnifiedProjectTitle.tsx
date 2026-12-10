import type { EnvironmentId } from "@t3tools/contracts";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";

import { MarkdownThreadLink } from "../chat/MarkdownThreadLink";
import { TRACKER_PUBLIC_URL } from "./tracker.logic";

export function UnifiedProjectTitle(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly link: string | undefined;
  readonly hubProject?: string | undefined;
}) {
  const link = props.link === undefined ? null : parseThreadLinkHref(props.link);
  if (link === null) {
    return props.hubProject === undefined ? (
      <span className="wrap-anywhere">{props.title}</span>
    ) : (
      <a
        href={`${TRACKER_PUBLIC_URL}/p/${encodeURIComponent(props.hubProject)}`}
        target="_blank"
        rel="noreferrer"
        className="inline-flex min-h-11 min-w-11 items-center wrap-anywhere text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring sm:min-h-0 sm:min-w-0"
      >
        {props.title}
      </a>
    );
  }
  // Sidebar titles wrap rather than ellipsize: a narrow panel must still show the whole name.
  return (
    <span className="min-w-0 max-w-full [&_[data-slot=context-chip-label]]:wrap-anywhere [&_[data-slot=context-chip-label]]:whitespace-normal">
      <MarkdownThreadLink
        environmentId={props.environmentId}
        link={link}
        label={props.title}
        preferLabel
      />
    </span>
  );
}
