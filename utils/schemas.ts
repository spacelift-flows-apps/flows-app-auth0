import type { JsonSchema } from "@slflows/sdk/v1";

export const roleSchema: JsonSchema = {
  type: "object",
  description: "An Auth0 role",
  properties: {
    id: { type: "string", description: "Role ID (rol_...)" },
    name: { type: "string", description: "Role name" },
    description: { type: "string", description: "Role description" },
    sources: {
      type: "array",
      items: { type: "string", enum: ["direct", "groups"] },
      description:
        "Only on a user's roles: whether the role is assigned directly, inherited from groups, or both",
    },
  },
  required: ["id", "name"],
  additionalProperties: true,
};

export const groupSchema: JsonSchema = {
  type: "object",
  description: "An Auth0 group",
  properties: {
    id: { type: "string", description: "Group ID (grp_...)" },
    name: { type: "string", description: "Group name" },
    external_id: {
      anyOf: [{ type: "string" }, { type: "null" }],
      description: "External identifier, often set by SCIM synchronization",
    },
    connection_id: {
      type: "string",
      description:
        "Connection the group belongs to, if it is a connection group",
    },
    created_at: { type: "string" },
    updated_at: { type: "string" },
  },
  required: ["id", "name"],
  additionalProperties: true,
};

export const userSchema: JsonSchema = {
  type: "object",
  description: "An Auth0 user profile",
  properties: {
    user_id: { type: "string", description: "User ID, e.g. auth0|abc123" },
    email: { type: "string" },
    email_verified: { type: "boolean" },
    name: { type: "string" },
    nickname: { type: "string" },
    username: { type: "string" },
    picture: { type: "string" },
    blocked: { type: "boolean", description: "Whether the user is blocked" },
    created_at: { type: "string" },
    updated_at: { type: "string" },
    last_login: { type: "string" },
    logins_count: { type: "number" },
    identities: {
      type: "array",
      description: "Identity providers linked to the user",
      items: {
        type: "object",
        properties: {
          connection: { type: "string" },
          provider: { type: "string" },
          user_id: { type: "string" },
          isSocial: { type: "boolean" },
        },
        additionalProperties: true,
      },
    },
    app_metadata: {
      type: "object",
      description: "Metadata the user cannot edit",
      additionalProperties: true,
    },
    user_metadata: {
      type: "object",
      description: "Metadata the user can edit",
      additionalProperties: true,
    },
    roles: {
      type: "array",
      description: "Roles assigned to the user (only when Include Roles is on)",
      items: roleSchema,
    },
    groups: {
      type: "array",
      description:
        "Groups the user belongs to (only when Include Groups is on)",
      items: groupSchema,
    },
  },
  required: ["user_id"],
  additionalProperties: true,
};
