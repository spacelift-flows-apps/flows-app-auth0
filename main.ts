import { defineApp, kv, lifecycle } from "@slflows/sdk/v1";
import { blocks } from "./blocks/index";
import {
  Auth0ApiError,
  auth0Request,
  Auth0TokenError,
  fetchToken,
  getAuth0Config,
  hashConfig,
  REJECTED_TOKEN_KV_KEY,
  TOKEN_CONFIG_HASH_KV_KEY,
  TOKEN_REJECTED_MESSAGE,
  tokenExpiresSoon,
  tokenFingerprint,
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
    // Without the signals, so the check below uses the token chosen here.
    const config = getAuth0Config({ config: input.app.config });
    const configHash = hashConfig(config);
    let accessToken = input.app.signals.accessToken as string | undefined;
    let expiresAt = input.app.signals.expiresAt as number | undefined;
    let issued = false;

    try {
      // Auth0 limits how many M2M tokens a tenant can issue each month, so keep
      // the current token while it's valid, was issued for this config and
      // Auth0 hasn't rejected it. That also holds while a failed app retries.
      const [{ value: tokenConfigHash }, { value: rejectedToken }] =
        await kv.app.getMany([TOKEN_CONFIG_HASH_KV_KEY, REJECTED_TOKEN_KV_KEY]);
      if (
        !accessToken ||
        tokenConfigHash !== configHash ||
        rejectedToken === tokenFingerprint(accessToken) ||
        tokenExpiresSoon(expiresAt)
      ) {
        const token = await fetchToken(config);
        accessToken = token.accessToken;
        expiresAt = token.expiresAt;
        issued = true;
        await kv.app.set({ key: TOKEN_CONFIG_HASH_KV_KEY, value: configHash });
      }

      // Cheap call that checks the token can reach the Management API.
      await auth0Request(
        { ...config, accessToken },
        { path: "/users", query: { per_page: 1, fields: "user_id" } },
      );

      return {
        newStatus: "ready",
        customStatusDescription: null,
        ...(issued && { signalUpdates: { accessToken, expiresAt } }),
      };
    } catch (error) {
      console.error("Auth0 credential check failed:", error);
      if (
        accessToken &&
        !(error instanceof Auth0TokenError) &&
        error instanceof Auth0ApiError &&
        error.status === 401
      ) {
        // Don't reuse a token Auth0 refused on the next try.
        await kv.app.set({
          key: REJECTED_TOKEN_KV_KEY,
          value: tokenFingerprint(accessToken),
        });
      }
      let description = "Could not connect to Auth0, see logs";
      if (
        error instanceof Auth0TokenError &&
        (error.status === 401 || error.status === 403)
      ) {
        description =
          "Auth0 rejected the client credentials, check the Domain, Client ID and Client Secret";
      } else if (error instanceof Auth0ApiError && error.status === 403) {
        description =
          "The application is missing Management API scopes (at least read:users)";
      }
      return {
        newStatus: "failed",
        customStatusDescription: description,
        // Keep a token issued during this sync, so the retry reuses it.
        ...(issued && { signalUpdates: { accessToken, expiresAt } }),
      };
    }
  },

  // A block got HTTP 401 with the app's token: replace it.
  async onInternalMessage(input) {
    const { action, fingerprint } = input.message.body ?? {};
    const current = input.app.signals.accessToken as string | undefined;
    if (
      action !== TOKEN_REJECTED_MESSAGE ||
      !current ||
      fingerprint !== tokenFingerprint(current)
    ) {
      return; // Another message already got the token replaced.
    }
    await kv.app.set({ key: REJECTED_TOKEN_KV_KEY, value: fingerprint });
    await lifecycle.sync();
  },

  schedules: {
    refreshToken: {
      description:
        "Refreshes the Management API token before it expires, and retries a failed app",
      customizable: false,
      definition: {
        type: "frequency",
        frequency: { interval: 10, unit: "minutes" },
      },
      async onTrigger(input) {
        // A failed app is retried too, e.g. after a short Auth0 outage. Its
        // sync reuses the token it already has, so retries don't use up the
        // tenant's token quota.
        if (
          input.app.status === "failed" ||
          (input.app.status === "ready" &&
            tokenExpiresSoon(input.app.signals.expiresAt))
        ) {
          await lifecycle.sync();
        }
      },
    },
  },
});
