// Maps whatever a send or draft save threw to a translation key, so the composer never prints raw
// backend or JMAP text. The technical detail is logged by the caller, not shown.

export interface ComposeErrorKey {
  key: string;
  params?: Record<string, string | number>;
}

const GENERIC: ComposeErrorKey = { key: "webmail.compose.err.generic" };

// JMAP method-level failure types (RFC 8620/8621) with their own sentence.
const JMAP_TYPES: Record<string, string> = {
  invalidProperties: "invalidProperties",
  tooLarge: "tooLarge",
  overQuota: "overQuota",
  forbiddenFrom: "forbiddenFrom",
  forbidden: "forbiddenFrom",
  notFound: "notFound",
  rateLimit: "rateLimited",
  requestTooLarge: "tooLarge",
};

const STATUS: Record<number, string> = {
  401: "session", 403: "forbidden", 413: "tooLarge", 429: "rateLimited",
  500: "unavailable", 502: "unavailable", 503: "unavailable", 504: "unavailable",
};

const err = (name: string): ComposeErrorKey => ({ key: `webmail.compose.err.${name}` });

// jmapType digs the first JMAP error `type` out of a message such as
// `draft failed: {"draft":{"type":"tooLarge"}}` or `JMAP method: {"type":"serverFail"}`.
export function jmapType(message: string): string | undefined {
  const i = message.indexOf("{");
  if (i < 0) return undefined;
  try {
    const found = findType(JSON.parse(message.slice(i)));
    if (found) return found;
  } catch { /* fall through to the regex */ }
  return message.match(/"type"\s*:\s*"([A-Za-z]+)"/)?.[1];
}

function findType(v: unknown): string | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.type === "string") return o.type;
  for (const x of Object.values(o)) { const t = findType(x); if (t) return t; }
  return undefined;
}

export function composeErrorKey(e: unknown): ComposeErrorKey {
  if (e && typeof e === "object") {
    const o = e as { code?: unknown; status?: unknown; email?: unknown; name?: unknown; message?: unknown };
    if (o.name === "IdentityError" && typeof o.email === "string") return { key: "webmail.compose.fromRejected", params: { email: o.email } };
    // ApiError (our API) carries error_code; a JMAP error may carry one too once the client keeps it.
    if (typeof o.code === "string" && o.code) return { key: `server.${o.code}`, params: {} };
    if (typeof o.status === "number" && STATUS[o.status]) return err(STATUS[o.status]);
  }
  if (e instanceof TypeError) return err("network"); // fetch rejects with TypeError when offline
  const msg = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  if (/no sending identity/i.test(msg)) return err("noIdentity");
  const status = msg.match(/HTTP (\d{3})/)?.[1];
  if (status && STATUS[Number(status)]) return err(STATUS[Number(status)]);
  const type = jmapType(msg);
  if (type && JMAP_TYPES[type]) return err(JMAP_TYPES[type]);
  return GENERIC;
}

type Translate = (key: string, params?: Record<string, unknown>) => string;

// composeErrorText returns the sentence to show and logs the original error for diagnosis.
export function composeErrorText(t: Translate, e: unknown): string {
  console.error("compose failure:", e);
  const { key, params } = composeErrorKey(e);
  return t(key, { ...params, defaultValue: t("webmail.compose.err.generic") });
}
