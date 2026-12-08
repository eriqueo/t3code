import { describe, expect, it } from "vite-plus/test";

import {
  ComposerContextId,
  GuestMessageId,
  MessageId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";

import {
  deriveSuppressedQuietRunIds,
  isAutomatedTrackerWakeMessage,
  isDomainPulseDecisionDigest,
  isEmptyAmbientDecisionDigest,
  resolveUserMessageFileCards,
  resolveUserMessageGrouping,
  resolveUserMessagePresentation,
} from "./userMessage.ts";

describe("resolveUserMessageGrouping", () => {
  const own = { role: "user", text: "hello" };

  it("groups only adjacent own messages", () => {
    expect(resolveUserMessageGrouping(own, own, own)).toEqual({
      groupedWithPrevious: true,
      groupedWithNext: true,
      continuesSteer: false,
    });
    expect(resolveUserMessageGrouping(own, undefined, own)).toMatchObject({
      groupedWithPrevious: false,
      groupedWithNext: true,
    });
    for (const boundary of [
      undefined,
      { ...own, role: "assistant" },
      { ...own, createdBy: "agent" as const },
      { ...own, createdBy: "agent" as const, creationSource: "server" as const },
      { ...own, scheduledTaskId: ScheduledTaskId.make("task") },
      {
        ...own,
        context: {
          guest: { guestMessageId: GuestMessageId.make("guest"), name: "Sam", text: "hi" },
        },
      },
    ]) {
      expect(resolveUserMessageGrouping(own, boundary, boundary)).toEqual({
        groupedWithPrevious: false,
        groupedWithNext: false,
        continuesSteer: false,
      });
      expect(resolveUserMessageGrouping(boundary, own, own)).toEqual({
        groupedWithPrevious: false,
        groupedWithNext: false,
        continuesSteer: false,
      });
    }
  });

  it("shows one label for consecutive steers, including promoted queued messages", () => {
    for (const inputIntent of ["steer", "promoted_queued_to_steer"] as const) {
      const steer = { ...own, inputIntent };
      expect(
        resolveUserMessageGrouping(steer, { ...own, inputIntent: "steer" }, undefined)
          .continuesSteer,
      ).toBe(true);
      expect(
        resolveUserMessageGrouping(
          steer,
          { ...own, inputIntent: "promoted_queued_to_steer" },
          undefined,
        ).continuesSteer,
      ).toBe(true);
      expect(resolveUserMessageGrouping(steer, own, undefined).continuesSteer).toBe(false);
      expect(resolveUserMessageGrouping(own, steer, undefined).continuesSteer).toBe(false);
    }
  });
});

describe("resolveUserMessageFileCards", () => {
  const file = {
    type: "file" as const,
    id: "report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
  };
  const record = {
    ...file,
    version: 1 as const,
    kind: "file" as const,
    contextId: ComposerContextId.make("report"),
    label: file.name,
    attachmentId: file.id,
  };
  const context = { version: 1 as const, records: [record] };
  const reference = "[report.pdf](t3-context://v1/file/report)";

  it("shows file cards for bare attachments and bound file references", () => {
    for (const text of ["", " \n", reference]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toEqual([file]);
    }
    expect(
      resolveUserMessageFileCards({
        text: `${reference}\n${reference}`,
        attachments: [file],
        context,
      }),
    ).toEqual([file]);
  });

  it("keeps words and unavailable or non-file references in the bubble", () => {
    for (const text of [
      `read ${reference}`,
      "[missing.pdf](t3-context://v1/file/missing)",
      "[report.pdf](t3-context://v1/mention/report)",
    ]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toBeNull();
    }
    expect(resolveUserMessageFileCards({ text: reference, attachments: [file] })).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [file],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "file",
              contextId: record.contextId,
              label: file.name,
              payload: {},
            },
          ],
        },
      }),
    ).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [{ ...file, id: "other" }],
        context,
      }),
    ).toBeNull();
  });

  it("keeps media, unknown attachments, and empty messages out of the file cards", () => {
    const media = [
      { ...file, type: "image" as const, name: "photo.png", mimeType: "image/png" },
      { ...file, name: "photo.png", mimeType: "application/octet-stream" },
      { ...file, name: "clip.mp4", mimeType: "video/mp4" },
      { ...file, name: "clip.mov", mimeType: "application/octet-stream" },
      { ...file, name: "voice.mp3", mimeType: "audio/mpeg" },
      { ...file, type: "future" },
    ];
    expect(resolveUserMessageFileCards({ text: "", attachments: [] })).toBeNull();
    for (const attachment of media) {
      expect(resolveUserMessageFileCards({ text: "", attachments: [attachment] })).toBeNull();
      expect(resolveUserMessageFileCards({ text: "", attachments: [file, attachment] })).toBeNull();
    }
  });
});

describe("resolveUserMessagePresentation", () => {
  const legacyText = "[Triggered by schedule task: Daily audit]\n\nCheck for crashes.\n";

  it("preserves user-written and assistant-quoted schedule headers", () => {
    for (const message of [
      { role: "user", createdBy: "user" as const },
      { role: "user" },
      { role: "assistant", createdBy: "agent" as const },
    ]) {
      expect(resolveUserMessagePresentation({ ...message, text: legacyText })).toEqual({
        text: legacyText,
        attribution: null,
        scheduledTaskId: undefined,
      });
    }
  });

  it("hides the prompt that stands in for an attachment-only message", () => {
    for (const text of [
      ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
      `Ultrathink:\n${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`,
    ]) {
      expect(resolveUserMessagePresentation({ role: "user", text })).toEqual({
        text: "",
        attribution: null,
        scheduledTaskId: undefined,
      });
    }
  });

  it("shows a guest's own words and name, not the attributed text the agent reads", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        text: "Message from guest Sam, sent by the owner:\n\nWhy?",
        context: {
          guest: {
            guestMessageId: GuestMessageId.make("guest-message:one"),
            name: "Sam",
            text: "Why?",
          },
        },
      }),
    ).toEqual({ text: "Why?", attribution: "guest", scheduledTaskId: undefined, guestName: "Sam" });
  });

  it("attributes older server-sent restart continuations to T3 Code, not another agent", () => {
    const text = "Note: the T3 server restarted.";
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "agent",
        creationSource: "server",
        text,
      }),
    ).toMatchObject({ attribution: "t3code" });
    for (const creationSource of ["mcp", "provider"] as const) {
      expect(
        resolveUserMessagePresentation({ role: "user", createdBy: "agent", creationSource, text }),
      ).toMatchObject({ attribution: "agent" });
    }
  });

  it("recovers the triggering automation from older scheduler message ids", () => {
    for (const trigger of ["scheduled", "manual"]) {
      expect(
        resolveUserMessagePresentation({
          id: `scheduled-task-message:task:daily-audit:1788661140000:${trigger}`,
          role: "user",
          createdBy: "user",
          text: legacyText,
        }),
      ).toEqual({
        text: "Check for crashes.\n",
        attribution: "automation",
        scheduledTaskId: "task:daily-audit",
      });
    }
  });

  it("treats only server-sent system wakes as automated, whatever their text", () => {
    const text = "The harness release train reported live for Example (example-p1 1a3e160).";
    expect(
      isAutomatedTrackerWakeMessage({
        role: "user",
        creationSource: "server",
        systemWake: true,
        text,
      }),
    ).toBe(true);
    expect(isAutomatedTrackerWakeMessage({ role: "user", creationSource: "server", text })).toBe(
      false,
    );
    for (const creationSource of ["web", "mobile", "mcp"] as const) {
      expect(
        isAutomatedTrackerWakeMessage({ role: "user", creationSource, systemWake: true, text }),
      ).toBe(false);
    }
    expect(
      isAutomatedTrackerWakeMessage({
        role: "assistant",
        creationSource: "server",
        systemWake: true,
        text,
      }),
    ).toBe(false);
  });

  it("attributes server-dispatched Tracker sweep wakes to automation without matching manual user prompts", () => {
    const wakeText =
      "Sweep infra. Read /etc/agent-harness/roles/orchestrator/protocol.md and routing.toml.";
    expect(
      isAutomatedTrackerWakeMessage({ role: "user", creationSource: "server", text: wakeText }),
    ).toBe(true);
    expect(
      isAutomatedTrackerWakeMessage({ role: "user", creationSource: "web", text: wakeText }),
    ).toBe(false);
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        creationSource: "server",
        text: wakeText,
      }),
    ).toEqual({
      text: wakeText,
      attribution: "automation",
      scheduledTaskId: undefined,
    });
  });
});

describe("deriveSuppressedQuietRunIds", () => {
  const now = DateTime.makeUnsafe("2026-12-07T12:00:00Z");
  const threadId = ThreadId.make("thread-1");
  const run1 = RunId.make("run-1");
  const run2 = RunId.make("run-2");
  const projected = (item: any, position: number) => ({
    visibility: "local" as const,
    sourceThreadId: threadId,
    sourceItemId: item.id,
    position,
    item,
  });

  it("suppresses routine quiet runs while keeping failed runs, approvals, digests, and human steers visible", () => {
    const routineWake = projected(
      {
        id: TurnItemId.make("u1"),
        threadId,
        runId: run1,
        nodeId: null,
        type: "user_message",
        messageId: MessageId.make("m1"),
        text: "Sweep infra. Read protocol.md",
        inputIntent: "turn_start",
        createdBy: "user",
        creationSource: "server",
        status: "completed",
        startedAt: now,
        updatedAt: now,
        completedAt: now,
      },
      0,
    );
    const approval = projected(
      {
        id: TurnItemId.make("a1"),
        threadId,
        runId: run2,
        nodeId: null,
        type: "approval_request",
        requestId: "req-1",
        requestKind: "command",
        title: "Run deploy",
        detail: "deploy",
        status: "waiting",
        startedAt: now,
        updatedAt: now,
        completedAt: null,
      },
      1,
    );

    const visibility = deriveSuppressedQuietRunIds(
      [
        { id: run1, quiet: true, status: "completed" },
        { id: run2, quiet: true, status: "running" },
      ],
      [routineWake, approval],
    );
    expect(visibility.quietRunIds.has(run1)).toBe(true);
    expect(visibility.suppressedQuietRunIds.has(run1)).toBe(true);
    expect(visibility.quietRunIds.has(run2)).toBe(true);
    expect(visibility.suppressedQuietRunIds.has(run2)).toBe(false);

    const failed = deriveSuppressedQuietRunIds(
      [{ id: run1, quiet: true, status: "failed" }],
      [routineWake],
    );
    expect(failed.suppressedQuietRunIds.has(run1)).toBe(false);
  });

  it("keeps domain-pulse digests suppressed in quiet runs even with open decisions and Eric waits", () => {
    const routineWake = projected(
      {
        id: TurnItemId.make("u-pulse"),
        threadId,
        runId: run1,
        nodeId: null,
        type: "user_message",
        messageId: MessageId.make("m-pulse"),
        text: "Sweep infra. Read protocol.md",
        inputIntent: "turn_start",
        createdBy: "user",
        creationSource: "server",
        status: "completed",
        startedAt: now,
        updatedAt: now,
        completedAt: now,
      },
      0,
    );
    const makePulseDigest = (id: string, runId: RunId, groupKey: string) => ({
      id: TurnItemId.make(id),
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      title: "Infra pulse",
      type: "decision_digest" as const,
      status: "waiting" as const,
      digestStatus: "current" as const,
      digest: {
        groupKey,
        digestId: id,
        generation: 1,
        title: "Infra pulse",
        generatedAt: "2026-12-07T12:00:00Z",
        decisions: [
          {
            key: "alpha/c1",
            project: "alpha",
            projectTitle: "Alpha",
            cardId: "c1",
            title: "Pick",
            question: "Which?",
            kind: "choice" as const,
            options: [{ id: "a", label: "A" }],
            urgency: "normal" as const,
            version: "v1",
          },
        ],
        waits: [{ text: "Run wizard", on: "eric", key: "wait:infra/wiz" }],
        acknowledgedWaits: [],
        activeProjects: [],
        moved: [],
        watching: [],
      },
      answers: [],
      waitActions: [],
      projectActions: [],
      startedAt: now,
      updatedAt: now,
      completedAt: null,
    });

    const pulseDigest = makePulseDigest("d-pulse", run1, "domain-pulse:infra");
    const genericDigest = makePulseDigest("d-generic", run2, "domain:build");
    expect(isDomainPulseDecisionDigest(pulseDigest)).toBe(true);
    expect(isDomainPulseDecisionDigest(genericDigest)).toBe(false);

    const visibility = deriveSuppressedQuietRunIds(
      [
        { id: run1, quiet: true, status: "completed" },
        { id: run2, quiet: true, status: "completed" },
      ],
      [routineWake, projected(pulseDigest, 1), projected(genericDigest, 2)],
    );
    expect(visibility.suppressedQuietRunIds.has(run1)).toBe(true);
    expect(visibility.suppressedQuietRunIds.has(run2)).toBe(false);
  });

  it("hides ambient digests even when waits are on the shelf", () => {
    const base = {
      id: TurnItemId.make("d1"),
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      title: "Infra pulse",
      type: "decision_digest" as const,
      status: "completed" as const,
      digestStatus: "current" as const,
      digest: {
        groupKey: "domain-pulse:infra",
        digestId: "d1",
        generation: 1,
        title: "Infra pulse",
        generatedAt: "2026-12-07T12:00:00Z",
        decisions: [],
        waits: [{ text: "External wait", on: "vendor" }],
        acknowledgedWaits: [],
        activeProjects: [],
        moved: ["Alpha shipped"],
        watching: [],
      },
      answers: [],
      waitActions: [],
      projectActions: [],
      startedAt: now,
      updatedAt: now,
      completedAt: now,
    };
    expect(isEmptyAmbientDecisionDigest(base)).toBe(true);
    expect(
      isEmptyAmbientDecisionDigest({
        ...base,
        digest: {
          ...base.digest,
          acknowledgedWaits: [{ text: "Shelved wait", key: "wait:a/p1", project: "a", on: "eric" }],
        },
      }),
    ).toBe(true);
  });
});
