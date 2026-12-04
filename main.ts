import { defineApp, kv, lifecycle } from "@slflows/sdk/v1";
import { blocks } from "./blocks/index";
import {
  Auth0ApiError,
  auth0Request,
  fetchToken,
  getAuth0Config,
  hashConfig,
  TOKEN_CONFIG_HASH_KV_KEY,
  tokenExpiresSoon,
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

  signals: {
    accessToken: {
      name: "Access Token",
      description:
        "Management API access token, refreshed before it expires. Every block of the installation uses it.",
      sensitive: true,
    },
    expiresAt: {
      name: "Access Token Expiry",
      description:
        "When the access token expires, in milliseconds since the Unix epoch.",
    },
  },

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
    // Without the signals, so a stale token can't pass the credential check.
    const config = getAuth0Config({ config: input.app.config });
    const configHash = hashConfig(config);

    try {
      // Auth0 limits how many M2M tokens a tenant can issue each month, so keep
      // the current token while it's valid and was issued for this config.
      const { value: tokenConfigHash } = await kv.app.get(
        TOKEN_CONFIG_HASH_KV_KEY,
      );
      if (
        input.app.signals.accessToken &&
        tokenConfigHash === configHash &&
        !tokenExpiresSoon(input.app.signals.expiresAt)
      ) {
        return { newStatus: "ready", customStatusDescription: null };
      }

      const token = await fetchToken(config);
      // Cheap call that checks the token can reach the Management API.
      await auth0Request(
        { ...config, accessToken: token.accessToken },
        { path: "/users", query: { per_page: 1, fields: "user_id" } },
      );
      await kv.app.set({ key: TOKEN_CONFIG_HASH_KV_KEY, value: configHash });

      return {
        newStatus: "ready",
        customStatusDescription: null,
        signalUpdates: {
          accessToken: token.accessToken,
          expiresAt: token.expiresAt,
        },
      };
    } catch (error) {
      console.error("Auth0 credential check failed:", error);
      // So the next sync checks again instead of reusing the current token.
      await kv.app.delete([TOKEN_CONFIG_HASH_KV_KEY]);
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
  },

  schedules: {
    refreshToken: {
      description: "Refreshes the Management API token before it expires",
      customizable: false,
      definition: {
        type: "frequency",
        frequency: { interval: 10, unit: "minutes" },
      },
      async onTrigger(input) {
        // Only a ready app: a failed one would request a token every time.
        if (
          input.app.status === "ready" &&
          tokenExpiresSoon(input.app.signals.expiresAt)
        ) {
          await lifecycle.sync();
        }
      },
    },
  },
});
