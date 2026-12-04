import { AppBlock, events } from "@slflows/sdk/v1";
import {
  Auth0ApiError,
  auth0Request,
  encodeId,
  getAuth0Config,
} from "../utils/auth0Client";

export const deleteUser: AppBlock = {
  name: "Delete User",
  description:
    "Permanently deletes one Auth0 user. To delete many, fan out with an Explode block over a list of user IDs (e.g. the `userIds` output of Search Users). Waits and retries when Auth0 rate-limits. This cannot be undone; Block or Unblock User is the reversible option.",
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
        ignoreNotFound: {
          name: "Ignore Missing User",
          description:
            "Succeed (with `alreadyDeleted: true`) when the user doesn't exist, so re-runs don't fail.",
          type: "boolean",
          required: false,
          default: true,
        },
      },
      onEvent: async (input) => {
        const config = getAuth0Config(input.app.config);
        const { ignoreNotFound } = input.event.inputConfig;
        const userId = String(input.event.inputConfig.userId).trim();

        try {
          await auth0Request(config, {
            method: "DELETE",
            path: `/users/${encodeId(userId)}`,
          });
        } catch (error) {
          if (
            ignoreNotFound !== false &&
            error instanceof Auth0ApiError &&
            error.status === 404
          ) {
            await events.emit({ userId, deleted: false, alreadyDeleted: true });
            return;
          }
          throw error;
        }

        await events.emit({ userId, deleted: true, alreadyDeleted: false });
      },
    },
  },
  outputs: {
    default: {
      name: "User Deleted",
      default: true,
      type: {
        type: "object",
        properties: {
          userId: { type: "string" },
          deleted: {
            type: "boolean",
            description: "True if this call deleted the user",
          },
          alreadyDeleted: {
            type: "boolean",
            description: "True if the user did not exist",
          },
        },
        required: ["userId", "deleted", "alreadyDeleted"],
        additionalProperties: false,
      },
    },
  },
};
