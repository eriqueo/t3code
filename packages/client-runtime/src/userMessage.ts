import {
  type ChatAttachment,
  type ChatFileAttachment,
  type ComposerContextRecord,
  type GuestMessageAttribution,
  type OrchestrationMessageContext,
  type OrchestrationV2Actor,
  type OrchestrationV2CreationSource,
  type OrchestrationV2IdleCompaction,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type OrchestrationV2UserMessageInputIntent,
  type RunId,
  type ReviewCommentContextRecord,
  ScheduledTaskId,
} from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { imageMimeType } from "@t3tools/shared/image";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import { isFileQuoteReviewComment } from "@t3tools/shared/reviewCommentFormat";
import { videoMimeType } from "@t3tools/shared/video";
import { msg } from "gt-i18n";

/** The working row while T3 Code's own compaction runs. */
export const IDLE_COMPACTING_LABELS = {
  beforeCacheExpires: msg("Compacting before the cache expires…"),
  onReturn: msg("Compacting…"),
} satisfies Record<OrchestrationV2IdleCompaction, string>;

/** Leads the finished compaction's token counts, in place of "Context compacted". */
export const IDLE_COMPACTION_TITLES = {
  beforeCacheExpires: msg("Auto-compacted before cache expiry"),
  onReturn: msg("Context compacted before sending"),
} satisfies Record<OrchestrationV2IdleCompaction, string>;

const LEGACY_AUTOMATION_PREFIX = /^\[Triggered by schedule task: [^\r\n]+\]\r?\n\r?\n/;
const LEGACY_AUTOMATION_MESSAGE_ID = /^scheduled-task-message:(.+):\d+:(?:scheduled|manual)$/;
const AUTOMATED_TRACKER_WAKE_PREFIX = /^Sweep [A-Za-z0-9][A-Za-z0-9._-]*\.\s+Read\b/;

/**
 * Machine-to-agent wakes injected via the server HTTP API: messages sent with `systemWake`
 * (release-train reports, Tracker watch and intake wakes) and older Tracker sweep wakes
 * recognized by their opening. Requiring `creationSource === "server"` guarantees a human
 * message typed from web or mobile is never treated as an automated wake.
 */
export function isAutomatedTrackerWakeMessage(message: {
  readonly role?: string;
  readonly creationSource?: OrchestrationV2CreationSource;
  readonly systemWake?: boolean | undefined;
  readonly text: string;
}): boolean {
  if (message.role !== undefined && message.role !== "user") return false;
  if (message.creationSource !== "server") return false;
  return message.systemWake === true || AUTOMATED_TRACKER_WAKE_PREFIX.test(message.text.trim());
}

/** Acknowledged waits live in the sidebar and do not make an ambient digest visible. */
export function isEmptyAmbientDecisionDigest(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "decision_digest" }>,
): boolean {
  const { digest } = item;
  const hasEricWait = digest.waits.some((wait) => wait.on === "eric");
  return (
    digest.decisions.length === 0 &&
    !hasEricWait &&
    item.answers.length === 0 &&
    item.waitActions.length === 0 &&
    item.projectActions.length === 0
  );
}

/** Domain pulse digests live in the sidebar panel, never inline in chat timelines. */
export function isDomainPulseDecisionDigest(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "decision_digest" }>,
): boolean {
  return item.digest.groupKey.startsWith("domain-pulse:");
}

export interface QuietRunVisibility {
  readonly quietRunIds: ReadonlySet<RunId>;
  readonly suppressedQuietRunIds: ReadonlySet<RunId>;
}

/**
 * Single producer for quiet background run suppression across web and native mobile.
 * A `quiet: true` run is suppressed from the conversation timeline unless it failed,
 * received a human message, emitted an explicit `send_to_user` message, or produced an
 * interactive/decision item that needs Eric's attention.
 */
export function deriveSuppressedQuietRunIds(
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "quiet" | "status">> | undefined,
  visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): QuietRunVisibility {
  const quietRunIds = new Set<RunId>();
  const failedRunIds = new Set<RunId>();
  for (const run of runs ?? []) {
    if (run.quiet !== true) continue;
    quietRunIds.add(run.id);
    if (run.status === "failed") {
      failedRunIds.add(run.id);
    }
  }
  for (const row of visibleTurnItems) {
    if (row.runQuiet === true && row.item.runId !== null) {
      quietRunIds.add(row.item.runId);
      if (row.runFailed === true) {
        failedRunIds.add(row.item.runId);
      }
    }
  }
  const suppressedQuietRunIds = new Set<RunId>();
  for (const runId of quietRunIds) {
    if (!failedRunIds.has(runId)) {
      suppressedQuietRunIds.add(runId);
    }
  }
  if (suppressedQuietRunIds.size === 0) {
    return { quietRunIds, suppressedQuietRunIds };
  }
  for (const { item } of visibleTurnItems) {
    if (item.runId === null || !suppressedQuietRunIds.has(item.runId)) continue;
    if (
      item.type === "error" ||
      item.type === "approval_request" ||
      item.type === "user_input_request" ||
      item.type === "secret_request" ||
      item.type === "link_request" ||
      item.type === "permission_request" ||
      item.type === "feedback_request" ||
      (item.type === "decision_digest" &&
        item.digestStatus !== "superseded" &&
        !isDomainPulseDecisionDigest(item) &&
        !isEmptyAmbientDecisionDigest(item)) ||
      (item.type === "user_message" &&
        (item.creationSource === "web" || item.creationSource === "mobile")) ||
      (item.type === "dynamic_tool" &&
        item.status === "completed" &&
        sentMessageFromToolItem(item) !== undefined)
    ) {
      suppressedQuietRunIds.delete(item.runId);
    }
  }
  return { quietRunIds, suppressedQuietRunIds };
}

export function fileQuotePreview(record: ReviewCommentContextRecord) {
  // A selection within an excerpt can have a zero-based index relative to that excerpt.
  const firstLine = Number(/^L(\d+)/u.exec(record.rangeLabel)?.[1]) || record.startIndex + 1;
  const lines = record.diff.split(/\r?\n/, 2).map((text, offset) => ({
    number: firstLine + offset,
    text,
  }));
  return {
    lines,
    code: lines.some((line) => line.text.length > 1_000)
      ? null
      : lines.map((line) => line.text).join("\n"),
  };
}

export function splitUserMessageFileQuotes(
  source: string,
  records?: readonly ComposerContextRecord[],
) {
  const quotes: { record: ReviewCommentContextRecord; start: number }[] = [];
  if (!records?.some((record) => record.kind === "review-comment")) {
    return { text: source, quotes };
  }
  let text = "";
  let cursor = 0;
  for (const ref of collectComposerContextReferences(source)) {
    if (ref.kind !== "review-comment") continue;
    const record = records.find((item) => item.contextId === ref.contextId);
    if (
      record?.kind !== "review-comment" ||
      !("sectionId" in record) ||
      record.pullRequest ||
      !isFileQuoteReviewComment(record)
    ) {
      continue;
    }
    quotes.push({ record, start: ref.start });
    text += source.slice(cursor, ref.start);
    cursor = ref.end;
    if (source[cursor] === " " && (!text || text.endsWith(" "))) cursor++;
  }
  return { text: text + source.slice(cursor), quotes };
}

export function resolveUserMessageFileCards(message: {
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly context?: OrchestrationMessageContext | undefined;
}): ReadonlyArray<ChatFileAttachment> | null {
  const files = message.attachments.filter(
    (attachment): attachment is ChatFileAttachment =>
      attachment.type === "file" &&
      imageMimeType(attachment) === null &&
      videoMimeType(attachment) === null &&
      filePreviewKind(attachment) !== "audio",
  );
  if (files.length === 0 || files.length !== message.attachments.length) return null;
  const fileIds = new Set(files.map((file) => file.id));
  const remaining = replaceComposerContextReferences(message.text, (reference) => {
    const record = message.context?.records.find((item) => item.contextId === reference.contextId);
    return reference.kind === "file" &&
      record?.kind === "file" &&
      "attachmentId" in record &&
      fileIds.has(record.attachmentId)
      ? ""
      : reference.label || reference.kind;
  });
  return remaining.trim() === "" ? files : null;
}

export function resolveUserMessagePresentation(message: {
  readonly id?: string;
  readonly role: string;
  readonly text: string;
  readonly createdBy?: OrchestrationV2Actor;
  readonly creationSource?: OrchestrationV2CreationSource;
  readonly scheduledTaskId?: ScheduledTaskId | undefined;
  readonly context?: { readonly guest?: GuestMessageAttribution | undefined } | undefined;
}): {
  readonly text: string;
  readonly attribution: "automation" | "agent" | "t3code" | "guest" | null;
  readonly scheduledTaskId: ScheduledTaskId | undefined;
  /** Set when `attribution` is "guest". */
  readonly guestName?: string;
} {
  if (message.role !== "user") {
    return { text: message.text, attribution: null, scheduledTaskId: undefined };
  }
  // The stored text names the guest for the agent; people see the guest's own words.
  const guest = message.context?.guest;
  if (guest !== undefined) {
    return {
      text: guest.text,
      attribution: "guest",
      scheduledTaskId: undefined,
      guestName: guest.name,
    };
  }
  if (message.scheduledTaskId !== undefined) {
    return {
      text: message.text,
      attribution: "automation",
      scheduledTaskId: message.scheduledTaskId,
    };
  }
  const legacyPrefix = LEGACY_AUTOMATION_PREFIX.exec(message.text);
  const legacyTaskId = legacyPrefix
    ? LEGACY_AUTOMATION_MESSAGE_ID.exec(message.id ?? "")?.[1]
    : undefined;
  if (legacyPrefix !== null && (legacyTaskId !== undefined || message.createdBy === "agent")) {
    return {
      text: message.text.slice(legacyPrefix[0].length),
      attribution: "automation",
      scheduledTaskId: legacyTaskId === undefined ? undefined : ScheduledTaskId.make(legacyTaskId),
    };
  }
  if (isAutomatedTrackerWakeMessage(message)) {
    return {
      text: message.text,
      attribution: "automation",
      scheduledTaskId: undefined,
    };
  }
  return {
    // The agent needs words to start a turn; people sent only the attachments.
    text: isAttachmentOnlyBootstrapPrompt(message.text) ? "" : message.text,
    attribution:
      message.createdBy !== "agent"
        ? null
        : message.creationSource === "server"
          ? "t3code"
          : "agent",
    scheduledTaskId: undefined,
  };
}

type GroupableUserMessage = Parameters<typeof resolveUserMessagePresentation>[0] & {
  readonly inputIntent?: OrchestrationV2UserMessageInputIntent;
};

export function resolveUserMessageGrouping(
  message: GroupableUserMessage | undefined,
  previous: GroupableUserMessage | undefined,
  next: GroupableUserMessage | undefined,
) {
  const isOwnMessage = (value: GroupableUserMessage | undefined) =>
    value?.role === "user" && resolveUserMessagePresentation(value).attribution === null;
  const isSteer = (value: GroupableUserMessage | undefined) =>
    value?.inputIntent === "steer" || value?.inputIntent === "promoted_queued_to_steer";
  const groupedWithPrevious = isOwnMessage(message) && isOwnMessage(previous);
  return {
    groupedWithPrevious,
    groupedWithNext: isOwnMessage(message) && isOwnMessage(next),
    continuesSteer: groupedWithPrevious && isSteer(message) && isSteer(previous),
  };
}
