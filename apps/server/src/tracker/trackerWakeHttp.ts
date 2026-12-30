import { TrackerThreadLifecycle, TrackerV2Wake } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { isLocalProcessRequest, isTrackerPeer } from "../auth/utils.ts";
import { localHostName, readTrackerCallerKey } from "./trackerCaller.ts";
import * as TrackerAskWakes from "./TrackerAskWakes.ts";

const MAX_BODY = ByteSize.bytes(256 * 1024);

const refuse = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ ok: false, error }, { status });

/** Only the local hub or the authenticated fleet hub can wake a thread or change its state. */
const hubRoute = <Body extends Pick<TrackerV2Wake, "session">>(
  path: "/api/tracker/wake" | "/api/tracker/thread-lifecycle",
  peer: string | undefined,
  options: {
    readonly schema: Schema.Codec<Body, unknown>;
    readonly invalid: string;
    readonly failed: string;
    readonly handle: (body: Body) => Effect.Effect<object, TrackerAskWakes.TrackerAskWakeError>;
  },
) => {
  const decode = Schema.decodeUnknownEffect(options.schema);
  return HttpRouter.add(
    "POST",
    path,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const local = isLocalProcessRequest(request);
      if (!local && !isTrackerPeer(request, peer, readTrackerCallerKey)) {
        return refuse(403, "untrusted_peer");
      }
      const body = yield* request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_BODY),
        Effect.flatMap(decode),
        Effect.option,
      );
      if (Option.isNone(body)) return refuse(400, options.invalid);
      const { session } = body.value;
      if (session?.surface === "t3" && session.host !== localHostName())
        return refuse(403, "wrong_host");
      return yield* options.handle(body.value).pipe(
        Effect.map((result) => HttpServerResponse.jsonUnsafe({ ok: true, ...result })),
        Effect.catchTags({
          TrackerAskWakeError: (error) =>
            Effect.logWarning(error.message, error).pipe(Effect.as(refuse(503, options.failed))),
        }),
      );
    }),
  );
};

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const wakes = yield* TrackerAskWakes.TrackerAskWakes;
    const peer = Option.getOrUndefined(yield* Config.option(Config.String("TRACKER_V2_WAKE_PEER")));
    return Layer.merge(
      hubRoute("/api/tracker/wake", peer, {
        schema: TrackerV2Wake,
        invalid: "invalid_wake",
        failed: "wake_failed",
        handle: wakes.deliver,
      }),
      hubRoute("/api/tracker/thread-lifecycle", peer, {
        schema: TrackerThreadLifecycle,
        invalid: "invalid_lifecycle",
        failed: "lifecycle_failed",
        handle: wakes.applyLifecycle,
      }),
    );
  }),
);
