# Utaru native owner API v1

Linux and Android have the same owner permissions. A device can administer the deployment, change project access and submit agent tasks. Install a client only on a trusted device. The owner API is separate from the automation webhook, browser session API and terminal protocol.

## Transport and credentials

Use an HTTPS origin and WSS on the same host. Verify certificates and hostnames. Keep the upstream HTTP port on a private network accessible only to the reverse proxy. Configure the proxy to overwrite `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto` and client IP headers. Utaru accepts forwarded transport information from private, loopback and CGNAT peers. The proxy must support WebSocket upgrades and pass the authorization header. Disable caching, body logging and credential logging. Forward large JSON requests up to 36 MiB.

1. Read `GET /api/v1/auth/status` without credentials. If `setupRequired` is true, call `POST /api/v1/auth/setup` with username, password, deviceName and platform. Supply setupCode when required. For Internet-facing deployments, set a password before exposure or require the logged setup code with `SAFE_MODE=true`.
2. Otherwise call `POST /api/v1/auth/login` with the same fields. Use platform `linux` or `android`. On `401 UTR-552`, repeat with a TOTP or single-use recovery code in `code`.
3. Both flows return `{ok, username, device: {id, name, platform, token, expiresAt}}`. Keep the token in platform-protected storage under the server origin and device ID. Use `Authorization: Bearer <device.token>` on every protected request and socket upgrade. Never put credentials in the URL or WebSocket subprotocol. Reject redirects to other origins. Omit cookies and browser Origin headers.
4. Native tokens use a 90-day sliding inactivity expiry and refresh automatically on authenticated use. Clients may also rotate the bearer secret explicitly with `POST /api/v1/auth/refresh` and `{}` (the old token is invalidated immediately while `device.id` and active sockets stay intact). Sign in again after 90 days of inactivity or `401 UTR-006`. Clear local credentials and sensitive cached data when access ends. Other 401 codes can refer to provider authorization.
5. `POST /api/v1/auth/logout` with `{}` revokes the current device. `auth/logout-all` revokes all devices and web sessions. Use `GET auth/sessions` and `POST auth/devices/revoke` with the device ID to remove one. Revocation closes associated sockets with code 4001. A password change retains the current native device and revokes other credentials.

## Contract

All HTTP paths below are relative to `/api/v1/`. Read `GET info` for the server version, API major version, current time, time zone and socket paths. Fetch `GET openapi.json` or generate the identical OpenAPI 3.1 document offline with `node scripts/api-contract.mjs > openapi.json` after installing the locked dependencies. The `x-websockets` extension names the corresponding component schemas. Accept additional response fields and unknown event types. Some provider settings and administrative results are extensible JSON objects. Times are Unix milliseconds unless a field indicates a duration, wall time or another unit.

Use the documented query parameters once each. Send JSON objects with `Content-Type: application/json` on POST, including `{}` for empty commands. Most requests allow 16 KiB. Chat prompts, edits, voice data and schedules allow up to 32 MiB, theme saves 8 MiB and package operations 36 MiB. The server applies additional limits to individual fields, formats and files.

| Area | Entry points |
| --- | --- |
| Accounts | `profiles`, `profiles/login`, `profiles/{profile}/login`, `profiles/logout`, `usage/{profile}`, `cli/update` |
| Workspace | `state`, `projects`, `project-lists`, `projects/diff`, `projects/remote`, `chats/*`, `recovery` |
| Conversations | `sessions/start`, `sessions/stop`, `chat/*`, `schedule`, `voice/config`, `voice/transcribe` |
| Automation | `bots` with its task, job, settings, permission and token actions, `github/projects` |
| Vault and project permissions | `integrations`, `integrations/github/*`, `integrations/mcp/*`, `integrations/ssh/*`, `integrations/secrets/*`, `policy`, `projects/permissions` |
| Extension management | `skills`, `packages`, `packages/export`, `plugins` |
| Administration | `auth/*`, `security/settings`, `security/log`, `proxy`, `notifications`, `mobile/status` |
| Appearance | `preferences`, `appearance`, `appearance/themes`, `fonts`, `assets/*` |

For account sign-in, start `profiles/login` and poll the profile login endpoint. Show the code and open provider links in the system browser. Send a prompted code via `sessions/login-code`. For remote MCP OAuth, use the returned authorization URL in the system browser. An existing signed-in browser may complete the callback. Otherwise submit the callback's `state` and `code` via `POST integrations/oauth/complete`. The server validates the pending authorization attempt. Keep callbacks out of client logs, transcripts and analytics.

## Live state and reconnection

1. Open `/ws/v1/events` with the device header. Save the initial `ready.cursor`, buffer later events while fetching `GET state`, and apply pending invalidations afterwards. The socket also delivers `status`, `notification` and `ping`. The socket accepts no application data. Let the WebSocket library answer protocol pings.
2. On `changed`, refresh the indicated domains and related views. Domain names are the leading API route group. For example, project changes require refreshing the sidebar from `state`. Persist a cursor only after applying the corresponding changes.
3. On reconnect, subscribe first and call `GET changes?since=<saved-cursor>`. A reset means to reload all active views and discard stale session IDs. Otherwise refresh each returned domain once. The server remembers the latest change per domain, not the contents of prior requests. Cursors reset on server restart. Recheck visible data on app resume, including external provider status, quotas and files that can change outside Utaru.
4. Scope local caches by server and owner, and conversations by profile, project and saved chat UUID. Keep local drafts scoped by server and sync only the matching profile, project and saved chat or new-chat editor. Never store Vault credentials, authorization challenges or private notification configuration in ordinary caches.

## Chat protocol

Start with `POST sessions/start` using `{mode: "new", profile, project}` or `{mode: "resume", profile, project, chat}`. The returned `id` is a live session ID. The saved conversation ID is `chat`. Reopening a conversation can return the same live ID to both devices. A legacy CLI session must be closed before opening that conversation in v1.

Connect to `/ws/v1/chat/{id}`. Each pane uses its own socket. A `web-chat` packet with `full: true` replaces the transcript. Otherwise upsert individual items in order by ID and retain omitted metadata. Render text and Markdown as untrusted content. Ignore unsupported markup and never execute scripts. Read `info.connecting`, `info.status`, `phase`, `agents`, `steps`, `approvals`, `queued`, `queuePaused` and `scheduled` independently. The initial text preview may be replaced by a complete recent transcript. An input sent while connecting can enter the queue.

Send one control per text frame, either `{"viewing":true}`, `{"viewing":false}`, `{"ping":true}` or `{"sync":true}`. Use `viewing` only for a visible focused pane. Sync requests a full packet. `GET chat/snapshot?id=<id>` provides the same snapshot over HTTP. Request older turns via `POST chat/history` while `settings.history` is present. A `web-chat-closed` event ends the live stream. Close the local socket to detach from a running task. `POST sessions/stop` closes the shared session.

Use `POST chat/prompt` with the live ID, text, file descriptors, shared skill paths and optional `queue: true` to prevent steering an active turn. Send up to eight attachments with inline text or Base64 data, file name, kind, MIME type and optional range. Use `chat/answer` with the pending request ID. For queue edits, `chat/get-queued` can pause dispatch. Preserve attachments and the returned resume flag on save. On cancellation use `chat/resume-queue` with the item ID when resume was true. Immediate dispatch via `chat/send-queued` may require explicit interruption and the current turn ID. A paused queue can outlive a session. Review the most recent messages before resuming after an interrupted send.

Send the submitted revision from `chat/draft` as `draftUpdatedAt` on `chat/prompt`. Include `draftChat: "new"` for a new-chat draft. Omit the revision when the sender does not own the draft. Reserve the next millisecond for the server's acknowledgement. Advance edits by at least two milliseconds, including clears made offline. A successful response can mean that the message has been stored in the queue. After an interrupted response check the snapshot before resending.

Include the saved chat scope (`profile`, `project`, `chat`) with the timer `id` on `schedule/update` and `schedule/delete`. For text-only edits send the unchanged `originalRunAt` from the saved timer and both attachment lists, using empty arrays to remove all files or skills. Resolve new wall times in the server zone. Use a relative timer if a clock change skips or repeats the selected time. A timer that is already sending cannot be cancelled.

Use `bots` action `clearTask` with `id` and `taskId` to clear completed jobs for one task. The `clear` action without a task applies to the whole bot. Use the same `idempotencyKey` on retries of a bot message. Open bot notifications using `botId` and `taskId`. Match Firebase `deviceId` to the stored server before navigation. The Firebase test response counts submissions accepted by the service in `sent`.

Check `unavailable` for account IDs skipped during a recovery scan. Batch recovery returns per-chat `failures` with profile, ID and error code alongside the final scan.

A `github/projects` overview can include `actionsError` when GitHub cannot return runs. Keep showing issues and pull requests, flag Actions as unavailable, and retain the last successful check time. A successful response with no runs omits this field.

During startup, HTTP requests may receive `503 UTR-690` with a `Retry-After` delay in seconds. Keep the device credentials and wait before refreshing state. The chat and event sockets accept connections once the server is ready.

Proxy status and per-profile results may contain `problemKind` with `timeout`, `dns`, `tls`, `response` or `network` for a failed connection check. A successful proxy profile save includes `savedId`. Use it when connecting the saved profile.

## Downloads and retries

Map local chat links under `/projects/`, `/uploads/` and `/shared/public/` to `/api/v1/files` plus the original path. Encode individual components and preserve directory separators. File downloads use attachment disposition, including HTML. Private exchange directories are unavailable. Image thumbnails use `uploads/{project}/{file}`. Resolve font, sound, theme image and avatar links under `assets/`. Never attach an owner token to an external URL.

Use a fresh UUID in the optional `Idempotency-Key` header for each authenticated POST. Reuse it only for the same submission. Utaru reserves the key per device after schema validation and before execution for 24 hours, across restarts. A duplicate receives `409 UTR-678` even if the original operation failed. Refresh the relevant state to determine the outcome. Never blindly retry a prompt, deletion or credential rotation. Saved quota resets additionally require their original body `idempotencyKey`.

HTTP failures return `{code, message, detail?, retryAfterSeconds?}`. See [error codes](errors.md). Use `X-Request-Id` for correlation (also returned on rejected `/ws/v1/*` upgrades along with `WWW-Authenticate` on 401 and `Retry-After` on 429). Honor `Retry-After` on 429 and use bounded backoff with jitter. Anonymous requests are rate-limited per IP (20/s, 8 concurrent, 32 global). Authenticated devices allow 60 requests per second, 16 concurrent HTTP operations (64 global) and 16 sockets per device (128 global). Notification event streams have a dedicated 128-socket native limit separate from legacy `/ws/mobile` clients. Chat controls are limited to 1 KiB and ten per second.
