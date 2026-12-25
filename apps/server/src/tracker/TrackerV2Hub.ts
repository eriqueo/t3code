import {
  TrackerPermissionGrantSummary,
  type TrackerV2GrantInput,
  TrackerV2AskResult,
  TrackerV2DomainResult,
  TrackerV2DomainsResult,
  TrackerV2Error,
  TrackerV2EventResult,
  TrackerV2HealthResult,
  TrackerV2InboxResult,
  TrackerV2WorkDetailResult,
  TrackerV2WorkListResult,
  TrackerV2WorkPanelResult,
  TrackerV2WorkResult,
  TrackerV2WorkSeenResult,
  type TrackerV2AskAnswerInput,
  type TrackerV2AskCreateInput,
  type TrackerV2AskDismissInput,
  type TrackerV2EventAddInput,
  type TrackerV2InboxInput,
  type TrackerV2UpdateDomainInput,
  type TrackerV2WorkCreateInput,
  type TrackerV2WorkDetailInput,
  type TrackerV2WorkListInput,
  type TrackerV2WorkPanelInput,
  type TrackerV2WorkSeenInput,
  type TrackerV2WorkUpdateInput,
} from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import {
  DEFAULT_TRACKER_V2_URL,
  readCallerKeyFile,
  readTrackerCallerKey,
} from "./trackerCaller.ts";

const TIMEOUT = "5 seconds";
const MAX_DETAIL = 300;

type Reply<S extends Schema.Top> = Effect.Effect<S["Type"], TrackerV2Error>;

/**
 * Tracker v2's HTTP API as an Effect service. It adds nothing of T3's to the hub: a T3 thread
 * reaches it only as the opaque `session` a caller passes in. Agents write to the hub through its
 * own `tracker-v2` CLI, so this has no MCP tools.
 */
export class TrackerV2Hub extends Context.Service<
  TrackerV2Hub,
  {
    readonly grant: (
      input: typeof TrackerV2GrantInput.Type,
    ) => Reply<typeof TrackerPermissionGrantSummary>;
    readonly health: Reply<typeof TrackerV2HealthResult>;
    readonly domains: Reply<typeof TrackerV2DomainsResult>;
    readonly updateDomain: (
      input: TrackerV2UpdateDomainInput,
    ) => Reply<typeof TrackerV2DomainResult>;
    readonly workList: (input: TrackerV2WorkListInput) => Reply<typeof TrackerV2WorkListResult>;
    readonly workDetail: (
      input: TrackerV2WorkDetailInput,
    ) => Reply<typeof TrackerV2WorkDetailResult>;
    readonly workPanel: (input: TrackerV2WorkPanelInput) => Reply<typeof TrackerV2WorkPanelResult>;
    readonly workSeen: (input: TrackerV2WorkSeenInput) => Reply<typeof TrackerV2WorkSeenResult>;
    readonly workCreate: (input: TrackerV2WorkCreateInput) => Reply<typeof TrackerV2WorkResult>;
    readonly workUpdate: (input: TrackerV2WorkUpdateInput) => Reply<typeof TrackerV2WorkResult>;
    readonly inbox: (input: TrackerV2InboxInput) => Reply<typeof TrackerV2InboxResult>;
    readonly askCreate: (input: TrackerV2AskCreateInput) => Reply<typeof TrackerV2AskResult>;
    readonly askAnswer: (input: TrackerV2AskAnswerInput) => Reply<typeof TrackerV2AskResult>;
    readonly askDismiss: (input: TrackerV2AskDismissInput) => Reply<typeof TrackerV2AskResult>;
    readonly eventAdd: (input: TrackerV2EventAddInput) => Reply<typeof TrackerV2EventResult>;
  }
>()("t3/tracker/TrackerV2Hub") {}

/** The hub's `error` or `message` text, bounded; anything else is named by its status alone. */
const refusalText = (body: unknown, status: number): string => {
  const fields = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const nested =
    typeof fields.error === "object" && fields.error !== null
      ? (fields.error as Record<string, unknown>)
      : {};
  const text = [fields.error, fields.reason, fields.message, nested.message, nested.detail]
    .find((value): value is string => typeof value === "string" && value.trim().length > 0)
    ?.trim();
  return text?.slice(0, MAX_DETAIL) ?? `Tracker refused the request (HTTP ${status}).`;
};

const refusalReason = (status: number): TrackerV2Error["reason"] =>
  status === 404 ? "notFound" : status === 409 ? "conflict" : "refused";

const make = Effect.fn("TrackerV2Hub.make")(function* (options: {
  readonly url: string;
  readonly callerKey: string | null;
}) {
  const client = yield* HttpClient.HttpClient;
  const base = `${options.url.replace(/\/+$/, "")}/api/v2`;

  const send = <S extends Schema.Codec<unknown, unknown>>(
    request: HttpClientRequest.HttpClientRequest,
    schema: S,
    key = options.callerKey,
  ): Reply<S> =>
    client
      .execute(
        key === null ? request : HttpClientRequest.setHeader(request, "X-Hwc-Caller-Key", key),
      )
      .pipe(
        // The message alone: the error itself holds the request, with the caller key in its headers.
        Effect.tapError((cause) => Effect.logDebug("Tracker v2 request failed", cause.message)),
        Effect.mapError(
          () =>
            new TrackerV2Error({
              reason: "unreachable",
              status: null,
              detail: "Could not reach Tracker.",
            }),
        ),
        Effect.flatMap((response) =>
          response.status >= 200 && response.status < 300
            ? HttpClientResponse.schemaBodyJson(schema)(response).pipe(
                Effect.tapError(() => Effect.logWarning("Tracker v2 answer did not decode")),
                Effect.mapError(
                  () =>
                    new TrackerV2Error({
                      reason: "invalidResponse",
                      status: response.status,
                      detail: "Tracker sent an answer this server does not understand.",
                    }),
                ),
              )
            : response.json.pipe(
                Effect.orElseSucceed(() => null),
                Effect.flatMap((body) =>
                  Effect.fail(
                    new TrackerV2Error({
                      reason: refusalReason(response.status),
                      status: response.status,
                      detail: refusalText(body, response.status),
                    }),
                  ),
                ),
              ),
        ),
        // A write that timed out may still have landed, so nothing here retries one.
        Effect.timeoutOrElse({
          duration: TIMEOUT,
          orElse: () =>
            Effect.fail(
              new TrackerV2Error({
                reason: "unreachable",
                status: null,
                detail: "Tracker took too long to answer.",
              }),
            ),
        }),
        Effect.scoped,
      );

  const segment = encodeURIComponent;
  const get = (path: string, query: Record<string, string | undefined> = {}) =>
    HttpClientRequest.get(`${base}${path}`).pipe(HttpClientRequest.setUrlParams(query));
  const post = (path: string, body: unknown) =>
    HttpClientRequest.post(`${base}${path}`).pipe(HttpClientRequest.bodyJsonUnsafe(body));
  const patch = (path: string, body: unknown) =>
    HttpClientRequest.patch(`${base}${path}`).pipe(HttpClientRequest.bodyJsonUnsafe(body));

  return TrackerV2Hub.of({
    grant: Effect.fn("TrackerV2Hub.grant")(({ grantId }) =>
      send(
        get(`/grants/${segment(grantId)}`),
        TrackerPermissionGrantSummary,
        options.callerKey ?? readTrackerCallerKey(),
      ),
    ),
    health: send(get("/health"), TrackerV2HealthResult).pipe(
      Effect.withSpan("TrackerV2Hub.health"),
    ),
    domains: send(get("/domains"), TrackerV2DomainsResult).pipe(
      Effect.withSpan("TrackerV2Hub.domains"),
    ),
    updateDomain: Effect.fn("TrackerV2Hub.updateDomain")(({ id, ...body }) =>
      send(patch(`/domains/${segment(id)}`, body), TrackerV2DomainResult),
    ),
    workList: Effect.fn("TrackerV2Hub.workList")((query) =>
      send(get("/work", query), TrackerV2WorkListResult),
    ),
    workDetail: Effect.fn("TrackerV2Hub.workDetail")(({ id, ...query }) =>
      send(get(`/work/${segment(id)}`, query), TrackerV2WorkDetailResult),
    ),
    workPanel: Effect.fn("TrackerV2Hub.workPanel")(({ id, limit }) =>
      send(
        get(`/work/${segment(id)}/panel`, { limit: limit?.toString() }),
        TrackerV2WorkPanelResult,
      ),
    ),
    workSeen: Effect.fn("TrackerV2Hub.workSeen")(({ id, ...body }) =>
      send(post(`/work/${segment(id)}/seen`, body), TrackerV2WorkSeenResult),
    ),
    workCreate: Effect.fn("TrackerV2Hub.workCreate")((body) =>
      send(post("/work", body), TrackerV2WorkResult),
    ),
    workUpdate: Effect.fn("TrackerV2Hub.workUpdate")(({ id, ...body }) =>
      send(patch(`/work/${segment(id)}`, body), TrackerV2WorkResult),
    ),
    inbox: Effect.fn("TrackerV2Hub.inbox")((query) =>
      send(get("/inbox", query), TrackerV2InboxResult),
    ),
    askCreate: Effect.fn("TrackerV2Hub.askCreate")(({ workId, ...body }) =>
      send(post(`/work/${segment(workId)}/asks`, body), TrackerV2AskResult),
    ),
    askAnswer: Effect.fn("TrackerV2Hub.askAnswer")(({ id, ...body }) =>
      send(post(`/asks/${segment(id)}/answer`, body), TrackerV2AskResult),
    ),
    askDismiss: Effect.fn("TrackerV2Hub.askDismiss")(({ id, ...body }) =>
      send(post(`/asks/${segment(id)}/dismiss`, body), TrackerV2AskResult),
    ),
    eventAdd: Effect.fn("TrackerV2Hub.eventAdd")(({ workId, ...body }) =>
      send(post(`/work/${segment(workId)}/events`, body), TrackerV2EventResult),
    ),
  });
});

const settings = Config.all({
  url: Config.String("TRACKER_V2_URL").pipe(Config.withDefault(DEFAULT_TRACKER_V2_URL)),
  callerKey: Config.option(Config.String("TRACKER_V2_CALLER_KEY")),
  callerKeyFile: Config.option(Config.String("TRACKER_V2_CALLER_KEY_FILE")),
});

export const layer = Layer.effect(
  TrackerV2Hub,
  Effect.gen(function* () {
    const { url, callerKey, callerKeyFile } = yield* settings;
    const fromFile = Option.isSome(callerKeyFile) ? readCallerKeyFile(callerKeyFile.value) : null;
    if (Option.isSome(callerKeyFile) && fromFile === null) {
      yield* Effect.logWarning("TRACKER_V2_CALLER_KEY_FILE holds no readable key");
    }
    return yield* make({
      url,
      callerKey: Option.getOrNull(callerKey) ?? fromFile,
    });
  }),
);
