## Required Behavior

- Run all account profiles within a single deployment container. Isolate their CLI homes and keyrings, and enforce workspace access outside the CLI process so a shell follows the same rules as an agent.
- Give account sessions read-only access to `/var/lib/dpkg` so agents can inspect installed packages without granting access to the rest of `/var`.
- Assign projects independently of their chat account. Reassignment changes where new chats start and retains the original account of existing chats. The unassigned group has no writable account.
- Filter project chat history by the assigned account in the sidebar. Always show all histories for unassigned projects because no account matches the filter. The all-accounts toggle (`showAllChats`, persisted in server preferences) reveals chat histories from previous assignments without changing ownership or webhook routing. On container startup (and manually from Settings), scan each account for hidden or damaged on-disk chats (missing index rows, missing project folders, empty workspaces, or corrupt `terminal-ui.json`) and prompt after login to restore them to a chosen project.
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
- Retry connection failures, temporary service errors, malformed replies and empty usage results up to five times, retaining the last known percentages as stale. Exhausted retries require a click or window activation. Unclassified quota errors allow a manual retry after a ten-minute cooldown. Other quota errors stay stopped until the container restarts.
- Send one reset alert per account for simultaneous resets. Skip unused 5h windows and require a fresh weekly balance at or above the configured threshold to avoid alerts when the account cannot work.
- Redeem a saved Codex reset only after explicit confirmation for the selected account. Reuse the request ID when the outcome is uncertain so a retry cannot spend a second reset.
- In CLI view, use each account's native CLI theme as the source for the interface theme and persist selections in the provider's config. The Utaru chat view has one separate theme preference for both providers.
- Remember the resolved theme of the last chat in the browser so the inactive interface can restore it before fetching account data.
- Restrict the composer picker to shared skills under `/skills` and resolve selections against the server catalog before sending native Codex skill inputs. Personal skills belong to the account.
- Only offer message editing for the first user input of a turn with provider-side history revert. Reverting changes conversation context, so leave project files intact.
- Discover shared skills directly from `/skills` using the Codex admin directory and each Antigravity account's discovery manifest. Grant the account group read access to imported skills with a POSIX ACL. Keep personal skill directories and custom manifest entries.
- Serve both providers through `/api/webhook`. New jobs follow the current project assignment. Resumed UUID chats use their original account and workspace access. Prevent workspace mutations while a job is queued or running. Antigravity webhook jobs support `mode: "turbo"` (`--dangerously-skip-permissions`), always allow reading shared skills (`read_file(/skills)`, `read_file(/opt/utaru/scripts/agent-skills)`) in non-turbo runs, and accept per-request `allowMcp` (`allow_mcp`) and `allowCommands` (`allow_commands`, including `"read-only"` preset) via one-shot `--settings` `permissions.allow` without modifying persistent `settings.json`.
- Resolve webhook model fallbacks against the selected account's catalog before sending a prompt. Keep model selection inside that account and preserve the requested reasoning level across candidates.
- Enable native Remote Control only on explicit project action, scoped to the project's assigned account and workspace rules. Independent project connections must not stop each other when toggled.
- Reap idle background terminals after 24 hours without user or agent activity. Keep active tasks and pending approval requests running.
- Update chat activity from provider lifecycle events. Raw terminal input can be draft text or a menu key and must not start a working indicator. Keep chat WebSockets alive with server ping/pong and client ping/sync resync on visibility/online/state-mismatch, handle terminal Codex error/status events and `thread/read` health checks, and enforce cancel/stall recovery watchdogs (restarting hung `agy acp` cleanly via `session/load` with replay suppressed) so chats never stick indefinitely in `working`.
- Mark finished chats unread only while no focused browser tab is viewing that chat. Persist the marker per account and project until a browser opens the chat.
- Switch chat views by resuming the same provider conversation ID in its original account and workspace. Complete the active turn before switching, and keep the original view available if the new connection fails.
- Keep shared integrations available to every account through the broker so passwords, keys and tokens stay outside account sandboxes.
- Run local MCP commands inside the calling account’s sandbox to enforce the same project restrictions as shell commands.
- Give each web chat its own broker socket and randomize non-listable shell socket paths so clearing environment variables cannot bypass vault approvals.
- Keep vault prompts distinct from provider approvals. Honor the selected turbo mode and saved project grants, including GitHub and MCP scope grants.
- Use built-in login with bounded scrypt concurrency, replay-checked TOTP and single-use recovery codes to protect the single owner account.
- Apply per-IP and global rate limits to authentication changes and immediately terminate affected web and mobile sessions upon revocation or password changes.
- Preserve first-run setup when no web password is supplied. Safe mode requires the logged setup code even for local clients to prevent unclaimed deployments.
- Trust proxy headers only from private, loopback and CGNAT peers to support Nginx Proxy Manager and KeenDNS without trusting arbitrary clients. Send HSTS over HTTPS.
- Require HTTPS in Android for public hosts. Permit HTTP by default only on local, private and supported VPN addresses so local servers remain accessible.
- Keep emergency 2FA recovery local to the container administrator. Revoke sessions and device tokens together with recovery codes so old clients cannot retain access.
- Keep Firebase Service Account private keys strictly on the server while serving only public Firebase Android client fields to authenticated devices so one public APK works dynamically across independent Utaru instances; deliver `ntfy` topic credentials only to authenticated device clients.
- Build the server and Android client independently for development because either component can change without the other. Carry forward only a verified unchanged artifact and rebuild anything missing.
- Check Android signatures against the original release certificate to allow upgrades without reinstalling or losing local data.
- `AntigravityChat` exposes an instant `turbo` shield mode (answering `allow_once`) and intercepts/provides project-scoped "Always allow" rules persisted in SQLite (`project_permissions`) with per-project reset in Settings.
- Resolve clock times using the container time zone, rolling past times to tomorrow. Relative timers must keep their duration across a date boundary.
- Queue scheduled messages in their original chat, reopening it if necessary, so a timer never steers the active turn.
- Mark messages missed during downtime and show the clock warning instead of replaying overdue instructions.

## Compatibility Workarounds

- Build actionlint from source with a patched Go toolchain because the upstream v1.7.12 binaries embed an outdated standard library. Reconsider using prebuilt binaries once both architectures pass the release scan.
- Keep Ubuntu's bundled Pebble out of the runtime image. Utaru starts Node directly and does not need a second service manager with its own embedded Go library.

- Start with Docker's default profiles and require Landlock ABI 3 or newer. Keep the Codex daemon per terminal and inherit filesystem isolation from Utaru. Changes to Codex approval policy must leave that outer isolation in force.
- Set `TMPPREFIX` within the sandbox's writable runtime directory. Zsh uses it for heredocs and defaults to `/tmp/zsh` even when `TMPDIR` is set.
- Send LF for Shift+Enter in Codex and Antigravity chat terminals. The CLIs use it for draft newlines, while the browser terminal can otherwise send the same bytes as the submit key.
- Register clipboard shortcuts and Shift+Enter in the same xterm keyboard handler. Registering another handler replaces the previous one and can send raw Ctrl+V to Codex.
- Identify Utaru in the Codex app-server `initialize` request. Codex 0.174 rejects `--startup-client-info` at ordinary app-server startup.
