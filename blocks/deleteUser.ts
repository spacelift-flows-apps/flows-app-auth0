import { AppBlock, events } from "@slflows/sdk/v1";
import { auth0Request, encodeId, getAuth0Config } from "../utils/auth0Client";

export const deleteUser: AppBlock = {
  name: "Delete User",
  description:
    "Permanently deletes one Auth0 user. To delete many, fan out with an Explode block over a list of user IDs (e.g. the `userIds` output of Search Users). Succeeds if the user doesn't exist, so re-runs are safe. Waits and retries when Auth0 rate-limits. This cannot be undone; Block or Unblock User is the reversible option.",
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
        const userId = String(input.event.inputConfig.userId).trim();

        // Auth0 answers 204 whether or not the user existed.
        await auth0Request(config, {
          method: "DELETE",
          path: `/users/${encodeId(userId)}`,
        });

        await events.emit({ userId });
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
        },
        required: ["userId"],
        additionalProperties: false,
      },
    },
  },
};
