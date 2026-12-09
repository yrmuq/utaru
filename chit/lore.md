## Required Behavior

- Run all account profiles within a single deployment container. Isolate their CLI homes and keyrings, and enforce workspace access outside the CLI process so a shell follows the same rules as an agent.
- Assign projects independently of their chat account. Reassignment changes where new chats start and retains the original account of existing chats. The unassigned group has no writable account.
- Filter project chat history by the assigned account in the sidebar. The all-accounts toggle reveals chat histories from previous assignments without changing ownership or webhook routing.
- Only a session for the assigned account and selected project receives a writable Landlock rule. Every other project is visible read-only. Reassignment and rename automatically close idle open chats and project shells (`new`/`resume`/`shell`) first, while active work, Remote Control, and project deletion still require closing or finishing live sessions so stale rules cannot be used.
- Give each project session read-only access to that project's uploads folder. Preserve a deleted project's attachments outside the paths granted to active sessions so reusing its name cannot expose old uploads.
- A project rename changes the actual directory and its saved workspace metadata across account histories. Project deletion removes its local chats, including archives, across all profiles.
- Deleting an account requires its exact display name. It removes the account's local home, credentials and automation history, and unassigns its projects while preserving their folders. Never reissue a deleted account's UID.
- Download official provider executables at runtime. Keep executable packages outside published image layers.
- Install a missing CLI on first use. Update an installed CLI only through the sidebar, with native automatic updates disabled in managed sessions.
- Keep account sign-in codes and callback addresses out of chat messages, history, and terminal WebSockets for sign-in cards. Run the provider sign-in in the selected account's sandbox.
- Use Codex device authorization for the Utaru sign-in card so users can complete sign-in when their browsers cannot reach the container's loopback callback.
- Enforce quota retry delays per account on the server. Manual refresh and the Antigravity sign-in fallback must use the same limit as automatic refresh.
- Keep header usage aligned with the sidebar's configured right edge on desktop (`> 680px`), including while the sidebar is collapsed; on narrow mobile viewports (`<= 680px`), place header usage directly beside the title instead.
- Retry quota automatically only for connection failures. Exhausted connection retries require a click or window activation. Unclassified quota errors allow a manual retry after a ten-minute cooldown. Other quota errors stay stopped until the container restarts.
- Redeem a saved Codex reset only after explicit confirmation for the selected account. Reuse the request ID when the outcome is uncertain so a retry cannot spend a second reset.
- In CLI view, use each account's native CLI theme as the source for the interface theme and persist selections in the provider's config. The Utaru chat view has one separate theme preference for both providers.
- Remember the resolved theme of the last chat in the browser so the inactive interface can restore it before fetching account data.
- Discover shared skills directly from `/skills` using the Codex admin directory and each Antigravity account's discovery manifest. Grant the account group read access to imported skills with a POSIX ACL. Keep personal skill directories and custom manifest entries.
- Serve both providers through `/api/webhook`. New jobs follow the current project assignment. Resumed UUID chats use their original account and workspace access. Prevent workspace mutations while a job is queued or running.
- Resolve webhook model fallbacks against the selected account's catalog before sending a prompt. Keep model selection inside that account and preserve the requested reasoning level across candidates.
- Enable native Remote Control only on explicit project action, scoped to the project's assigned account and workspace rules. Independent project connections must not stop each other when toggled.
- Reap idle background terminals after 24 hours without user or agent activity. Keep active tasks and pending approval requests running.
- Update chat activity from provider lifecycle events. Raw terminal input can be draft text or a menu key and must not start a working indicator.
- Mark finished chats unread only while no focused browser tab is viewing that chat. Persist the marker per account and project until a browser opens the chat.
- Switch chat views by resuming the same provider conversation ID in its original account and workspace. Complete the active turn before switching, and keep the original view available if the new connection fails.
- Shared integrations and the credential vault are always enabled and grant all account UIDs access to configured MCP servers, GitHub identities, SSH connections, and API secrets without exposing passwords, keys, or token values inside account sandboxes. Local MCP commands run in the calling account’s sandbox.
- Authenticate web and mobile clients with Utaru's built-in session cookies and revocable device tokens (`scrypt` password hashes, optional TOTP 2FA with replay-checked steps and single-use recovery codes, and per-IP rate limiting) instead of HTTP Basic Auth. An empty `UTARU_WEB_PASSWORD` requires browser first-run setup rather than granting unauthenticated access. The Android client enforces HTTPS for public hosts while allowing HTTP (and defaulting omitted schemes to `http://`) for private LAN, `.localhost`/`.local`/single-label, and VPN/CGNAT IP ranges.
- Keep Firebase Service Account private keys strictly on the server while serving only public Firebase Android client fields to authenticated devices so one public APK works dynamically across independent Utaru instances; deliver `ntfy` topic credentials only to authenticated device clients.
- Split `dev` draft builds in CI by changed component (`server` vs `android`), building `amd64`-only Docker images for `dev` drafts (while keeping `amd64` and `arm64` for stable releases) and carrying forward unchanged artifacts on the `dev` draft unless missing.
- `AntigravityChat` exposes an instant `turbo` shield mode (answering `allow_once`) and intercepts/provides project-scoped "Always allow" rules persisted in SQLite (`project_permissions`) with per-project reset in Settings.

## Compatibility Workarounds

- Start with Docker's default profiles and require Landlock ABI 3 or newer. Keep the Codex daemon per terminal and inherit filesystem isolation from Utaru. Changes to Codex approval policy must leave that outer isolation in force.
- Set `TMPPREFIX` within the sandbox's writable runtime directory. Zsh uses it for heredocs and defaults to `/tmp/zsh` even when `TMPDIR` is set.
- Send LF for Shift+Enter in Codex and Antigravity chat terminals. The CLIs use it for draft newlines, while the browser terminal can otherwise send the same bytes as the submit key.
- Register clipboard shortcuts and Shift+Enter in the same xterm keyboard handler. Registering another handler replaces the previous one and can send raw Ctrl+V to Codex.
- Identify Utaru in the Codex app-server `initialize` request. Codex 0.174 rejects `--startup-client-info` at ordinary app-server startup.
