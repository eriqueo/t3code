import { DesktopTrackerEricProxyInput, DesktopTrackerEricProxyResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { FETCH_TRACKER_ERIC_PROXY_CHANNEL } from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

class DesktopTrackerEricProxyError extends Schema.TaggedError<DesktopTrackerEricProxyError>()(
  "DesktopTrackerEricProxyError",
  { message: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

export const fetchTrackerEricProxy = DesktopIpc.makeIpcMethod({
  channel: FETCH_TRACKER_ERIC_PROXY_CHANNEL,
  payload: DesktopTrackerEricProxyInput,
  result: DesktopTrackerEricProxyResult,
  handler: Effect.fn("desktop.ipc.fetchTrackerEricProxy")(function* ({
    origin,
    path,
    method,
    body,
  }) {
    const url = URL.parse(path, origin);
    if (
      url === null ||
      url.protocol !== "https:" ||
      url.origin !== origin ||
      url.pathname !== path ||
      !path.startsWith("/api/tracker-eric/") ||
      /%2f|%5c/i.test(path)
    ) {
      return yield* new DesktopTrackerEricProxyError({
        message: "Expected an HTTPS origin and a Tracker Eric proxy path.",
      });
    }
    if (path.startsWith("/api/tracker-eric/v1/grants/")) {
      const validGrantGet =
        method === "GET" && /^\/api\/tracker-eric\/v1\/grants\/[A-Za-z0-9._-]+$/.test(path);
      const validGrantPost =
        method === "POST" &&
        /^\/api\/tracker-eric\/v1\/grants\/[A-Za-z0-9._-]+\/(approve|deny|revoke)$/.test(path);
      if (!validGrantGet && !validGrantPost) {
        return yield* new DesktopTrackerEricProxyError({
          message: "Unsupported Tracker permission grant proxy route.",
        });
      }
    }
    if (body !== undefined && method !== "POST") {
      return yield* new DesktopTrackerEricProxyError({
        message: "Only Tracker proxy POST requests can carry a body.",
      });
    }

    if (body !== undefined) yield* decodeJson(body);

    return yield* Effect.tryPromise({
      try: async (signal) => {
        const headers = new Headers({ Accept: "application/json" });
        if (method === "POST") headers.set("Origin", origin);
        if (body !== undefined) headers.set("Content-Type", "application/json");
        // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- Node fetch supports explicit Origin and rejects redirects.
        const response = await fetch(url, {
          method,
          headers,
          credentials: "omit",
          redirect: "error",
          ...(body === undefined ? {} : { body }),
          signal,
        });
        return {
          status: response.status,
          ok: response.ok,
          proxyHeader: response.headers.get("X-Hwc-Tracker-Proxy"),
          text: await response.text(),
        };
      },
      catch: (cause) =>
        new DesktopTrackerEricProxyError({ message: "Tracker Eric proxy request failed.", cause }),
    });
  }),
});
