import { AppBlock, events } from "@slflows/sdk/v1";
import { auth0Request, getAuth0Config } from "../utils/auth0Client";

export const managementApiRequest: AppBlock = {
  name: "Management API Request",
  description:
    "Calls any Auth0 Management API v2 endpoint with the app's credentials, e.g. `GET /organizations` or `POST /users/{id}/roles`. Handles authentication and rate limits. See https://auth0.com/docs/api/management/v2.",
  category: "Advanced",
  inputs: {
    default: {
      config: {
        method: {
          name: "Method",
          type: {
            type: "string",
            enum: ["GET", "POST", "PATCH", "PUT", "DELETE"],
          },
          required: false,
          default: "GET",
        },
        path: {
          name: "Path",
          description:
            "Path after /api/v2, e.g. `/users/auth0|123/roles`. Encode special characters in IDs yourself if needed.",
          type: "string",
          required: true,
        },
        query: {
          name: "Query Parameters",
          description: 'Object of query parameters, e.g. `{"per_page": 50}`.',
          type: {
            type: "object",
            additionalProperties: true,
          },
          required: false,
        },
        body: {
          name: "Body",
          description: "JSON request body for POST, PATCH and PUT.",
          type: "any",
          required: false,
        },
      },
      onEvent: async (input) => {
        const config = getAuth0Config(input.app.config);
        const { method, path, query, body } = input.event.inputConfig;
        const response = await auth0Request(config, {
          method,
          path,
          query,
          body: body ?? undefined,
        });
        await events.emit({
          status: response.status,
          body: response.body,
        });
      },
    },
  },
  outputs: {
    default: {
      name: "Response",
      description: "Successful (2xx) response. Errors fail the block.",
      default: true,
      type: {
        type: "object",
        properties: {
          status: { type: "number" },
          body: { description: "Parsed JSON response body" },
        },
        required: ["status"],
        additionalProperties: false,
      },
    },
  },
};
