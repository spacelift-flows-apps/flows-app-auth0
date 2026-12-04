import { defineApp } from "@slflows/sdk/v1";
import { blocks } from "./blocks/index";
import {
  Auth0ApiError,
  auth0Request,
  clearCachedToken,
  getAccessToken,
  getAuth0Config,
} from "./utils/auth0Client";

export const app = defineApp({
  name: "Auth0",
  installationInstructions: `Manage Auth0 users, roles and groups, and react to Auth0 log events.

To install:
1. In the Auth0 dashboard, go to **Applications → Applications → Create Application** and choose **Machine to Machine Applications**.
2. Authorize it for the **Auth0 Management API** and grant the scopes the blocks you plan to use need:
   - Users: \`read:users\`, \`update:users\`, \`delete:users\`
   - Roles: \`read:roles\`, \`read:role_members\`, \`read:user_effective_roles\`
   - Groups: \`read:groups\`, \`read:group_members\`
   - Log Stream Subscription: \`read:log_streams\`, \`create:log_streams\`, \`update:log_streams\`, \`delete:log_streams\`
3. From the application's **Settings** tab, copy the **Domain**, **Client ID** and **Client Secret** below.

Use your tenant's canonical domain (e.g. \`your-tenant.us.auth0.com\`), not a custom domain: the Management API is only served there.`,

  blocks,

  config: {
    domain: {
      name: "Domain",
      description: "Your Auth0 tenant domain, e.g. `your-tenant.us.auth0.com`.",
      type: "string",
      required: true,
    },
    clientId: {
      name: "Client ID",
      description: "Client ID of the Machine to Machine application.",
      type: "string",
      required: true,
    },
    clientSecret: {
      name: "Client Secret",
      description: "Client Secret of the Machine to Machine application.",
      type: "string",
      required: true,
      sensitive: true,
    },
    audience: {
      name: "Audience",
      description:
        "Management API audience. Leave empty to use `https://{domain}/api/v2/`.",
      type: "string",
      required: false,
    },
  },

  async onSync(input) {
    const config = getAuth0Config(input.app.config);

    try {
      await clearCachedToken();
      await getAccessToken(config);
      // Cheap call that checks the token can reach the Management API.
      await auth0Request(config, {
        path: "/users",
        query: { per_page: 1, fields: "user_id" },
      });
    } catch (error) {
      console.error("Auth0 credential check failed:", error);
      const status = error instanceof Auth0ApiError ? error.status : null;
      let description = "Could not connect to Auth0, see logs";
      if (status === 401 || status === 403) {
        description =
          error instanceof Error && /token request/.test(error.message)
            ? "Auth0 rejected the client credentials, check the Domain, Client ID and Client Secret"
            : "The application is missing Management API scopes (at least read:users)";
      }
      return { newStatus: "failed", customStatusDescription: description };
    }

    return { newStatus: "ready", customStatusDescription: null };
  },
});
