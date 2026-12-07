# Auth0 Flows App

Manage Auth0 users, roles and groups from Spacelift Flows, and react to Auth0 log events.

## Setup

1. In the Auth0 dashboard, create a **Machine to Machine** application.
2. Authorize it for the **Auth0 Management API** with the scopes your blocks need. `read:users` is always needed: the app uses it to check its connection.

   | Blocks                                           | Scopes                                                                               |
   | ------------------------------------------------ | ------------------------------------------------------------------------------------ |
   | Search Users, Get User                           | `read:users`                                                                         |
   | Delete User                                      | `delete:users`                                                                       |
   | Block or Unblock User                            | `update:users`                                                                       |
   | Get User Roles                                   | `read:user_effective_roles`                                                          |
   | List Roles, List Role Users                      | `read:roles`, `read:role_members`                                                    |
   | Get User Groups, List Groups, List Group Members | `read:groups`, `read:group_members`                                                  |
   | Log Stream Subscription                          | `read:log_streams`, `create:log_streams`, `update:log_streams`, `delete:log_streams` |

3. Install the app in Flows with the tenant **Domain** (canonical, e.g. `your-tenant.us.auth0.com`), **Client ID** and **Client Secret**.

The app gets a Management API token with the client credentials grant and shares it with every block through its `accessToken` signal. A schedule refreshes the token before it expires.

## Blocks

| Block                                    | Description                                                                                                                                                                                                          |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Search Users**                         | Lucene search over users (`GET /users`), up to 1000 results. Needs a query unless List All Users is on. Emits `users` and `userIds`.                                                                                 |
| **Get User**                             | One user by ID or email (fails if several users share the email).                                                                                                                                                    |
| **Get User Roles** / **Get User Groups** | Roles (direct or inherited from groups) or Enterprise Groups of a user.                                                                                                                                              |
| **List Roles** / **List Role Users**     | Roles in the tenant, and the users holding a role.                                                                                                                                                                   |
| **List Groups** / **List Group Members** | Auth0 Groups and their members (needs Groups enabled on the tenant).                                                                                                                                                 |
| **Delete User**                          | Deletes one user. To delete many, fan out over `userIds` with an Explode block.                                                                                                                                      |
| **Block or Unblock User**                | Reversible alternative to deletion.                                                                                                                                                                                  |
| **Management API Request**               | Escape hatch: any Management API v2 call, authenticated and rate-limit aware.                                                                                                                                        |
| **Log Stream Subscription**              | Trigger. Creates an Auth0 HTTP log stream pointing at the block and emits one event per log entry, optionally filtered by type code (`s`, `f`, `sdu`, ...). Deletes the stream when the block is removed. See below. |

## Log streams

Each Log Stream Subscription block creates its own Auth0 log stream. Auth0 limits how many streams a tenant can have (1 or 2 on most plans), and existing streams, for example to Datadog or a SIEM, count too. When none are left, the block fails with a message saying so. To react to several event types, use one block and route with Condition blocks.

Auth0 suspends a stream when deliveries keep failing, for example while Flows is unreachable. The block checks its stream every 15 minutes and reactivates it if Auth0 suspended it, or creates a new one if it was deleted. A stream someone paused in Auth0 stays paused.

Auth0 delivers each log entry at least once, so the same entry can arrive twice. Use `logId` to drop duplicates.

## Rate limits

The Management API is rate limited (about 2 requests per second on free tenants). Every request reads `X-RateLimit-Reset` and retries after HTTP 429, so a fan-out that deletes many users at once slows down instead of failing.

## Development

```sh
npm install
npm run typecheck
npm run format
npm run bundle
```

Try it in Flows as a custom app with [flowctl](https://github.com/spacelift-io/flowctl):

```sh
npx flowctl auth login
npx flowctl app create
npx flowctl version update --entrypoint main.ts --watch
```
