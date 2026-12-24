// oxlint-disable-next-line effecttsgo/node-builtin-import -- reads the local agenix key.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

export const DEFAULT_TRACKER_V2_URL = "http://127.0.0.1:8766";
const DEFAULT_CALLER_KEY_FILE = "/run/agenix/tracker-agent-caller-key";

export function readTrackerCallerKey(): string | null {
  const inline = process.env.TRACKER_V2_CALLER_KEY?.trim();
  if (inline) return inline;
  const file = process.env.TRACKER_V2_CALLER_KEY_FILE?.trim();
  if (file) return readCallerKeyFile(file);
  const agentKey = process.env.HWC_TRACKER_CALLER_KEY?.trim();
  if (agentKey) return agentKey;
  return readCallerKeyFile(
    process.env.HWC_TRACKER_CALLER_KEY_FILE?.trim() || DEFAULT_CALLER_KEY_FILE,
  );
}

/** The first key in a bare or `NAME=value` file; null when the file is missing or holds none. */
export function readCallerKeyFile(keyFile: string): string | null {
  try {
    const raw = NodeFS.readFileSync(keyFile, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const value = trimmed.includes("=")
        ? trimmed.slice(trimmed.indexOf("=") + 1).trim()
        : trimmed;
      const unquoted = value.replace(/^["']|["']$/g, "");
      if (unquoted.length > 0) return unquoted;
    }
    return null;
  } catch {
    return null;
  }
}

export function trackerBaseUrl(): string {
  const raw = process.env.TRACKER_V2_URL?.trim() || DEFAULT_TRACKER_V2_URL;
  return raw.replace(/\/+$/, "");
}

export function localHostName(): string {
  return process.env.HWC_HOST_NAME?.trim() || NodeOS.hostname().split(".")[0] || "hwc-work";
}
