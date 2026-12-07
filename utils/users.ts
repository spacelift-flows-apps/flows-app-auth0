import type { AppContext } from "@slflows/sdk/v1";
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
  const { items } = await paginateByCheckpoint<any>(config, {
    path: `/users/${encodeId(userId)}/effective-roles`,
    itemsKey: "roles",
    maxResults: 1000,
  });
  return items;
}

export async function getUserGroups(config: Auth0Config, userId: string) {
  const { items } = await paginateByCheckpoint<any>(config, {
    path: `/users/${encodeId(userId)}/groups`,
    itemsKey: "groups",
    maxResults: 1000,
  });
  return items;
}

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

/**
 * Auth0 filters roles by name itself (`name_filter` matches any part of the
 * name, ignoring case), so roles beyond the first page can be found.
 */
export async function suggestRoles(input: {
  app: AppContext;
  searchPhrase?: string;
}) {
  const config = getAuth0Config(input.app);
  const search = input.searchPhrase?.trim() ?? "";
  const roles = await cached(`roles:${config.domain}:${search}`, async () => {
    const { items } = await paginateByPage<any>(config, {
      path: "/roles",
      query: { name_filter: search || undefined },
      itemsKey: "roles",
      maxResults: 50,
    });
    return items;
  });
  return {
    suggestedValues: roles.map((role: any) => ({
      label: role.name,
      value: role.id,
      description: role.description,
    })),
  };
}

/**
 * Auth0's group `search` only matches a whole group name, so filter the first
 * 500 groups locally for partial matches, and add Auth0's exact match so a
 * group beyond those 500 is found once its full name is typed.
 */
export async function suggestGroups(input: {
  app: AppContext;
  searchPhrase?: string;
}) {
  const config = getAuth0Config(input.app);
  const search = input.searchPhrase?.trim() ?? "";
  const [firstGroups, exactMatches] = await Promise.all([
    cached(`groups:${config.domain}`, async () => {
      const { items } = await paginateByCheckpoint<any>(config, {
        path: "/groups",
        itemsKey: "groups",
        maxResults: 500,
      });
      return items;
    }),
    search
      ? cached(`groups:${config.domain}:${search}`, async () => {
          const { items } = await paginateByCheckpoint<any>(config, {
            path: "/groups",
            query: { search },
            itemsKey: "groups",
            maxResults: 50,
          });
          return items;
        })
      : [],
  ]);
  const groups = [...exactMatches, ...firstGroups].filter(
    (group, index, all) =>
      all.findIndex((other) => other.id === group.id) === index,
  );
  return {
    suggestedValues: filterSuggestions(
      groups.map((group: any) => ({
        label: group.name,
        value: group.id,
      })),
      search,
    ),
  };
}

export async function getUser(config: Auth0Config, userId: string) {
  const { body } = await auth0Request<any>(config, {
    path: `/users/${encodeId(userId)}`,
  });
  return body;
}
