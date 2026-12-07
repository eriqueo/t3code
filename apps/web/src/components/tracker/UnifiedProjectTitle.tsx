import type { EnvironmentId } from "@t3tools/contracts";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";

import { MarkdownThreadLink } from "../chat/MarkdownThreadLink";

export function UnifiedProjectTitle(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly link: string | undefined;
}) {
  const link = props.link === undefined ? null : parseThreadLinkHref(props.link);
  if (link === null) return <span className="wrap-anywhere">{props.title}</span>;
  return (
    <MarkdownThreadLink
      environmentId={props.environmentId}
      link={link}
      label={props.title}
      preferLabel
    />
  );
}
