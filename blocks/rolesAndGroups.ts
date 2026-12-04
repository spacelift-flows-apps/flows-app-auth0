import { AppBlock, events } from "@slflows/sdk/v1";
import {
  encodeId,
  getAuth0Config,
  paginateByCheckpoint,
  paginateByPage,
} from "../utils/auth0Client";
import { groupSchema, roleSchema } from "../utils/schemas";
import { suggestGroups, suggestRoles } from "../utils/users";

export const listRoles: AppBlock = {
  name: "List Roles",
  description: "Lists the roles defined in the Auth0 tenant.",
  category: "Roles & Groups",
  inputs: {
    default: {
      config: {
        nameFilter: {
          name: "Name Filter",
          description: "Only return roles whose name contains this text.",
          type: "string",
          required: false,
        },
      },
      onEvent: async (input) => {
        const config = getAuth0Config(input.app.config);
        const { items } = await paginateByPage<any>(config, {
          path: "/roles",
          query: { name_filter: input.event.inputConfig.nameFilter },
          itemsKey: "roles",
          maxResults: 1000,
        });
        await events.emit({ roles: items, count: items.length });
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
          roles: { type: "array", items: roleSchema },
          count: { type: "number" },
        },
        required: ["roles", "count"],
        additionalProperties: false,
      },
    },
  },
};

export const listRoleUsers: AppBlock = {
  name: "List Role Users",
  description:
    "Lists the users who have a role assigned directly, e.g. all `admin` users. Members of groups that grant the role are not included: use List Group Members for those.",
  category: "Roles & Groups",
  inputs: {
    default: {
      config: {
        roleId: {
          name: "Role",
          description:
            "The role's ID (rol_...). Pick from the list or pass an ID.",
          type: "string",
          required: true,
          suggestValues: suggestRoles,
        },
        maxResults: {
          name: "Max Results",
          description: "Maximum number of users to return.",
          type: "number",
          required: false,
          default: 1000,
        },
      },
      onEvent: async (input) => {
        const config = getAuth0Config(input.app.config);
        const { roleId, maxResults } = input.event.inputConfig;
        const users = await paginateByCheckpoint<any>(config, {
          path: `/roles/${encodeId(roleId)}/users`,
          itemsKey: "users",
          maxResults: Math.max(Number(maxResults) || 1000, 1),
        });
        await events.emit({
          roleId,
          users,
          userIds: users.map((user: any) => user.user_id),
          count: users.length,
        });
      },
    },
  },
  outputs: {
    default: {
      name: "Role Users",
      default: true,
      type: {
        type: "object",
        properties: {
          roleId: { type: "string" },
          users: {
            type: "array",
            description: "Short user records (user_id, email, name, picture)",
            items: {
              type: "object",
              properties: {
                user_id: { type: "string" },
                email: { type: "string" },
                name: { type: "string" },
                picture: { type: "string" },
              },
              required: ["user_id"],
              additionalProperties: true,
            },
          },
          userIds: { type: "array", items: { type: "string" } },
          count: { type: "number" },
        },
        required: ["roleId", "users", "userIds", "count"],
        additionalProperties: false,
      },
    },
  },
};

export const listGroups: AppBlock = {
  name: "List Groups",
  description:
    "Lists the Auth0 Groups in the tenant. Requires Groups to be enabled on the tenant.",
  category: "Roles & Groups",
  inputs: {
    default: {
      config: {
        search: {
          name: "Search",
          description: "Only return groups whose name or external ID matches.",
          type: "string",
          required: false,
        },
      },
      onEvent: async (input) => {
        const config = getAuth0Config(input.app.config);
        const groups = await paginateByCheckpoint<any>(config, {
          path: "/groups",
          query: { search: input.event.inputConfig.search },
          itemsKey: "groups",
          maxResults: 1000,
        });
        await events.emit({ groups, count: groups.length });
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
          groups: { type: "array", items: groupSchema },
          count: { type: "number" },
        },
        required: ["groups", "count"],
        additionalProperties: false,
      },
    },
  },
};

export const listGroupMembers: AppBlock = {
  name: "List Group Members",
  description:
    "Lists the members of an Auth0 Group. Members carry IDs only; use Get User for profiles. Requires Groups to be enabled on the tenant.",
  category: "Roles & Groups",
  inputs: {
    default: {
      config: {
        groupId: {
          name: "Group",
          description:
            "The group's ID (grp_...). Pick from the list or pass an ID.",
          type: "string",
          required: true,
          suggestValues: suggestGroups,
        },
        maxResults: {
          name: "Max Results",
          description: "Maximum number of members to return.",
          type: "number",
          required: false,
          default: 1000,
        },
      },
      onEvent: async (input) => {
        const config = getAuth0Config(input.app.config);
        const { groupId, maxResults } = input.event.inputConfig;
        const members = await paginateByCheckpoint<any>(config, {
          path: `/groups/${encodeId(groupId)}/members`,
          itemsKey: "members",
          maxResults: Math.max(Number(maxResults) || 1000, 1),
        });
        await events.emit({
          groupId,
          members,
          userIds: members
            .filter((member: any) => member.member_type !== "group")
            .map((member: any) => member.id),
          count: members.length,
        });
      },
    },
  },
  outputs: {
    default: {
      name: "Group Members",
      default: true,
      type: {
        type: "object",
        properties: {
          groupId: { type: "string" },
          members: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string", description: "User or group ID" },
                member_type: { type: "string", enum: ["user", "group"] },
                type: { type: "string" },
                connection_id: { type: "string" },
                created_at: { type: "string" },
              },
              required: ["id"],
              additionalProperties: true,
            },
          },
          userIds: {
            type: "array",
            description:
              "IDs of members that are users (nested groups excluded)",
            items: { type: "string" },
          },
          count: { type: "number" },
        },
        required: ["groupId", "members", "userIds", "count"],
        additionalProperties: false,
      },
    },
  },
};
