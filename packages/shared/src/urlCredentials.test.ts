import { describe, expect, it } from "vite-plus/test";

import { redactUrlCredentials, redactUrlCredentialsInValue } from "./urlCredentials.ts";

const SENTINEL = "SENTINEL_T0KEN_7f3a";

describe("redactUrlCredentials", () => {
  it.each([
    [`https://raw.githubusercontent.com/o/r/main/a.ts?token=${SENTINEL}`, "?token=REDACTED"],
    [`https://h/x?ref=main&access_token=${SENTINEL}#L3`, "&access_token=REDACTED#L3"],
    [
      `https://b.s3.amazonaws.com/k?X-Amz-Credential=${SENTINEL}&X-Amz-Signature=${SENTINEL}`,
      "?X-Amz-Credential=REDACTED&X-Amz-Signature=REDACTED",
    ],
    [`https://a.blob.core.windows.net/c/f?sv=2024&sig=${SENTINEL}%3D`, "&sig=REDACTED"],
    [`"https://h/x?a=1\\u0026token=${SENTINEL}"`, "\\u0026token=REDACTED"],
    [`<a href="https://h/x?a=1&amp;token=${SENTINEL}">`, "&amp;token=REDACTED"],
    [`https://x-access-token:${SENTINEL}@github.com/o/r.git`, "https://REDACTED@github.com"],
  ])("redacts %s", (text, expected) => {
    const redacted = redactUrlCredentials(text);
    expect(redacted).not.toContain(SENTINEL);
    expect(redacted).toContain(expected);
  });

  it("stops at JSON string escapes so redacted JSON still parses", () => {
    const json = JSON.stringify({
      text: JSON.stringify({ download_url: `https://h/f?token=${SENTINEL}`, size: 3 }),
    });
    const redacted = redactUrlCredentials(json);
    expect(redacted).not.toContain(SENTINEL);
    expect(JSON.parse(JSON.parse(redacted).text)).toEqual({
      download_url: "https://h/f?token=REDACTED",
      size: 3,
    });
  });

  it.each([
    "https://example.com/search?q=token&page=2",
    "https://example.com/a?mytoken=keep&tokens=keep",
    "git@github.com:owner/repo.git",
    "ssh://git@github.com/owner/repo.git",
    "const token = process.env.TOKEN;",
  ])("leaves %s unchanged", (text) => {
    expect(redactUrlCredentials(text)).toBe(text);
  });
});

describe("redactUrlCredentialsInValue", () => {
  it("returns the same reference when nothing changes", () => {
    const value = { content: [{ type: "text", text: "no credentials" }], n: 1 };
    expect(redactUrlCredentialsInValue(value)).toBe(value);
  });

  it("redacts nested strings without touching siblings", () => {
    const sibling = { keep: true };
    const value = {
      sibling,
      content: [{ type: "text", text: `see https://h/f?token=${SENTINEL}` }],
    };
    const redacted = redactUrlCredentialsInValue(value);
    expect(JSON.stringify(redacted)).not.toContain(SENTINEL);
    expect(redacted.sibling).toBe(sibling);
    expect(value.content[0]?.text).toContain(SENTINEL);
  });

  it("redacts values nested beyond the walk depth", () => {
    let value: unknown = `https://h/f?token=${SENTINEL}`;
    for (let depth = 0; depth < 100; depth += 1) value = { next: value };
    expect(JSON.stringify(redactUrlCredentialsInValue(value))).not.toContain(SENTINEL);
  });
});
