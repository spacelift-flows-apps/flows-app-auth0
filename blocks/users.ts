import { AppBlock, events } from "@slflows/sdk/v1";
import {
  auth0Request,
  encodeId,
  getAuth0Config,
  paginateByPage,
} from "../utils/auth0Client";
import { groupSchema, roleSchema, userSchema } from "../utils/schemas";
import { getUser, getUserGroups, getUserRoles } from "../utils/users";

export const searchUsers: AppBlock = {
  name: "Search Users",
  description:
    'Finds Auth0 users with a Lucene query (e.g. `email:*@example.com`, `app_metadata.department:"sales"`, `last_login:[* TO 2025-01-01]`). Auth0 returns at most 1000 users per search. For roles or groups, fan out with Explode into Get User Roles or Get User Groups.',
  category: "Users",
  inputs: {
    default: {
      config: {
        query: {
          name: "Query",
          description:
            'Lucene query in Auth0 user search syntax (v3), e.g. `email:"jane@example.com"` or `blocked:true`. Required unless List All Users is on.',
          type: "string",
          required: false,
        },
        listAll: {
          name: "List All Users",
          description:
            "Return every user when the query is empty. Off by default, so a query that ends up empty fails instead of matching the whole tenant.",
          type: "boolean",
          required: false,
          default: false,
        },
        maxResults: {
          name: "Max Results",
          description: "Maximum number of users to return (up to 1000).",
          type: "number",
          required: false,
          default: 100,
        },
        sort: {
          name: "Sort",
          description:
            "Field to sort by, then 1 for ascending or -1 for descending, e.g. `created_at:1`.",
          type: "string",
          required: false,
        },
      },
      onEvent: async (input) => {
        const config = getAuth0Config(input.app);
        const { maxResults, sort, listAll } = input.event.inputConfig;
        const query = String(input.event.inputConfig.query ?? "").trim();
        if (!query && !listAll) {
          throw new Error(
            "The query is empty. Turn on List All Users to return every user.",
          );
        }

        const { items: users, total } = await paginateByPage<any>(config, {
          path: "/users",
          query: { q: query || undefined, search_engine: "v3", sort },
          itemsKey: "users",
          maxResults: Math.min(Math.max(Number(maxResults) || 100, 1), 1000),
        });

        await events.emit({
          users,
          userIds: users.map((user: any) => user.user_id),
          count: users.length,
          total,
        });
      },
    },
  },
  outputs: {
    default: {
      name: "Users Found",
      description: "The users matching the query",
      default: true,
      type: {
        type: "object",
        properties: {
          users: { type: "array", items: userSchema },
          userIds: {
            type: "array",
            description:
              "IDs of the returned users, e.g. to fan out with Explode into Delete User",
            items: { type: "string" },
          },
          count: { type: "number", description: "Number of users returned" },
          total: {
            type: "number",
            description: "Total number of users matching the query",
          },
        },
        required: ["users", "userIds", "count", "total"],
        additionalProperties: false,
      },
    },
  },
};

export const getUserBlock: AppBlock = {
  name: "Get User",
  description: "Gets one Auth0 user by user ID, or by email address.",
  category: "Users",
  inputs: {
    default: {
      config: {
        userId: {
          name: "User ID",
          description:
            "The user's ID, e.g. `auth0|64f0...`. Leave empty to look up by email instead.",
          type: "string",
          required: false,
        },
        email: {
          name: "Email",
          description:
            "Look up the user by email when no User ID is given. Case-sensitive. Fails if several users share the email (different connections); use the User ID then.",
          type: "string",
          required: false,
        },
      },
      onEvent: async (input) => {
        const config = getAuth0Config(input.app);
        const { userId, email } = input.event.inputConfig;

        let user: any;
        if (userId) {
          user = await getUser(config, userId);
        } else if (email) {
          const { body } = await auth0Request<any[]>(config, {
            path: "/users-by-email",
            query: { email: String(email).trim() },
          });
          if (!body?.length) {
            throw new Error(`No Auth0 user found with email ${email}`);
          }
          if (body.length > 1) {
            const matches = body
              .map(
                (match) =>
                  `${match.user_id} (${match.identities?.[0]?.connection ?? "unknown connection"})`,
              )
              .join(", ");
            throw new Error(
              `${body.length} Auth0 users have the email ${email}: ${matches}. Use the User ID instead.`,
            );
          }
          user = body[0];
        } else {
          throw new Error("Provide either a User ID or an Email");
        }

        await events.emit(user);
      },
    },
  },
  outputs: {
    default: {
      name: "User",
      description: "The user profile",
      default: true,
      type: userSchema,
    },
  },
};

export const getUserRolesBlock: AppBlock = {
  name: "Get User Roles",
  description:
    "Lists an Auth0 user's roles, whether assigned directly or inherited from groups (see `sources`).",
  category: "Users",
  inputs: {
    default: {
      config: {
        userId: {
          name: "User ID",
          description: "The user's ID, e.g. `auth0|64f0...`",
          type: "string",
          required: true,
        },
      },
      onEvent: async (input) => {
        const config = getAuth0Config(input.app);
        const { userId } = input.event.inputConfig;
        const roles = await getUserRoles(config, userId);
        await events.emit({
          userId,
          roles,
          roleNames: roles.map((role: any) => role.name),
        });
      },
    },
  },
  outputs: {
    default: {
      name: "Roles",
      default: true,
      type: {
        type: "object",
        properties: {
          userId: { type: "string" },
          roles: { type: "array", items: roleSchema },
          roleNames: { type: "array", items: { type: "string" } },
        },
        required: ["userId", "roles", "roleNames"],
        additionalProperties: false,
      },
    },
  },
};

export const getUserGroupsBlock: AppBlock = {
  name: "Get User Groups",
  description:
    "Lists the Auth0 Groups an Auth0 user belongs to. Requires Groups to be enabled on the tenant.",
  category: "Users",
  inputs: {
    default: {
      config: {
        userId: {
          name: "User ID",
          description: "The user's ID, e.g. `auth0|64f0...`",
          type: "string",
          required: true,
        },
      },
      onEvent: async (input) => {
        const config = getAuth0Config(input.app);
        const { userId } = input.event.inputConfig;
        const groups = await getUserGroups(config, userId);
        if (groups.length === 0) {
          // Auth0 returns an empty list, not a 404, for a user that doesn't
          // exist. Check, so a wrong ID fails instead of looking group-less.
          await auth0Request(config, {
            path: `/users/${encodeId(userId)}`,
            query: { fields: "user_id" },
          });
        }
        await events.emit({
          userId,
          groups,
          groupNames: groups.map((group: any) => group.name),
        });
      },
    },
  },
  outputs: {
    default: {
      name: "Groups",
      default: true,
      type: {
        type: "object",
        properties: {
          userId: { type: "string" },
          groups: { type: "array", items: groupSchema },
          groupNames: { type: "array", items: { type: "string" } },
        },
        required: ["userId", "groups", "groupNames"],
        additionalProperties: false,
      },
    },
  },
};

export const setUserBlocked: AppBlock = {
  name: "Block or Unblock User",
  description:
    "Blocks an Auth0 user so they can no longer log in, or unblocks them. A reversible alternative to deleting the user. Unblocking doesn't clear blocks from brute-force protection, which Auth0 keeps separately.",
  category: "Users",
  inputs: {
    default: {
      config: {
        userId: {
          name: "User ID",
          description: "The user's ID, e.g. `auth0|64f0...`",
          type: "string",
          required: true,
        },
        blocked: {
          name: "Blocked",
          description: "true to block the user, false to unblock them.",
          type: "boolean",
          required: false,
          default: true,
        },
      },
      onEvent: async (input) => {
        const config = getAuth0Config(input.app);
        const { userId, blocked } = input.event.inputConfig;
        const { body } = await auth0Request<any>(config, {
          method: "PATCH",
          path: `/users/${encodeId(userId)}`,
          body: { blocked: blocked !== false },
        });
        await events.emit(body);
      },
    },
  },
  outputs: {
    default: {
      name: "Updated User",
      description: "The user profile after the update",
      default: true,
      type: userSchema,
    },
  },
};
