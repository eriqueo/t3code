import { TrackerV2Wake } from "@t3tools/contracts";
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
const decodeWake = Schema.decodeUnknownEffect(TrackerV2Wake);

const refuse = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ ok: false, error }, { status });

/** Only the local hub or the authenticated fleet hub can dispatch a wake. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const wakes = yield* TrackerAskWakes.TrackerAskWakes;
    const peer = Option.getOrUndefined(yield* Config.option(Config.String("TRACKER_V2_WAKE_PEER")));
    return HttpRouter.add(
      "POST",
      "/api/tracker/wake",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const local = isLocalProcessRequest(request);
        if (!local && !isTrackerPeer(request, peer, readTrackerCallerKey)) {
          return refuse(403, "untrusted_peer");
        }
        const wake = yield* request.json.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_BODY),
          Effect.flatMap(decodeWake),
          Effect.option,
        );
        if (Option.isNone(wake)) return refuse(400, "invalid_wake");
        if (wake.value.session?.surface === "t3" && wake.value.session.host !== localHostName())
          return refuse(403, "wrong_host");
        return yield* wakes.deliver(wake.value).pipe(
          Effect.map((result) => HttpServerResponse.jsonUnsafe({ ok: true, ...result })),
          Effect.catchTags({
            TrackerAskWakeError: (error) =>
              Effect.logWarning(error.message, error).pipe(Effect.as(refuse(503, "wake_failed"))),
          }),
        );
      }),
    );
  }),
);
