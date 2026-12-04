import type { AppBlockInputConfigField, AppContext } from "@slflows/sdk/v1";
import {
  Auth0Config,
  auth0Request,
  encodeId,
  getAuth0Config,
  paginateByCheckpoint,
  paginateByPage,
} from "./auth0Client";

/**
 * The user's effective roles: assigned directly or inherited from Enterprise
 * Groups. `/users/{id}/roles` only returns direct assignments, which would make
 * users whose roles come from their IdP groups look unprivileged.
 */
export async function getUserRoles(config: Auth0Config, userId: string) {
  return paginateByCheckpoint<any>(config, {
    path: `/users/${encodeId(userId)}/effective-roles`,
    itemsKey: "roles",
    maxResults: 1000,
  });
}

export async function getUserGroups(config: Auth0Config, userId: string) {
  return paginateByCheckpoint<any>(config, {
    path: `/users/${encodeId(userId)}/groups`,
    itemsKey: "groups",
    maxResults: 1000,
  });
}

/**
 * Adds `roles` and/or `groups` arrays to each user. Users are processed one at
 * a time so the extra calls stay within the tenant's rate limit.
 */
export async function enrichUsers<T extends { user_id: string }>(
  config: Auth0Config,
  users: T[],
  options: { includeRoles?: boolean; includeGroups?: boolean },
): Promise<T[]> {
  if (!options.includeRoles && !options.includeGroups) return users;

  const enriched: T[] = [];
  for (const user of users) {
    const extra: Record<string, unknown> = {};
    if (options.includeRoles) {
      extra.roles = await getUserRoles(config, user.user_id);
    }
    if (options.includeGroups) {
      extra.groups = await getUserGroups(config, user.user_id);
    }
    enriched.push({ ...user, ...extra });
  }
  return enriched;
}

export const includeRolesField: AppBlockInputConfigField = {
  name: "Include Roles",
  description:
    "Also fetch each user's roles, including those inherited from groups, and add them as `roles`. Costs one extra API call per user.",
  type: "boolean",
  required: false,
  default: false,
};

export const includeGroupsField: AppBlockInputConfigField = {
  name: "Include Groups",
  description:
    "Also fetch each user's Auth0 Groups and add them as `groups`. Costs one extra API call per user. Groups must be enabled on the tenant.",
  type: "boolean",
  required: false,
  default: false,
};

// Short-lived cache so suggestValues doesn't call Auth0 on every keystroke.
const suggestionCache = new Map<string, { at: number; value: unknown }>();
const SUGGESTION_TTL_MS = 60 * 1000;

async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = suggestionCache.get(key);
  if (hit && Date.now() - hit.at < SUGGESTION_TTL_MS) return hit.value as T;
  const value = await load();
  suggestionCache.set(key, { at: Date.now(), value });
  return value;
}

function filterSuggestions(
  values: { label: string; value: string; description?: string }[],
  searchPhrase?: string,
) {
  const search = searchPhrase?.toLowerCase().trim();
  const filtered = search
    ? values.filter(
        (v) =>
          v.label.toLowerCase().includes(search) ||
          v.value.toLowerCase().includes(search),
      )
    : values;
  return filtered.slice(0, 50);
}

export async function suggestRoles(input: {
  app: AppContext;
  searchPhrase?: string;
}) {
  const config = getAuth0Config(input.app.config);
  const roles = await cached(`roles:${config.domain}`, async () => {
    const { items } = await paginateByPage<any>(config, {
      path: "/roles",
      itemsKey: "roles",
      maxResults: 500,
    });
    return items;
  });
  return {
    suggestedValues: filterSuggestions(
      roles.map((role: any) => ({
        label: role.name,
        value: role.id,
        description: role.description,
      })),
      input.searchPhrase,
    ),
  };
}

export async function suggestGroups(input: {
  app: AppContext;
  searchPhrase?: string;
}) {
  const config = getAuth0Config(input.app.config);
  const groups = await cached(`groups:${config.domain}`, async () =>
    paginateByCheckpoint<any>(config, {
      path: "/groups",
      itemsKey: "groups",
      maxResults: 500,
    }),
  );
  return {
    suggestedValues: filterSuggestions(
      groups.map((group: any) => ({
        label: group.name,
        value: group.id,
      })),
      input.searchPhrase,
    ),
  };
}

export async function getUser(config: Auth0Config, userId: string) {
  const { body } = await auth0Request<any>(config, {
    path: `/users/${encodeId(userId)}`,
  });
  return body;
}
