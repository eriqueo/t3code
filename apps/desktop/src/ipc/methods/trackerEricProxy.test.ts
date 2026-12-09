import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { afterEach, expect, it, vi } from "@effect/vitest";

import { fetchTrackerEricProxy } from "./trackerEricProxy.ts";

const origin = "https://t3-work.example.test";
const path = "/api/tracker-eric/v1/answers/batch";

afterEach(() => vi.unstubAllGlobals());

it.effect.each([
  { method: "GET", body: undefined },
  { method: "POST", body: undefined },
  { method: "POST", body: '{"answers":[]}' },
] as const)("forwards %j and returns the upstream reply", (input) =>
  Effect.gen(function* () {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response('{"reason":"changed"}', {
        status: 409,
        headers: { "X-Hwc-Tracker-Proxy": "1" },
      }),
    );
    vi.stubGlobal("fetch", fetch);

    const { method, body } = input;
    const result = yield* fetchTrackerEricProxy.handler({
      origin,
      path,
      method,
      ...(body === undefined ? {} : { body }),
    });
    expect(result).toEqual({
      status: 409,
      ok: false,
      proxyHeader: "1",
      text: '{"reason":"changed"}',
    });

    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(`${origin}${path}`);
    expect(init).toMatchObject({ method, redirect: "error", credentials: "omit" });
    expect(init?.body).toBe(body);
    expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
      accept: "application/json",
      ...(method === "POST" ? { origin } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    });
  }),
);

it.effect.each([
  { origin: "http://t3-work.example.test" },
  { origin: "https://user@t3-work.example.test" },
  { path: "/api/other" },
  { path: "/api/tracker-eric/../other" },
  { path: "/api/tracker-eric/%2e%2e/other" },
  { path: "/api/tracker-eric/%2e%2e%2fother" },
  { path: "//another.example.test/api/tracker-eric/v1/answers/batch" },
  { method: "DELETE" },
  { body: "not JSON" },
])("rejects unsupported requests before fetching (%j)", (override) =>
  Effect.gen(function* () {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    const exit = yield* Effect.exit(
      fetchTrackerEricProxy.handler({ origin, path, method: "POST", ...override }),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  }),
);
