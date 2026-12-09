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

  return {
    origin: host.origin,
    fetch: async (url, init) => {
      const response = await bridge.fetchTrackerEricProxy({
        origin: host.origin,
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

function projectPath(workId: string) {
  return `/v1/projects/${encodeURIComponent(workId)}`;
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
