import { kv } from "@slflows/sdk/v1";
import { createHash } from "node:crypto";

export interface Auth0Config {
  domain: string;
  clientId: string;
  clientSecret: string;
  audience?: string;
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
  configHash: string;
}

const TOKEN_KV_KEY = "managementApiToken";
// Refresh tokens this long before they actually expire.
const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
// How many times a single request is retried after HTTP 429 or a 5xx.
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

export function getAuth0Config(appConfig: Record<string, any>): Auth0Config {
  return {
    domain: normalizeDomain(appConfig.domain as string),
    clientId: appConfig.clientId as string,
    clientSecret: appConfig.clientSecret as string,
    audience: (appConfig.audience as string | undefined) || undefined,
  };
}

function audienceFor(config: Auth0Config): string {
  return config.audience || `https://${config.domain}/api/v2/`;
}

function hashConfig(config: Auth0Config): string {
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
): Promise<{ accessToken: string; expiresIn: number; scope: string }> {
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
    throw new Auth0ApiError(
      `Auth0 token request failed (HTTP ${response.status})${description ? `: ${description}` : ""}`,
      response.status,
      body,
    );
  }

  return {
    accessToken: (body as any).access_token,
    expiresIn: Number((body as any).expires_in) || 86400,
    scope: (body as any).scope || "",
  };
}

/**
 * Returns a valid Management API token. Tokens are cached in app KV and shared
 * by every block of the installation, because Auth0 limits how many M2M tokens
 * a tenant can issue each month.
 */
export async function getAccessToken(
  config: Auth0Config,
  options: { forceRefresh?: boolean } = {},
): Promise<string> {
  const configHash = hashConfig(config);

  if (!options.forceRefresh) {
    const { value } = await kv.app.get(TOKEN_KV_KEY);
    const cached = value as CachedToken | undefined;
    if (
      cached?.accessToken &&
      cached.configHash === configHash &&
      cached.expiresAt - TOKEN_REFRESH_BUFFER_MS > Date.now()
    ) {
      return cached.accessToken;
    }
  }

  const token = await fetchToken(config);
  const cached: CachedToken = {
    accessToken: token.accessToken,
    expiresAt: Date.now() + token.expiresIn * 1000,
    configHash,
  };
  await kv.app.set({ key: TOKEN_KV_KEY, value: cached });
  return token.accessToken;
}

export async function clearCachedToken(): Promise<void> {
  await kv.app.delete([TOKEN_KV_KEY]);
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
 * Makes an authenticated Management API request. Retries on HTTP 429 (waiting
 * for the rate-limit window to reset) and on 5xx, and refreshes the token once
 * on HTTP 401. Throws Auth0ApiError for any other non-2xx response.
 */
export async function auth0Request<T = any>(
  config: Auth0Config,
  options: RequestOptions,
): Promise<Auth0Response<T>> {
  const url = buildUrl(config, options);
  const method = (options.method || "GET").toUpperCase();
  let token = await getAccessToken(config);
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
      token = await getAccessToken(config, { forceRefresh: true });
      continue;
    }

    if (
      (response.status === 429 || response.status >= 500) &&
      attempt < MAX_RETRIES
    ) {
      const delay =
        response.status === 429
          ? rateLimitDelayMs(response, attempt)
          : Math.min(1000 * 2 ** attempt, MAX_RATE_LIMIT_WAIT_MS);
      console.log(
        `Auth0 ${method} ${options.path} returned ${response.status}, retrying in ${delay}ms (attempt ${attempt + 1}/${MAX_RETRIES})`,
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
 * endpoints at 1000 results in total.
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
): Promise<{ items: T[]; total: number }> {
  const perPage = Math.min(options.perPage ?? 100, 100);
  const items: T[] = [];
  let total = 0;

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

    if (pageItems.length < perPage) break;
    if (total && items.length >= total) break;
  }

  return {
    items: items.slice(0, options.maxResults),
    total: Math.max(total, items.length),
  };
}

/**
 * Pages through an endpoint that uses checkpoint pagination (from/take).
 */
export async function paginateByCheckpoint<T>(
  config: Auth0Config,
  options: {
    path: string;
    query?: RequestOptions["query"];
    itemsKey: string;
    maxResults: number;
  },
): Promise<T[]> {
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
    if (!from || pageItems.length === 0) break;
  }

  return items.slice(0, options.maxResults);
}

/** URL-encodes an Auth0 ID (user IDs contain "|"). */
export function encodeId(id: string): string {
  return encodeURIComponent(id.trim());
}
