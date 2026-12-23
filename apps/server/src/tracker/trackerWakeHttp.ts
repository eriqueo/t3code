import { TrackerAskAnsweredWake } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { isLocalProcessRequest } from "../auth/utils.ts";
import * as TrackerAskWakes from "./TrackerAskWakes.ts";

const MAX_BODY = ByteSize.bytes(256 * 1024);
const decodeWake = Schema.decodeUnknownEffect(TrackerAskAnsweredWake);

const refuse = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ ok: false, error }, { status });

/** Where the hub on this machine reports an answered ask. It carries no login, so loopback only. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const wakes = yield* TrackerAskWakes.TrackerAskWakes;
    return HttpRouter.add(
      "POST",
      "/api/tracker/wake",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (!isLocalProcessRequest(request)) return refuse(403, "loopback_only");
        const wake = yield* request.json.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_BODY),
          Effect.flatMap(decodeWake),
          Effect.option,
        );
        if (Option.isNone(wake)) return refuse(400, "invalid_wake");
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
