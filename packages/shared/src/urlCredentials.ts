const CREDENTIAL_QUERY_PARAMS = [
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "auth_token",
  "jwt",
  "api_key",
  "apikey",
  "key",
  "client_secret",
  "secret",
  "password",
  "sig",
  "signature",
  "x-amz-signature",
  "x-amz-credential",
  "x-amz-security-token",
  "x-goog-signature",
  "x-goog-credential",
  "wsticket",
  "dpop",
];

// Delimiters include JSON's `&` and HTML's `&amp;` escapes of `&`. The value stops at a
// backslash or quote so redacting JSON text keeps it valid JSON.
const CREDENTIAL_QUERY_PARAM = new RegExp(
  `([?&]|\\\\u0026|&amp;)(${CREDENTIAL_QUERY_PARAMS.join("|")})=[^&#\\s"'<>\\\\\`]+`,
  "gi",
);
const URL_USERINFO_PASSWORD = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:"'<>\\]+:[^\s/@"'<>\\]+@/gi;

const REDACTED_URL_CREDENTIAL = "REDACTED";

/** Removes credentials that URLs carry in query parameters or userinfo, leaving the rest of the text. */
export function redactUrlCredentials(text: string): string {
  if (!text.includes("=") && !text.includes("@")) return text;
  return text
    .replace(CREDENTIAL_QUERY_PARAM, `$1$2=${REDACTED_URL_CREDENTIAL}`)
    .replace(URL_USERINFO_PASSWORD, `$1${REDACTED_URL_CREDENTIAL}@`);
}

const MAX_DEPTH = 64;

/** Redacts every string in a JSON-like value, returning the same reference when nothing changed. */
export function redactUrlCredentialsInValue<T>(value: T): T {
  return redactValue(value, 0) as T;
}

function redactValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") return redactUrlCredentials(value);
  if (typeof value !== "object" || value === null) return value;
  if (depth >= MAX_DEPTH) return redactDeepJson(value);
  if (Array.isArray(value)) {
    let next: Array<unknown> | undefined;
    for (let index = 0; index < value.length; index += 1) {
      const entry = value[index];
      const redacted = redactValue(entry, depth + 1);
      if (redacted !== entry) {
        next ??= value.slice();
        next[index] = redacted;
      }
    }
    return next ?? value;
  }
  const record = value as Record<string, unknown>;
  let next: Record<string, unknown> | undefined;
  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue;
    const entry = record[key];
    const redacted = redactValue(entry, depth + 1);
    if (redacted !== entry) {
      next ??= { ...record };
      next[key] = redacted;
    }
  }
  return next ?? record;
}

function redactDeepJson(value: object): unknown {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    return value;
  }
  if (json === undefined) return value;
  const redacted = redactUrlCredentials(json);
  return redacted === json ? value : JSON.parse(redacted);
}
