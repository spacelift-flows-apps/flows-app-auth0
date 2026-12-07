import { messaging } from "@slflows/sdk/v1";
import { createHash } from "node:crypto";

export interface Auth0Config {
  domain: string;
  clientId: string;
  clientSecret: string;
  audience?: string;
  /** Token from the app's accessToken signal, kept fresh by the app. */
  accessToken?: string;
  /**
   * Whether accessToken came from the app's signals. Only then does a 401 ask
   * the app to replace it.
   */
  tokenFromSignals?: boolean;
}

/** App KV key holding the hash of the config the current token was issued for. */
export const TOKEN_CONFIG_HASH_KV_KEY = "tokenConfigHash";
/** App KV key holding the fingerprint of a token Auth0 rejected. */
export const REJECTED_TOKEN_KV_KEY = "rejectedToken";
/** Message action a block sends the app when Auth0 rejects its token. */
export const TOKEN_REJECTED_MESSAGE = "tokenRejected";
// Refresh tokens this long before they actually expire. The refresh schedule
// runs every 10 minutes, so this has to be longer than that.
const TOKEN_REFRESH_BUFFER_MS = 15 * 60 * 1000;
// How many times a single request is retried after HTTP 429.
const MAX_RETRIES = 6;
// Never wait longer than this for a single rate-limit window.
const MAX_RATE_LIMIT_WAIT_MS = 30 * 1000;

export class Auth0ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body: unknown,
  ) {
    super(message);
    this.name = "Auth0ApiError";
  }
}

/** The token request itself failed, e.g. because of wrong client credentials. */
export class Auth0TokenError extends Auth0ApiError {
  constructor(message: string, status: number, body: unknown) {
    super(message, status, body);
    this.name = "Auth0TokenError";
  }
}

/**
 * Accepts "tenant.us.auth0.com", "https://tenant.us.auth0.com/" and similar,
 * and returns the bare host.
 */
export function normalizeDomain(domain: string): string {
  return domain
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "");
}

/** Reads the app config, and the current token from the app signals. */
export function getAuth0Config(app: {
  config: Record<string, any>;
  signals?: Record<string, any>;
}): Auth0Config {
  return {
    domain: normalizeDomain(app.config.domain as string),
    clientId: app.config.clientId as string,
    clientSecret: app.config.clientSecret as string,
    audience: (app.config.audience as string | undefined) || undefined,
    accessToken: (app.signals?.accessToken as string | undefined) || undefined,
    tokenFromSignals: Boolean(app.signals?.accessToken),
  };
}

function audienceFor(config: Auth0Config): string {
  return config.audience || `https://${config.domain}/api/v2/`;
}

export function hashConfig(config: Auth0Config): string {
  return createHash("sha256")
    .update(
      [
        config.domain,
        config.clientId,
        config.clientSecret,
        audienceFor(config),
      ].join("\n"),
    )
    .digest("hex");
}

/**
 * Requests a new Management API token with the client credentials grant.
 */
export async function fetchToken(
  config: Auth0Config,
): Promise<{ accessToken: string; expiresAt: number; scope: string }> {
  const response = await fetch(`https://${config.domain}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "client_credentials",
      client_id: config.clientId,
      client_secret: config.clientSecret,
      audience: audienceFor(config),
    }),
  });

  const body = await parseBody(response);
  if (!response.ok) {
    const description =
      (body as any)?.error_description || (body as any)?.error || "";
    throw new Auth0TokenError(
      `Auth0 token request failed (HTTP ${response.status})${description ? `: ${description}` : ""}`,
      response.status,
      body,
    );
  }

  return {
    accessToken: (body as any).access_token,
    expiresAt: Date.now() + (Number((body as any).expires_in) || 86400) * 1000,
    scope: (body as any).scope || "",
  };
}

/** Identifies a token in messages and KV without exposing it. */
export function tokenFingerprint(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 16);
}

/** Whether a token expiring at expiresAt (ms) is due for a refresh. */
export function tokenExpiresSoon(expiresAt: unknown): boolean {
  return (
    typeof expiresAt !== "number" ||
    expiresAt - TOKEN_REFRESH_BUFFER_MS <= Date.now()
  );
}

export interface RequestOptions {
  method?: string;
  /** Path relative to /api/v2, e.g. "/users" */
  path: string;
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
}

export interface Auth0Response<T = any> {
  status: number;
  headers: Record<string, string>;
  body: T;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * How long to wait before retrying a rate-limited request, from Auth0's
 * X-RateLimit-Reset header (Unix seconds) when present.
 */
function rateLimitDelayMs(response: Response, attempt: number): number {
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  const backoff = Math.min(1000 * 2 ** attempt, MAX_RATE_LIMIT_WAIT_MS);
  if (!reset) return backoff;
  const untilReset = reset * 1000 - Date.now();
  // Small jitter so parallel blocks don't all retry at once.
  const jitter = Math.floor(Math.random() * 250);
  return Math.min(Math.max(untilReset, 500), MAX_RATE_LIMIT_WAIT_MS) + jitter;
}

function buildUrl(config: Auth0Config, options: RequestOptions): string {
  const path = options.path.startsWith("/") ? options.path : `/${options.path}`;
  const url = new URL(`https://${config.domain}/api/v2${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

/**
 * Makes an authenticated Management API request with the app's token. Retries
 * on HTTP 429, waiting for the rate-limit window to reset. On HTTP 401 it gets
 * a new token once for this request, in case the app's token was revoked or
 * expired before the schedule refreshed it, and asks the app to replace its
 * token so later requests don't each get their own. Throws Auth0ApiError for
 * any other non-2xx response.
 */
export async function auth0Request<T = any>(
  config: Auth0Config,
  options: RequestOptions,
): Promise<Auth0Response<T>> {
  const url = buildUrl(config, options);
  const method = (options.method || "GET").toUpperCase();
  let token = config.accessToken ?? (await fetchToken(config)).accessToken;
  let refreshedToken = false;

  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(options.body !== undefined
          ? { "Content-Type": "application/json" }
          : {}),
      },
      body:
        options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    if (response.status === 401 && !refreshedToken) {
      refreshedToken = true;
      console.log(
        `Auth0 ${method} ${options.path} returned 401, retrying with a new token`,
      );
      await response.body?.cancel();
      if (config.tokenFromSignals) {
        await messaging.sendToApp({
          body: {
            action: TOKEN_REJECTED_MESSAGE,
            fingerprint: tokenFingerprint(token),
          },
        });
      }
      token = (await fetchToken(config)).accessToken;
      continue;
    }

    if (response.status === 429 && attempt < MAX_RETRIES) {
      const delay = rateLimitDelayMs(response, attempt);
      console.log(
        `Auth0 ${method} ${options.path} was rate limited, retrying in ${delay}ms (attempt ${attempt + 1}/${MAX_RETRIES})`,
      );
      await response.body?.cancel();
      await sleep(delay);
      continue;
    }

    const body = await parseBody(response);
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });

    if (!response.ok) {
      const message =
        (body as any)?.message ||
        (body as any)?.error_description ||
        (body as any)?.error ||
        (typeof body === "string" ? body : "");
      const errorCode = (body as any)?.errorCode;
      throw new Auth0ApiError(
        `Auth0 ${method} ${options.path} failed (HTTP ${response.status})${errorCode ? ` [${errorCode}]` : ""}${message ? `: ${message}` : ""}`,
        response.status,
        body,
      );
    }

    return { status: response.status, headers, body: body as T };
  }
}

/**
 * Pages through an endpoint that uses page/per_page pagination with
 * include_totals=true and returns the collected items. Auth0 caps these
 * endpoints at 1000 results in total. `hasMore` is true when results were
 * left out because of maxResults.
 */
export async function paginateByPage<T>(
  config: Auth0Config,
  options: {
    path: string;
    query?: RequestOptions["query"];
    itemsKey: string;
    maxResults: number;
    perPage?: number;
  },
): Promise<{ items: T[]; total: number; hasMore: boolean }> {
  const perPage = Math.min(options.perPage ?? 100, 100);
  const items: T[] = [];
  let total = 0;
  let exhausted = false;

  for (let page = 0; items.length < options.maxResults; page++) {
    const { body } = await auth0Request<any>(config, {
      path: options.path,
      query: {
        ...options.query,
        page,
        per_page: perPage,
        include_totals: true,
      },
    });

    const pageItems: T[] = Array.isArray(body)
      ? body
      : (body?.[options.itemsKey] ?? []);
    total = Array.isArray(body) ? pageItems.length : (body?.total ?? 0);
    items.push(...pageItems);

    if (pageItems.length < perPage || (total && items.length >= total)) {
      exhausted = true;
      break;
    }
  }

  return {
    items: items.slice(0, options.maxResults),
    total: Math.max(total, items.length),
    hasMore: items.length > options.maxResults || !exhausted,
  };
}

/**
 * Pages through an endpoint that uses checkpoint pagination (from/take).
 * These endpoints don't report a total; `hasMore` is true when results were
 * left out because of maxResults.
 */
export async function paginateByCheckpoint<T>(
  config: Auth0Config,
  options: {
    path: string;
    query?: RequestOptions["query"];
    itemsKey: string;
    maxResults: number;
  },
): Promise<{ items: T[]; hasMore: boolean }> {
  const items: T[] = [];
  let from: string | undefined;

  while (items.length < options.maxResults) {
    const { body } = await auth0Request<any>(config, {
      path: options.path,
      query: { ...options.query, take: 100, from },
    });

    const pageItems: T[] = Array.isArray(body)
      ? body
      : (body?.[options.itemsKey] ?? []);
    items.push(...pageItems);

    from = Array.isArray(body) ? undefined : body?.next;
    if (!from || pageItems.length === 0) {
      from = undefined;
      break;
    }
  }

  return {
    items: items.slice(0, options.maxResults),
    hasMore: items.length > options.maxResults || Boolean(from),
  };
}

/** URL-encodes an Auth0 ID (user IDs contain "|"). */
export function encodeId(id: unknown): string {
  const trimmed = String(id ?? "").trim();
  if (!trimmed) throw new Error("The ID is empty");
  return encodeURIComponent(trimmed);
}
