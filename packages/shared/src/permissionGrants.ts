import {
  TrackerPermissionGrantSummary,
  TrackerV2Error,
  TrackerV2GrantOperation,
  TrackerV2GrantsResult,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const decodeOperation = Schema.decodeSync(TrackerV2GrantOperation);
const decodeGrants = Schema.decodeUnknownSync(TrackerV2GrantsResult);
const decodeGrant = Schema.decodeUnknownSync(TrackerPermissionGrantSummary);

/** Starts the message when Tracker said no, as opposed to failing or not answering. */
export const GRANT_REFUSED = "Tracker refused the grant request";

export const grantOperationError = (cause: unknown) => {
  const refused = cause instanceof Error && cause.message.startsWith(GRANT_REFUSED);
  return new TrackerV2Error({
    reason: refused ? "refused" : "unreachable",
    status: null,
    detail: refused ? cause.message : "Tracker approval endpoint unavailable.",
  });
};

// Tracker checks the operator's peer address. Only the operator's client can go through
// Caddy, which supplies the approval token without giving it to T3 or the requesting agent.
export async function requestPermissionGrants(
  input: typeof TrackerV2GrantOperation.Type,
  desktop = false,
): Promise<typeof TrackerV2GrantsResult.Type> {
  const operation = decodeOperation(input);
  const origin = desktop ? "https://t3-work.hwc.iheartwoodcraft.com" : window.location.origin;
  if (!origin.startsWith("https://")) throw new Error("Tracker approvals require HTTPS.");
  const url = new URL("/api/tracker-eric/v2/grants", origin);
  const headers = new Headers({ Accept: "application/json" });
  let body: string | undefined;
  if (operation === "pending") {
    url.searchParams.set("status", "pending");
  } else {
    const { grantId, ...decision } = operation;
    url.pathname += `/${encodeURIComponent(grantId)}/decision`;
    headers.set("Content-Type", "application/json");
    if (desktop) headers.set("Origin", origin);
    body = JSON.stringify(decision);
  }
  // oxlint-disable-next-line effecttsgo/global-fetch -- Browser and Electron must reject redirects and omit credentials.
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers,
    ...(body === undefined ? {} : { body }),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  });
  if (response.headers.get("X-Hwc-Tracker-Proxy") !== "1") {
    throw new Error("Tracker approval endpoint unavailable.");
  }
  if (response.status >= 500) throw new Error(`Tracker failed (HTTP ${response.status}).`);
  if (!response.ok) throw new Error(`${GRANT_REFUSED} (HTTP ${response.status}).`);
  const payload: unknown = await response.json();
  if (operation === "pending") return decodeGrants(payload);
  const grant = decodeGrant(payload);
  if (grant.grantId !== operation.grantId) throw new Error("Tracker returned a different grant.");
  return { grants: [grant] };
}
