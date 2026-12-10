import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";

/** The T3 web app's own host: its thread pages are `/<environmentId>/<threadId>`. */
const T3_WEB_HOSTS = new Set(["t3.hwc.iheartwoodcraft.com"]);
/** First path segments of two-segment app routes that are not threads. */
const NOT_A_THREAD = new Set(["draft", "settings", "linked", "threads", "pair", "api", "p"]);

export interface InAppThread {
  readonly environmentId: string;
  readonly threadId: string;
}

/**
 * The thread a Tracker link points at, when T3 can open it itself instead of a browser:
 * `t3-thread://v2/<env>/<thread>`, a hosted `/threads/<env>/<thread>` link, or this
 * T3's own web URL `https://t3.hwc.iheartwoodcraft.com/<env>/<thread>` (which a browser
 * outside T3 shows as the pairing screen).
 */
export function inAppThread(href: string, currentHost?: string): InAppThread | null {
  const parsed = parseThreadLinkHref(href);
  if (parsed !== null) {
    return parsed.environmentId === null
      ? null
      : { environmentId: parsed.environmentId, threadId: parsed.threadId };
  }
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!T3_WEB_HOSTS.has(url.host) && url.host !== currentHost) return null;
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length !== 2 || NOT_A_THREAD.has(segments[0]!)) return null;
  try {
    return {
      environmentId: decodeURIComponent(segments[0]!),
      threadId: decodeURIComponent(segments[1]!),
    };
  } catch {
    return null;
  }
}
