/**
 * Scoped permission grants requested by an agent in chat. Claim secrets and
 * tokens are never stored on turn items or logged; T3 creates grants as pending
 * and never approves them.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- reads the host's agenix caller key file once per request.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import {
  CommandId,
  type OrchestratorMcpRequestPermissionInput,
  type OrchestratorMcpRequestPermissionResult,
  OrchestratorMcpFailure,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as TrackerHub from "./TrackerHub.ts";

const DEFAULT_TRACKER_URL = "http://hwc-work:8765";
const DEFAULT_CALLER_KEY_FILE = "/run/agenix/tracker-agent-caller-key";
const DEFAULT_TTL_SECONDS = 14400;
const TRACKER_TIMEOUT_MS = 8_000;

interface TrackerCreateGrantResponse {
  readonly grantId: string;
  readonly enforcer: string;
  readonly action: string;
  readonly resource: string;
  readonly scopeHash: string;
  readonly ttlSeconds: number;
  readonly maxUses?: number | null;
  readonly reason: string;
  readonly status: "pending" | "approved" | "denied" | "revoked" | "expired" | "exhausted";
  readonly expiresAt?: number | string | null;
  readonly decidedBy?: string | null;
  readonly approvedAt?: number | string | null;
  readonly deniedAt?: number | string | null;
  readonly revokedAt?: number | string | null;
  readonly claimSecret: string;
}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

function toIsoTimestamp(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return DateTime.formatIso(DateTime.makeUnsafe(value * 1000));
  }
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : typeof error === "string" ? error : "unknown error";

const cardId = (threadId: ThreadId, requestNamespace: string, key: string): TurnItemId =>
  TurnItemId.make(
    `turn-item:permission-request:${encodeURIComponent(threadId)}:${encodeURIComponent(requestNamespace)}:${encodeURIComponent(key)}`,
  );

function readTrackerCallerKey(): string | null {
  const inline = process.env.HWC_TRACKER_CALLER_KEY?.trim();
  if (inline) return inline;
  const keyFile = process.env.HWC_TRACKER_CALLER_KEY_FILE?.trim() || DEFAULT_CALLER_KEY_FILE;
  try {
    const raw = NodeFS.readFileSync(keyFile, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const value = trimmed.includes("=")
        ? trimmed.slice(trimmed.indexOf("=") + 1).trim()
        : trimmed;
      const unquoted = value.replace(/^["']|["']$/g, "");
      if (unquoted.length > 0) return unquoted;
    }
    return null;
  } catch {
    return null;
  }
}

function trackerBaseUrl(): string {
  const raw =
    process.env.T3CODE_TRACKER_HUB_URL?.trim() ||
    process.env.TRACKER_URL?.trim() ||
    process.env.HWC_TRACKER_URL?.trim() ||
    process.env.TRACKER_HUB_URL?.trim() ||
    DEFAULT_TRACKER_URL;
  return raw.replace(/\/+$/, "");
}

function localHostName(): string {
  return process.env.HWC_HOST_NAME?.trim() || NodeOS.hostname().split(".")[0] || "hwc-work";
}

export class PermissionRequests extends Context.Service<
  PermissionRequests,
  {
    readonly request: (
      scope: McpInvocationContext.McpInvocationScope,
      input: OrchestratorMcpRequestPermissionInput,
    ) => Effect.Effect<OrchestratorMcpRequestPermissionResult, OrchestratorMcpFailure>;
  }
>()("t3/tracker/PermissionRequests") {}

const make = Effect.gen(function* () {
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const trackerHub = yield* Effect.serviceOption(TrackerHub.TrackerHub);
  const projects = yield* Effect.serviceOption(ProjectService.ProjectService);

  const resolveAttribution = Effect.fn("PermissionRequests.resolveAttribution")(function* (
    threadId: ThreadId,
  ) {
    const candidates: Array<ThreadId> = [threadId];
    const seen = new Set<ThreadId>(candidates);
    let workspacePath: string | undefined;
    let cursor: ThreadId | null = threadId;
    for (let depth = 0; depth < 6 && cursor !== null; depth += 1) {
      const current: ThreadId = cursor;
      const shell = yield* threadManagement
        .getThreadShell(current)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell === null) break;
      if (workspacePath === undefined) {
        if (shell.worktreePath) {
          workspacePath = shell.worktreePath;
        } else if (Option.isSome(projects)) {
          const proj = yield* projects.value
            .getById(shell.projectId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isSome(proj)) {
            workspacePath = proj.value.workspaceRoot;
          }
        }
      }
      const rootId = shell.lineage.rootThreadId;
      const parentId = shell.lineage.parentThreadId;
      if (parentId !== null && !seen.has(parentId)) {
        seen.add(parentId);
        candidates.push(parentId);
      }
      if (!seen.has(rootId)) {
        seen.add(rootId);
        candidates.push(rootId);
      }
      cursor = parentId;
    }

    let project: string | undefined;
    let domain: string | undefined;
    if (Option.isSome(trackerHub)) {
      for (const candidate of candidates) {
        if (project === undefined) {
          const owned = yield* trackerHub.value
            .threadOwner({ threadId: candidate })
            .pipe(Effect.orElseSucceed(() => ({ workId: null })));
          if (owned.workId) project = owned.workId;
        }
        if (domain === undefined) {
          const domains = yield* trackerHub.value
            .threadDomains({ threadId: candidate })
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
          if (domains[0]) domain = domains[0];
        }
        if (project !== undefined && domain !== undefined) break;
      }
    }

    if (workspacePath !== undefined) {
      if (domain === undefined) {
        const domainMatch = /\/domain-([a-z0-9-]+)(?:\/|$)/.exec(workspacePath);
        if (domainMatch?.[1]) domain = domainMatch[1];
      }
      if (project === undefined) {
        const workMatch = /\/\.cache\/hwc\/work\/([a-z0-9-]+)(?:\/|$)/.exec(workspacePath);
        if (workMatch?.[1]) project = workMatch[1];
      }
    }

    return { project, domain };
  });

  const request: PermissionRequests["Service"]["request"] = Effect.fn("PermissionRequests.request")(
    function* (scope, input) {
      const threadScope = yield* McpInvocationContext.requireThreadScope(
        scope,
        "t3_request_permission",
      );
      const threadId = threadScope.thread.threadId;
      const environmentId = scope.environmentId;
      const host = localHostName();

      const callerKey = readTrackerCallerKey();
      if (callerKey === null) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "Tracker agent caller key is unavailable on this host; cannot create permission grants.",
        });
      }

      const parent = yield* threadManagement
        .getThreadRecords(threadId, ["runs"], { messageRoles: [] })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: `Unable to read thread state: ${errorMessage(error)}`,
              }),
          ),
        );
      const run = ThreadManagementService.latestActiveRun(parent);
      if (
        run === undefined ||
        run.rootNodeId === null ||
        run.providerInstanceId !== threadScope.thread.providerInstanceId
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Permission requests require an active run in the calling thread.",
        });
      }

      if (input.clientRequestId !== undefined) {
        const existingTurnItemId = cardId(threadId, scope.requestNamespace, input.clientRequestId);
        const existingRecords = yield* threadManagement
          .getThreadRecords(threadId, ["turnItems"], {
            turnItemTypes: ["permission_request"],
            messageRoles: [],
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: `Unable to check existing permission requests: ${errorMessage(error)}`,
                }),
            ),
          );
        const existing = existingRecords.turnItems.find(
          (item) => item.id === existingTurnItemId && item.type === "permission_request",
        );
        if (existing !== undefined && existing.type === "permission_request") {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Permission request ${existing.grantId} already exists for clientRequestId ${input.clientRequestId} (status: ${existing.permissionStatus}); reuse the original claimSecret or pass a new clientRequestId.`,
          });
        }
      }

      const ttlSeconds = input.ttlSeconds ?? DEFAULT_TTL_SECONDS;
      const attribution = yield* resolveAttribution(threadId);
      const hubUrl = trackerBaseUrl();
      const created = yield* Effect.tryPromise({
        try: async () => {
          // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- loopback/tailnet call to Tracker grant API.
          const response = await fetch(`${hubUrl}/api/v1/grants`, {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
              "X-Hwc-Caller-Key": callerKey,
            },
            body: encodeJson({
              enforcer: input.enforcer,
              action: input.action,
              resource: input.resource,
              ttlSeconds,
              ...(input.maxUses === undefined ? {} : { maxUses: input.maxUses }),
              reason: input.reason,
              threadId,
              environmentId,
              host,
              ...(attribution.project === undefined ? {} : { project: attribution.project }),
              ...(attribution.domain === undefined ? {} : { domain: attribution.domain }),
            }),
            signal: AbortSignal.timeout(TRACKER_TIMEOUT_MS),
          });
          const text = await response.text();
          let parsed: unknown = null;
          try {
            parsed = text ? decodeJson(text) : null;
          } catch {
            parsed = null;
          }
          if (!response.ok) {
            let detail = text || response.statusText;
            if (parsed && typeof parsed === "object") {
              const obj = parsed as { reason?: unknown; error?: unknown };
              if (typeof obj.reason === "string" && obj.reason.trim()) {
                detail = obj.reason;
              } else if ("error" in obj) {
                const errVal = obj.error;
                if (typeof errVal === "string" && errVal.trim()) {
                  detail = errVal;
                } else if (errVal && typeof errVal === "object" && "detail" in errVal) {
                  detail = String((errVal as { detail?: unknown }).detail ?? response.statusText);
                }
              }
            }
            throw new Error(`Tracker refused permission grant (${response.status}): ${detail}`);
          }
          if (
            !parsed ||
            typeof parsed !== "object" ||
            !("grantId" in parsed) ||
            !("claimSecret" in parsed)
          ) {
            throw new Error("Tracker returned an unexpected permission grant payload.");
          }
          const payload = parsed as TrackerCreateGrantResponse;
          if (
            typeof payload.grantId !== "string" ||
            !payload.grantId ||
            typeof payload.claimSecret !== "string" ||
            !payload.claimSecret
          ) {
            throw new Error("Tracker response is missing grantId or claimSecret.");
          }
          return payload;
        },
        catch: (error) =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: errorMessage(error),
          }),
      });

      const key = input.clientRequestId ?? created.grantId ?? (yield* random.uuidV4());
      const turnItemId = cardId(threadId, scope.requestNamespace, key);

      yield* threadManagement
        .dispatch({
          type: "permission_request.record",
          commandId: CommandId.make(`permission-request:${turnItemId}:create`),
          threadId,
          runId: run.id,
          nodeId: run.rootNodeId,
          turnItemId,
          grantId: created.grantId,
          enforcer: created.enforcer,
          action: created.action,
          resource: created.resource,
          scopeHash: created.scopeHash,
          ttlSeconds: created.ttlSeconds,
          ...(created.maxUses === undefined ? {} : { maxUses: created.maxUses }),
          reason: created.reason,
          permissionStatus: created.status,
          expiresAt: toIsoTimestamp(created.expiresAt),
          ...(created.decidedBy === undefined ? {} : { decidedBy: created.decidedBy }),
          decidedAt: toIsoTimestamp(created.approvedAt ?? created.deniedAt),
          revokedAt: toIsoTimestamp(created.revokedAt),
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: `Created grant ${created.grantId} in Tracker, but failed to record chat card: ${errorMessage(error)}`,
              }),
          ),
        );

      return {
        status: "pending",
        grantId: created.grantId,
        claimSecret: created.claimSecret,
        scopeHash: created.scopeHash,
        turnItemId,
        enforcer: created.enforcer,
        action: created.action,
        resource: created.resource,
        ttlSeconds: created.ttlSeconds,
        ...(created.maxUses === undefined ? {} : { maxUses: created.maxUses }),
      } as const;
    },
  );

  return PermissionRequests.of({ request });
});

export const layer = Layer.effect(PermissionRequests, make);
