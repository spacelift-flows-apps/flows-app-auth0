import {
  AppBlock,
  events,
  http,
  JsonSchema,
  kv,
  lifecycle,
} from "@slflows/sdk/v1";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  Auth0ApiError,
  auth0Request,
  encodeId,
  getAuth0Config,
} from "../utils/auth0Client";

const KV_STREAM_ID = "logStreamId";
const KV_AUTH_TOKEN = "logStreamAuthToken";

// Common Auth0 log event type codes, offered as suggestions.
// Full list: https://auth0.com/docs/deploy-monitor/logs/log-event-type-codes
const COMMON_EVENT_TYPES: { value: string; label: string }[] = [
  { value: "s", label: "s: Successful login" },
  { value: "f", label: "f: Failed login" },
  { value: "fp", label: "fp: Failed login (incorrect password)" },
  { value: "fu", label: "fu: Failed login (invalid email or username)" },
  { value: "ss", label: "ss: Successful signup" },
  { value: "fs", label: "fs: Failed signup" },
  { value: "slo", label: "slo: Successful logout" },
  { value: "sdu", label: "sdu: User deleted" },
  { value: "fdu", label: "fdu: Failed user deletion" },
  { value: "sapi", label: "sapi: Successful Management API operation" },
  { value: "fapi", label: "fapi: Failed Management API operation" },
  { value: "scp", label: "scp: Password changed" },
  { value: "scpr", label: "scpr: Password reset request sent" },
  { value: "seccft", label: "seccft: Client credentials token exchange" },
  { value: "limit_wc", label: "limit_wc: IP blocked (too many failed logins)" },
  { value: "pwd_leak", label: "pwd_leak: Breached password detected" },
];

/** A string output field that is null when Auth0 leaves it out of the log. */
function nullableString(description: string): JsonSchema {
  return {
    anyOf: [{ type: "string" }, { type: "null" }],
    description: `${description}. Null when Auth0 doesn't include it.`,
  };
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Auth0 may deliver a JSON array, a single JSON object, or JSON lines, and each
 * item may be wrapped as { log_id, data }. Returns the unwrapped log entries.
 */
export function parseLogPayload(rawBody: string, body: unknown): any[] {
  let items: unknown[] = [];
  if (Array.isArray(body)) {
    items = body;
  } else if (body && typeof body === "object") {
    items = [body];
  } else if (rawBody) {
    const text = rawBody.trim();
    try {
      const parsed = JSON.parse(text);
      items = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      items = text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    }
  }

  return items
    .filter(
      (item): item is Record<string, any> => !!item && typeof item === "object",
    )
    .map((item) =>
      item.data && typeof item.data === "object"
        ? { log_id: item.log_id, ...item.data }
        : item,
    );
}

export const logStreamSubscription: AppBlock = {
  name: "Log Stream Subscription",
  description:
    "Receives Auth0 log events (logins, signups, user deletions, Management API changes, ...) as they happen. Creates an Auth0 HTTP log stream pointing at this block, and removes it when the block is deleted. Each block uses one of the tenant's log streams, which most plans limit to 1 or 2. Emits one event per log entry; Auth0 may deliver an entry more than once, so use `logId` to drop duplicates.",
  category: "Subscriptions",
  entrypoint: true,

  config: {
    eventTypes: {
      name: "Event Types",
      description:
        "Only emit log entries with these type codes, e.g. `sdu` (user deleted) or `f` (failed login). Leave empty to emit everything.",
      type: { type: "array", items: { type: "string" } },
      required: false,
      suggestValues: async (input) => {
        const search = input.searchPhrase?.toLowerCase().trim();
        return {
          suggestedValues: COMMON_EVENT_TYPES.filter(
            (t) => !search || t.label.toLowerCase().includes(search),
          ),
        };
      },
    },
    streamName: {
      name: "Stream Name",
      description: "Name of the log stream created in Auth0.",
      type: "string",
      required: false,
      default: "Spacelift Flows",
      fixed: true,
    },
  },

  signals: {
    logStreamId: {
      name: "Log Stream ID",
      description: "ID of the Auth0 log stream created for this block",
    },
  },

  async onSync(input) {
    const config = getAuth0Config(input.app);
    const endpoint = input.block.http?.url;
    if (!endpoint) {
      return {
        newStatus: "failed",
        customStatusDescription: "Block HTTP URL not available",
      };
    }

    const [{ value: streamId }, { value: authToken }] = await kv.block.getMany([
      KV_STREAM_ID,
      KV_AUTH_TOKEN,
    ]);

    if (streamId && authToken) {
      try {
        const { body: stream } = await auth0Request<any>(config, {
          path: `/log-streams/${encodeId(streamId)}`,
        });

        if (stream.status === "suspended") {
          // Auth0 suspends a stream after repeated delivery failures, e.g.
          // while Flows was unreachable. This runs inside Flows, so it's back.
          await auth0Request(config, {
            method: "PATCH",
            path: `/log-streams/${encodeId(streamId)}`,
            body: { status: "active" },
          });
        }

        return {
          newStatus: "ready",
          // "paused" is set by a person in Auth0, so leave it as it is.
          customStatusDescription:
            stream.status === "paused"
              ? "The log stream is paused in Auth0, resume it there to receive logs"
              : null,
          signalUpdates: { logStreamId: streamId },
        };
      } catch (error) {
        // The stream was deleted in Auth0: create a new one below.
        if (!(error instanceof Auth0ApiError && error.status === 404)) {
          throw error;
        }
      }
    }

    const newToken = randomBytes(32).toString("hex");
    let created: any;
    try {
      ({ body: created } = await auth0Request<any>(config, {
        method: "POST",
        path: "/log-streams",
        body: {
          name: input.block.config.streamName || "Spacelift Flows",
          type: "http",
          sink: {
            httpEndpoint: endpoint,
            httpContentType: "application/json",
            httpContentFormat: "JSONARRAY",
            httpAuthorization: newToken,
          },
        },
      }));
    } catch (error) {
      if (error instanceof Auth0ApiError && error.status === 409) {
        return {
          newStatus: "failed",
          customStatusDescription:
            "The Auth0 tenant has no log streams left. Remove one under Monitoring > Streams in Auth0",
        };
      }
      throw error;
    }

    await kv.block.setMany([
      { key: KV_STREAM_ID, value: created.id },
      { key: KV_AUTH_TOKEN, value: newToken },
    ]);

    return {
      newStatus: "ready",
      customStatusDescription: null,
      signalUpdates: { logStreamId: created.id },
    };
  },

  async onDrain(input) {
    const config = getAuth0Config(input.app);
    const { value: streamId } = await kv.block.get(KV_STREAM_ID);

    if (streamId) {
      try {
        await auth0Request(config, {
          method: "DELETE",
          path: `/log-streams/${encodeId(streamId)}`,
        });
      } catch (error) {
        // The docs list 404 for a stream that's already gone (our tenant
        // answered 204). Either way there is nothing left to delete.
        const alreadyGone =
          error instanceof Auth0ApiError && error.status === 404;
        if (!alreadyGone) {
          console.error("Failed to delete Auth0 log stream:", error);
          return {
            newStatus: "draining_failed",
            customStatusDescription: "Could not delete the Auth0 log stream",
          };
        }
      }
    }

    await kv.block.delete([KV_STREAM_ID, KV_AUTH_TOKEN]);
    return { newStatus: "drained", signalUpdates: { logStreamId: null } };
  },

  schedules: {
    checkStream: {
      description:
        "Reactivates the log stream if Auth0 suspended it, and recreates it if it was deleted",
      customizable: false,
      definition: {
        type: "frequency",
        frequency: { interval: 15, unit: "minutes" },
      },
      onTrigger: async ({ block }) => {
        const status = block.lifecycle?.status;
        if (status === "ready" || status === "failed") {
          lifecycle.sync();
        }
      },
    },
  },

  http: {
    async onRequest(input) {
      const { request } = input;
      const { value: authToken } = await kv.block.get(KV_AUTH_TOKEN);

      const header =
        request.headers["authorization"] ?? request.headers["Authorization"];
      const provided = (header ?? "").replace(/^Bearer\s+/i, "");
      if (!authToken || !safeEqual(provided, authToken)) {
        await http.respond(request.requestId, { statusCode: 401 });
        return;
      }

      let logs: any[];
      try {
        logs = parseLogPayload(request.rawBody, request.body);
      } catch (error) {
        console.error("Could not parse Auth0 log stream payload:", error);
        await http.respond(request.requestId, { statusCode: 400 });
        return;
      }

      const eventTypes = input.block.config.eventTypes as string[] | undefined;
      const wanted =
        eventTypes && eventTypes.length > 0 ? new Set(eventTypes) : null;

      for (const log of logs) {
        if (wanted && !wanted.has(log.type)) continue;
        await events.emit({
          logId: log.log_id ?? null,
          type: log.type ?? null,
          description: log.description ?? null,
          date: log.date ?? null,
          userId: log.user_id ?? null,
          userName: log.user_name ?? null,
          clientId: log.client_id ?? null,
          clientName: log.client_name ?? null,
          ip: log.ip ?? null,
          connection: log.connection ?? null,
          log,
        });
      }

      await http.respond(request.requestId, { statusCode: 200 });
    },
  },

  outputs: {
    default: {
      name: "Log Event",
      description: "One Auth0 log entry",
      default: true,
      type: {
        type: "object",
        properties: {
          logId: nullableString(
            "ID of the log entry. Auth0 may deliver an entry more than once, so use it to drop duplicates",
          ),
          type: nullableString(
            "Log event type code, e.g. `s`, `f`, `sdu`. See https://auth0.com/docs/deploy-monitor/logs/log-event-type-codes",
          ),
          description: nullableString("What happened, in Auth0's words"),
          date: nullableString("When it happened (ISO 8601)"),
          userId: nullableString(
            "ID of the user involved, e.g. `auth0|64f0...`",
          ),
          userName: nullableString("Name or email of the user involved"),
          clientId: nullableString("ID of the Auth0 application involved"),
          clientName: nullableString("Name of the Auth0 application involved"),
          ip: nullableString("IP address the request came from"),
          connection: nullableString(
            "Connection the user logged in or signed up with, e.g. `Username-Password-Authentication`",
          ),
          log: {
            type: "object",
            description: "The full log entry as sent by Auth0",
            additionalProperties: true,
          },
        },
        required: [
          "logId",
          "type",
          "description",
          "date",
          "userId",
          "userName",
          "clientId",
          "clientName",
          "ip",
          "connection",
          "log",
        ],
        additionalProperties: false,
      },
    },
  },
};
