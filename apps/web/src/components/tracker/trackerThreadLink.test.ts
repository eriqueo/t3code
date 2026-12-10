import { describe, expect, it } from "vite-plus/test";

import { inAppThread } from "./trackerThreadLink";

describe("inAppThread", () => {
  it("opens this T3's own web thread URL in the app", () => {
    expect(inAppThread("https://t3.hwc.iheartwoodcraft.com/env-work/thread-1")).toEqual({
      environmentId: "env-work",
      threadId: "thread-1",
    });
  });

  it("opens t3-thread v2 and hosted thread links in the app", () => {
    expect(inAppThread("t3-thread://v2/env-work/thread-2")).toEqual({
      environmentId: "env-work",
      threadId: "thread-2",
    });
    expect(inAppThread("https://app.t3.codes/threads/env-work/thread-3")).toEqual({
      environmentId: "env-work",
      threadId: "thread-3",
    });
  });

  it("recognises the host the app is served from", () => {
    expect(inAppThread("http://127.0.0.1:3773/env-local/thread-4", "127.0.0.1:3773")).toEqual({
      environmentId: "env-local",
      threadId: "thread-4",
    });
  });

  it("leaves other pages to the browser", () => {
    expect(inAppThread("t3-thread://v1/thread-5")).toBeNull();
    expect(inAppThread("https://t3.hwc.iheartwoodcraft.com/settings/general")).toBeNull();
    expect(inAppThread("https://t3.hwc.iheartwoodcraft.com/pair")).toBeNull();
    expect(inAppThread("https://t3.hwc.iheartwoodcraft.com/a/b/c")).toBeNull();
    expect(inAppThread("https://tracker.hwc.iheartwoodcraft.com/p/alpha")).toBeNull();
    expect(inAppThread("https://github.com/eriqueo/t3code")).toBeNull();
    expect(inAppThread("not a url")).toBeNull();
  });
});
