import { connectionRoutes, routeHttpBaseUrl } from "@t3tools/client-runtime/connection";
import {
  trackerCardSeen,
  type EnvironmentId,
  type TrackerAckDomainWaitInput,
  type TrackerAnswerCardInput,
  type TrackerAnswerDomainCardInput,
} from "@t3tools/contracts";
import {
  changedDomainCard,
  hubList,
  hubRecord,
  hubText,
  isTrackerProxyRefusal,
  requestTrackerEricProxy as request,
  sameSeen,
  submitTrackerDigestBatch,
  trackerAnswerFields,
  trackerBatchFailure,
  trackerCardFromHub,
  trackerWaitBatch,
  withTrackerProxyRequest,
} from "@t3tools/shared/trackerHubProtocol";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readPreparedConnection } from "../../state/session";

type ProxyConnection = NonNullable<Parameters<typeof request>[3]>;

function makeDesktopProxyConnection(
  fetchTrackerEricProxy: NonNullable<NonNullable<Window["desktopBridge"]>["fetchTrackerEricProxy"]>,
  origin: string,
): ProxyConnection {
  return {
    origin,
    fetch: async (url, init) => {
      const response = await fetchTrackerEricProxy({
        origin,
        path: new URL(url).pathname,
        method: init.method === "POST" ? "POST" : "GET",
        ...(typeof init.body === "string" ? { body: init.body } : {}),
      });
      return {
        status: response.status,
        ok: response.ok,
        headers:
          response.proxyHeader === null
            ? new Headers()
            : new Headers({ "X-Hwc-Tracker-Proxy": response.proxyHeader }),
        text: async () => response.text,
      };
    },
  };
}

function desktopProxyConnection(environmentId: EnvironmentId): ProxyConnection | undefined {
  const bridge = window.desktopBridge;
  if (typeof bridge?.fetchTrackerEricProxy !== "function") return undefined;

  const active = readPreparedConnection(environmentId);
  const entry = appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.get(environmentId);
  // Use HTTPS routes only for the environment that supplied the Tracker data.
  const host = [
    active?.httpBaseUrl,
    ...(entry?.enabled ? connectionRoutes(entry).map(routeHttpBaseUrl) : []),
  ]
    .map((url) => (url ? URL.parse(url) : null))
    .find((url) => url?.protocol === "https:");
  if (!host) return undefined;

  return makeDesktopProxyConnection(bridge.fetchTrackerEricProxy, host.origin);
}

const DEFAULT_DESKTOP_TRACKER_ERIC_PROXY_ORIGINS = [
  "https://t3-work.hwc.iheartwoodcraft.com",
  "https://t3.hwc.iheartwoodcraft.com",
] as const;

function desktopGrantProxyConnections(
  environmentId: EnvironmentId,
): ReadonlyArray<ProxyConnection> {
  const bridge = window.desktopBridge;
  if (typeof bridge?.fetchTrackerEricProxy !== "function") return [];

  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries;
  const origins: string[] = [];
  const addHttpsOrigins = (urls: ReadonlyArray<string | null | undefined>) => {
    for (const raw of urls) {
      const parsed = raw ? URL.parse(raw) : null;
      if (parsed?.protocol === "https:" && !origins.includes(parsed.origin)) {
        origins.push(parsed.origin);
      }
    }
  };

  // Prefer the environment that supplied the grant card first.
  const active = readPreparedConnection(environmentId);
  const entry = catalog.get(environmentId);
  addHttpsOrigins([
    active?.httpBaseUrl,
    ...(entry?.enabled ? connectionRoutes(entry).map(routeHttpBaseUrl) : []),
  ]);

  // Local desktop environments (for example Tailscale Serve on a laptop) expose HTTPS
  // without Caddy's /api/tracker-eric/* proxy. Fall over to other enabled linked
  // environments in the catalog, then the canonical Caddy-fronted Tracker proxy vhosts;
  // every response still requires X-Hwc-Tracker-Proxy: 1.
  for (const [id, candidate] of catalog) {
    if (id === environmentId || !candidate.enabled) continue;
    addHttpsOrigins([
      readPreparedConnection(id)?.httpBaseUrl,
      ...connectionRoutes(candidate).map(routeHttpBaseUrl),
    ]);
  }
  addHttpsOrigins(DEFAULT_DESKTOP_TRACKER_ERIC_PROXY_ORIGINS);

  return origins.map((origin) => makeDesktopProxyConnection(bridge.fetchTrackerEricProxy, origin));
}

export function withTrackerEricProxy<A>(
  operation: (proxy: ReturnType<typeof makeTrackerEricProxy>) => Promise<A>,
  options?: { readonly environmentId?: EnvironmentId; readonly protocol?: string },
) {
  const protocol = options?.protocol ?? globalThis.window?.location.protocol;
  const connection =
    protocol !== "https:" && options?.environmentId !== undefined && typeof window !== "undefined"
      ? desktopProxyConnection(options.environmentId)
      : undefined;
  return withTrackerProxyRequest(
    () => operation(makeTrackerEricProxy(connection)),
    connection ? "https:" : protocol,
  );
}

export async function requestTrackerReleaseDecision(
  environmentId: EnvironmentId,
  releaseId: string,
  kind: "approve" | "reject",
) {
  const path = `/api/tracker-eric/v1/releases/${encodeURIComponent(releaseId)}/${kind}`;
  if (window.location.protocol !== "https:" && window.desktopBridge) {
    const connection = desktopProxyConnection(environmentId);
    return connection?.fetch(`${connection.origin}${path}`, { method: "POST" });
  }
  return fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    redirect: "error",
  });
}

export interface TrackerPermissionGrant {
  readonly id: string;
  readonly enforcer: string;
  readonly action: string;
  readonly resource: string;
  readonly scopeHash: string;
  readonly ttlSeconds: number;
  readonly maxUses: number | null;
  readonly uses: number;
  readonly reason: string;
  readonly status: "pending" | "approved" | "denied" | "revoked" | "expired" | "exhausted";
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly revokedAt: string | null;
}

export type TrackerGrantDecisionKind = "approve" | "deny" | "revoke";

function normalizeTimestamp(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value * 1000).toISOString();
  }
  if (typeof value === "string" && value.trim().length > 0) {
    return value;
  }
  return null;
}

async function sendTrackerGrantRequest(
  environmentId: EnvironmentId,
  path: string,
  method: "GET" | "POST",
  body?: unknown,
): Promise<{
  readonly status: number;
  readonly ok: boolean;
  readonly proxyHeader: string | null;
  readonly text: string;
}> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (window.location.protocol !== "https:" && window.desktopBridge) {
    const connections = desktopGrantProxyConnections(environmentId);
    if (connections.length === 0) {
      throw new Error("No HTTPS Tracker Eric proxy route is available for this environment.");
    }
    let lastUnverified:
      | {
          readonly status: number;
          readonly ok: boolean;
          readonly proxyHeader: string | null;
          readonly text: string;
        }
      | undefined;
    let lastError: unknown;
    for (const connection of connections) {
      try {
        const response = await connection.fetch(`${connection.origin}${path}`, {
          method,
          ...(payload === undefined ? {} : { body: payload }),
        });
        const result = {
          status: response.status,
          ok: response.ok,
          proxyHeader: response.headers.get("X-Hwc-Tracker-Proxy"),
          text: await response.text(),
        };
        if (result.proxyHeader === "1") {
          return result;
        }
        lastUnverified = result;
      } catch (error) {
        lastError = error;
      }
    }
    if (lastUnverified !== undefined) {
      return lastUnverified;
    }
    throw lastError instanceof Error ? lastError : new Error("Tracker Eric proxy request failed.");
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  if (payload !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers,
    redirect: "error",
    ...(payload === undefined ? {} : { body: payload }),
  });
  return {
    status: response.status,
    ok: response.ok,
    proxyHeader: response.headers.get("X-Hwc-Tracker-Proxy"),
    text: await response.text(),
  };
}

function parseTrackerGrantResponse(response: {
  readonly status: number;
  readonly ok: boolean;
  readonly proxyHeader: string | null;
  readonly text: string;
}): TrackerPermissionGrant {
  if (response.proxyHeader !== "1") {
    throw new Error(
      `Tracker Eric proxy marker missing (HTTP ${response.status}). Refusing unverified response.`,
    );
  }
  let parsed: unknown = null;
  try {
    parsed = response.text ? JSON.parse(response.text) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    if (parsed && typeof parsed === "object") {
      const obj = parsed as { reason?: unknown; error?: unknown };
      if (typeof obj.reason === "string" && obj.reason.trim()) {
        detail = obj.reason;
      } else if ("error" in obj) {
        const errVal = obj.error;
        if (typeof errVal === "string" && errVal.trim()) {
          detail = errVal;
        } else if (errVal && typeof errVal === "object" && "detail" in errVal) {
          detail = String((errVal as { detail?: unknown }).detail ?? detail);
        }
      }
    }
    throw new Error(detail);
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Tracker returned an unexpected grant response.");
  }
  const raw = parsed as Record<string, unknown>;
  const id = typeof raw.grantId === "string" && raw.grantId ? raw.grantId : null;
  const enforcer = typeof raw.enforcer === "string" ? raw.enforcer : null;
  const action = typeof raw.action === "string" ? raw.action : null;
  const resource = typeof raw.resource === "string" ? raw.resource : null;
  const scopeHash = typeof raw.scopeHash === "string" ? raw.scopeHash : null;
  const status = raw.status;
  if (
    !id ||
    !enforcer ||
    !action ||
    !resource ||
    !scopeHash ||
    (status !== "pending" &&
      status !== "approved" &&
      status !== "denied" &&
      status !== "revoked" &&
      status !== "expired" &&
      status !== "exhausted")
  ) {
    throw new Error("Tracker grant payload is missing required fields.");
  }
  return {
    id,
    enforcer,
    action,
    resource,
    scopeHash,
    ttlSeconds: typeof raw.ttlSeconds === "number" ? raw.ttlSeconds : 14400,
    maxUses: typeof raw.maxUses === "number" ? raw.maxUses : null,
    uses: typeof raw.uses === "number" ? raw.uses : 0,
    reason: typeof raw.reason === "string" ? raw.reason : "",
    status,
    createdAt: normalizeTimestamp(raw.createdAt) ?? "",
    expiresAt: normalizeTimestamp(raw.expiresAt),
    decidedBy: typeof raw.decidedBy === "string" ? raw.decidedBy : null,
    decidedAt: normalizeTimestamp(raw.approvedAt ?? raw.deniedAt ?? raw.decidedAt),
    revokedAt: normalizeTimestamp(raw.revokedAt),
  };
}

/**
 * Reads authoritative grant state directly from Tracker through the Caddy Eric proxy.
 * Never falls back to t3-serve.
 */
export async function fetchTrackerGrant(
  environmentId: EnvironmentId,
  grantId: string,
): Promise<TrackerPermissionGrant> {
  const path = `/api/tracker-eric/v1/grants/${encodeURIComponent(grantId)}`;
  const response = await sendTrackerGrantRequest(environmentId, path, "GET");
  return parseTrackerGrantResponse(response);
}

/**
 * Submits an Approve, Deny, or Revoke decision directly through the Caddy Eric proxy.
 * Requires `X-Hwc-Tracker-Proxy: 1` with zero fallback. On an ambiguous transport or
 * 5xx error, reconciles once against Tracker so an applied decision is never stranded.
 */
export async function requestTrackerGrantDecision(
  environmentId: EnvironmentId,
  grantId: string,
  decision: TrackerGrantDecisionKind,
  options?: {
    readonly expectedScopeHash?: string;
    readonly ttlSeconds?: number;
    readonly maxUses?: number;
    readonly note?: string;
  },
): Promise<TrackerPermissionGrant> {
  const path = `/api/tracker-eric/v1/grants/${encodeURIComponent(grantId)}/${decision}`;
  const body =
    options &&
    (options.expectedScopeHash !== undefined ||
      options.ttlSeconds !== undefined ||
      options.maxUses !== undefined ||
      options.note)
      ? options
      : {};
  try {
    const response = await sendTrackerGrantRequest(environmentId, path, "POST", body);
    return parseTrackerGrantResponse(response);
  } catch (error) {
    // Re-read authoritative state once so an ambiguous POST does not strand an already-applied grant.
    try {
      const latest = await fetchTrackerGrant(environmentId, grantId);
      const expected =
        decision === "approve" ? "approved" : decision === "deny" ? "denied" : "revoked";
      if (latest.status === expected) {
        return latest;
      }
    } catch {
      // Preserve the original decision failure below.
    }
    throw error;
  }
}

function projectPath(workId: string) {
  return `/v1/projects/${encodeURIComponent(workId)}`;
}

function messengerPath(workId: string, cardId: string, rowId: string) {
  return `${projectPath(workId)}/cards/${encodeURIComponent(cardId)}/messenger/${encodeURIComponent(rowId)}`;
}

function readReplyRow(value: unknown) {
  const row = hubRecord(value);
  const source = URL.parse(hubText(row.sourceUrl));
  if (!source || source.protocol !== "https:" || source.username || source.password) {
    throw new Error("Tracker returned an invalid source link.");
  }
  return {
    id: hubText(row.id),
    recipient: hubText(row.recipient),
    excerpt: hubText(row.excerpt),
    draft: hubText(row.draft),
    sourceUrl: source.href,
    crmMessengerLeadId: hubText(row.crmMessengerLeadId),
    crmMessengerPsid: hubText(row.crmMessengerPsid),
    crmMessengerSend: row.crmMessengerSend === true,
    postedAt: hubText(row.postedAt),
    capturedAt: hubText(row.capturedAt),
  };
}

export interface MessengerPreview {
  readonly row?: ReturnType<typeof readReplyRow>;
  readonly target: Readonly<Record<string, unknown>>;
  readonly proof: string;
  readonly previousRequestId: string | null;
  readonly name: string;
  readonly message: string;
  readonly newest: { readonly text: string; readonly date: string; readonly direction: string };
}

export interface ManualReplyDecision {
  readonly id: string;
  readonly disposition:
    | "approved_for_manual_posting"
    | "approved_for_crm_handoff"
    | "held"
    | "rework";
  readonly note?: string;
  readonly text: string;
}

function makeTrackerEricProxy(connection?: ProxyConnection) {
  const send = (path: string, body?: unknown, allowFallback = true) =>
    request(path, body, allowFallback, connection);

  async function revision(path: string, allowFallback = true) {
    const result = hubText((await send(path, undefined, allowFallback)).revision);
    if (result === "") throw new Error("Tracker did not return a project revision.");
    return result;
  }

  async function answer(
    workId: string,
    cardId: string,
    checkCard: (
      raw: Readonly<Record<string, unknown>> | undefined,
    ) => Promise<Record<string, unknown>>,
  ) {
    const workPath = projectPath(workId);
    for (let attempt = 0; ; attempt += 1) {
      const expectedRevision = await revision(workPath);
      const project = await send(`/projects/${encodeURIComponent(workId)}`);
      const card = hubList(project.cards)
        .map(hubRecord)
        .find((row) => hubText(row.id) === cardId);
      const fields = await checkCard(card);
      try {
        return await send(`${workPath}/cards/${encodeURIComponent(cardId)}/answer`, {
          schemaVersion: 1,
          expectedRevision,
          ...fields,
        });
      } catch (error) {
        if (isTrackerProxyRefusal(error) && error.code === "stale-revision" && attempt === 0) {
          continue;
        }
        throw error;
      }
    }
  }

  return {
    async readManualReplyReview(workId: string, cardId: string) {
      const project = await send(projectPath(workId), undefined, false);
      const card = hubList(project.cards)
        .map(hubRecord)
        .find((row) => row.id === cardId);
      if (card === undefined) throw new Error("This review is unavailable.");
      const revision = hubText(project.revision);
      const stored = hubList(hubRecord(project.record).cards)
        .map(hubRecord)
        .find((row) => row.id === cardId);
      const review = hubRecord(stored?.replyReview);
      const rows = hubList(review.rows).map(readReplyRow);
      if (!revision || rows.length === 0 || rows.some((row) => !row.id)) {
        throw new Error("Tracker did not return a reply review.");
      }
      const saved = hubList(
        hubRecord(hubRecord(hubRecord(project.decisions).cards)[cardId]).replyDecisions,
      ).map(hubRecord);
      return { revision, rows, source: hubText(review.source), saved };
    },

    async readMessengerPreview(
      workId: string,
      cardId: string,
      rowId: string,
    ): Promise<MessengerPreview> {
      const preview = await send(messengerPath(workId, cardId, rowId), undefined, false);
      const newest = hubRecord(preview.newestMessage);
      return {
        ...(preview.row ? { row: readReplyRow(preview.row) } : {}),
        target: hubRecord(preview.target),
        proof: hubText(preview.proof),
        previousRequestId: hubText(preview.previousRequestId) || null,
        name: hubText(preview.name),
        message: hubText(preview.message),
        newest: {
          text: hubText(newest.text),
          date: hubText(newest.sent_at),
          direction: hubText(newest.direction),
        },
      };
    },

    async confirmMessenger(
      workId: string,
      cardId: string,
      rowId: string,
      preview: MessengerPreview,
      text: string,
    ) {
      const response = await send(
        messengerPath(workId, cardId, rowId),
        {
          schemaVersion: 1,
          target: preview.target,
          proof: preview.proof,
          previousRequestId: preview.previousRequestId,
          text,
        },
        false,
      );
      if (!hubText(response.requestId))
        throw new Error("Tracker did not confirm the Messenger send.");
    },

    async saveManualReplyReview(
      workId: string,
      cardId: string,
      expectedRevision: string,
      replyDecisions: ReadonlyArray<ManualReplyDecision>,
    ) {
      const result = await send(
        `${projectPath(workId)}/cards/${encodeURIComponent(cardId)}/answer`,
        { schemaVersion: 1, expectedRevision, replyDecisions },
        false,
      );
      if (hubRecord(result.card).ok !== true)
        throw new Error("Tracker did not confirm the review.");
      return true;
    },

    submitDigest: (
      item: Parameters<typeof submitTrackerDigestBatch>[0],
      input: Parameters<typeof submitTrackerDigestBatch>[1],
    ) => submitTrackerDigestBatch(item, input, connection),

    async answerCard(input: TrackerAnswerCardInput) {
      await answer(input.workId, input.card.id, async (raw) => {
        if (raw === undefined || !sameSeen(trackerCardSeen(trackerCardFromHub(raw)), input.card)) {
          throw new Error(
            `${input.card.title || input.card.id} changed while you read it. Read it again; your text is kept.`,
          );
        }
        return trackerAnswerFields(input);
      });
      return true;
    },

    async answerDomainCard(input: TrackerAnswerDomainCardInput): Promise<{
      readonly handoffError?: string;
    }> {
      const result = await answer(input.workId, input.cardId, async (raw) => {
        const card = raw === undefined ? undefined : trackerCardFromHub(raw);
        const changed = await changedDomainCard(input, card, raw);
        if (changed !== null) throw new Error(changed);
        return trackerAnswerFields(input, card);
      });
      const routing = hubText(hubRecord(result.card).routing) || hubText(result.routing);
      if (input.autoHandoff === true && routing === "none") {
        try {
          const path = projectPath(input.workId);
          const expectedRevision = hubText(result.revision) || (await revision(path, false));
          await send(`${path}/handoff`, { schemaVersion: 1, expectedRevision }, false);
        } catch (error) {
          return { handoffError: error instanceof Error ? error.message : String(error) };
        }
      }
      return {};
    },

    async ackDomainWait(input: TrackerAckDomainWaitInput) {
      const batch = await trackerWaitBatch(input);
      const result = await send("/v1/answers/batch", batch);
      const failure = trackerBatchFailure(result, batch);
      if (failure !== null) throw new Error(failure.detail);
      return true;
    },
  };
}
