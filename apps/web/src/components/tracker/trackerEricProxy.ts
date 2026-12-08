import {
  trackerCardSeen,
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

export function withTrackerEricProxy<A>(
  operation: (proxy: typeof trackerEricProxy) => Promise<A>,
  protocol = typeof window === "undefined" ? undefined : window.location.protocol,
) {
  return withTrackerProxyRequest(() => operation(trackerEricProxy), protocol);
}

function projectPath(workId: string) {
  return `/v1/projects/${encodeURIComponent(workId)}`;
}

async function revision(path: string, allowFallback = true) {
  const result = hubText((await request(path, undefined, allowFallback)).revision);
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
    const project = await request(`/projects/${encodeURIComponent(workId)}`);
    const card = hubList(project.cards)
      .map(hubRecord)
      .find((row) => hubText(row.id) === cardId);
    const fields = await checkCard(card);
    try {
      return await request(`${workPath}/cards/${encodeURIComponent(cardId)}/answer`, {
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

const trackerEricProxy = {
  submitDigest: submitTrackerDigestBatch,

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
        await request(`${path}/handoff`, { schemaVersion: 1, expectedRevision }, false);
      } catch (error) {
        return { handoffError: error instanceof Error ? error.message : String(error) };
      }
    }
    return {};
  },

  async ackDomainWait(input: TrackerAckDomainWaitInput) {
    const batch = await trackerWaitBatch(input);
    const result = await request("/v1/answers/batch", batch);
    const failure = trackerBatchFailure(result, batch);
    if (failure !== null) throw new Error(failure.detail);
    return true;
  },
};
