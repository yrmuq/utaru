<div align="center">
  <img src="assets/logo.webp" alt="" width="144" height="144">
  <h1>Utaru</h1>
</div>

---

> [!NOTE]
> Utaru is in active development. Bugs and outdated settings can affect existing installations. Use **Settings → Reset permissions** to clear saved project approvals.

> [!WARNING]
> Utaru is an unofficial wrapper for Google Antigravity CLI and OpenAI Codex CLI.
> The Docker image contains neither provider’s CLI executable. Utaru downloads them from their providers into persistent storage at runtime.

---

Utaru is a self-hosted web terminal for Antigravity CLI and Codex CLI. A Node.js server and xterm.js let you resume work from another device while keeping account credentials isolated in one Docker deployment.

<table align="center"><tr><td align="center"><img src="assets/screenshot-dark.webp" alt="Dark Theme"><br>Dark Theme</td><td align="center"><img src="assets/screenshot-light.webp" alt="Light Theme"><br>Light Theme</td></tr></table>

---

## Features

- Connect native clients through the [versioned owner API](docs/native-api.md) for chats, files, account management, integrations and security settings.
- Attach files and shared skills to immediate or scheduled messages. Click a photo in a draft or chat to zoom, browse the other images and download the original.
- Open project links directly from chat. HTML previews run local JavaScript in isolation. Keep scripts, styles and images inside the project. External dependencies and JavaScript network requests are blocked.
- Use the sidebar filter to reveal subagent chats. Utaru permanently removes inactive subagent chats after two days by default, including existing chats. Change **Settings → Main → Keep subagent chats for** or select **Forever** to disable cleanup.
- Apply shared Markdown rules to Codex and Antigravity automatically, with per-project and per-bot overrides.
- Answer native questions and edit supported Codex turns while leaving project files intact.
- Use the Android client for multiple servers, biometric access and chat notifications.
- Add multiple Antigravity and Codex accounts from the Utaru chat area, with installation progress and download speed on first use.
- Move projects between accounts and lists. Moving or renaming a project closes idle chats and project shells. Existing chats keep their original accounts.
- Switch between chats and terminals in the project sidebar while their processes continue in the background. Idle background terminals close after 24 hours. Active tasks keep running, with WebSocket heartbeats and provider hang recovery.
- Check limits and reset times for all accounts in the header. If a refresh fails, open the error to copy its details, see the last known limits and check when you can retry.
- Enable weekly and five-hour reset alerts separately in **Settings → Notifications**. Both default to on. The server checks in the background, combines simultaneous resets, and suppresses unused five-hour windows and five-hour alerts below the weekly balance threshold (default 5%).
- Rename, archive, restore, or delete saved chats through the sidebar, and recover unlinked or damaged chats automatically at startup or via **Settings → Recover chats**.
- Authorize GitHub (`gh`), MCP servers, SSH hosts, and API secrets per project through blue Vault confirmation cards, with **Always allow** (and **Allow all** for GitHub and MCP servers) plus **Turbo** mode for Antigravity.
- Run Antigravity and Codex jobs from n8n or another HTTP client through one token-authenticated webhook.
- Create, import, edit and export shared skills and plugins in Settings. Restore deleted packages for 30 days.
- Choose Vault access, shared skills and plugins for each project and review denied requests in the security journal.
- Create bots with separate chats, projects, webhook tokens and GitHub monitors for each task.
- Each project account can write to its selected workspace. Other workspaces are read-only in the terminal.
- Rename a project and update the saved chat paths. Deleting a project removes its local chats from all accounts, including archives.
- Manage built-in sign-in, optional TOTP two-factor authentication, active browser sessions, and revocable mobile device tokens under **Settings → Security**, plus mobile/background notifications under **Settings → Notifications**.
- English and Russian, with graphite dark, light, silver and custom INI themes.

---

<details>
<summary><h2>Controls &amp; Shortcuts</h2></summary>

| Input | Action |
| --- | --- |
| **Add account** | Add an Antigravity or Codex account and choose its name, avatar and accent color. |
| **Sign in** | Open the account card in the Utaru chat area. For Codex, sign in with ChatGPT and enter the one-time code on OpenAI’s page. For Antigravity, choose a sign-in method and paste the authorization code in the card. |
| **+** in an account header | Create a project assigned to that account or create an unassigned project from **Unassigned**. The button is always visible in empty groups and appears on hover or keyboard focus in groups with projects. |
| **⋯** beside an account | Open account actions. **Edit account details** changes the name, avatar and accent color. Deletion requires the exact account name, removes its local chats and credentials, and moves its project folders to **Unassigned**. |
| Account, list, project or **Bots** | Click the name to expand or collapse the group. |
| Drag an account header | Move the account above, below, or between other accounts. The account menu also has move controls. |
| Drag a project | Drop it above or below a project in the same group to reorder it. To change groups, release it over the highlighted destination. Accounts use their own colour and lists use grey. Press **Esc** to cancel. |
| Filter beside the search icon | Show chats and archives from every account. Chats from another account display their owner's avatar. |
| **+** next to a project | Open a new chat with its assigned account. |
| **Terminal** in **Settings** | Pick an assigned project and open its terminal. |
| **Settings** | Set the terminal font, chat and terminal font size and width, theme, language, and interface scale. |
| **Appearance** in **Settings** | Choose a theme or follow the system with separate light and dark themes. New chats use the Utaru conversation view. Turn on **Show account provider** to add Codex or Antigravity beside account names. **Proxy button in the header** shows an Xray shortcut beside **+**. Both options start off. |
| Font and theme menus | Hover over an option to preview it and select it to keep your choice. |
| **Chat detail** in **Settings** | Show all Utaru chat activity, group it between agent messages (the Compact default), or group it by task and display only the final reply. Your messages are visible in every mode. |
| Chat title | Utaru uses the first 15 characters of the first accepted message for new chat names. Hover over a shortened heading to see the full saved name. You can rename a chat at any time. |
| Live status | Scroll up to read previous messages while the current action stays above the draft. Select the status to expand available steps. Use the down arrow to follow the latest response. |
| Controls beneath the draft | Set approvals with the shield. Open the model menu to choose a model and reasoning level. Changes made during a turn apply to the next message. |
| **+** in the Utaru composer | Attach up to eight images, text files, archives, PDFs, Office or OpenDocument files, audio clips or videos. Select **Range** to request pages, a sheet or cells, or a time interval. The provider receives the original path and the selection. Actual range support depends on the provider and model. The agent can still read the entire file. |
| Attachment limits | Attach up to 8 files. Each image can be up to 16 MB, text up to 200 KB and other supported files up to 32 MB. The complete request, including Base64 encoding, must fit in 64 MiB. Utaru stores originals in the project's uploads folder at dispatch. Duplicate names receive a suffix. |
| **Approval mode** in an Utaru conversation | For Antigravity, choose `Ask me`, `Auto`, `Accept edits`, `Plan`, or **Turbo** (instant auto-approve without persisting always-allow rules). For Codex, choose `Ask me`, `Codex auto-review`, or `No confirmations`. Project-level **Always allow** rules can be cleared anytime in **Settings → Reset permissions**. Utaru's workspace isolation applies in every mode. |
| **Vault confirmations** | Blue confirmation cards appear when an agent invokes shared GitHub (`gh`), MCP tools, SSH, or API secrets. Grant once, **Always allow** for the project, **Allow all** (all `gh` commands or all tools of an MCP server on the project), or deny. Skipped in `Turbo` / `No confirmations`. |
| **Recover chats** in **Settings** | Review hidden or damaged chats found at startup, assign them to a project or permanently delete unwanted chats. The scan lists skipped accounts. Bulk recovery shows progress and lets you retry failed items. |
| Clock beside **+** | Schedule a message by server time or timer. Check the date and time zone before saving. Changing only the text preserves the exact time of a pending message. Use a timer when the clocks skip or repeat an hour. |
| Top edge of the Utaru composer | Drag the edge, or focus it and use **↑** and **↓**, to set the starting height. The field grows with the draft and returns to that height after sending. |
| **Send** while busy | **Send** can steer a running Codex turn. **+1** above **Send** queues a message for the next Codex turn. Antigravity queues follow-ups while busy. |
| Reopen a chat | Utaru verifies the account and project before showing a saved preview while the CLI reconnects. You can type and send immediately. New messages wait for the provider. A failed connection or a previous paused queue requires manual resumption. Use the history button to load earlier turns in batches of 25. |
| Queued messages | Edit text, files, ranges and skills in place. The editor restores the previous draft when closed and resumes the queue if it paused it. Before switching chats, discard the edit or stay to save it. Send a selected message now to steer Codex or confirm interruption when steering is unavailable. The remaining items keep their order. |
| **Resume queue** | Unsent messages survive a restart, stop or failed turn. Resume them explicitly after reopening the chat. Each chat can hold 20 messages with up to 64 MiB of serialized data. |
| Chat status | The main status bar combines connection state, current activity and time spent on it. Expand a grouped action to inspect the details. Each pane tracks its own connection and provider state. A long silence reports the time since the last update. A retry appears only when the provider reports it. |
| Subagents | Expand the activity summary to view names, tasks, elapsed times, approval waits and results when reported. Select an indexed child to open it in Split View on desktop or in the main pane on mobile. |
| Timer above the composer | Click the elapsed time, then **Stop** to interrupt the current turn. |
| Message formatting in Utaru | Render Markdown with GitHub-style tables, task lists, and strikethrough, alongside sanitized HTML. |
| **CLI** beside a native command | Temporarily open the conversation in the terminal. Reopen the chat to return to Utaru. A busy chat switches once its current turn ends. |
| Scroll in chat | New replies follow the bottom until you scroll up. Scroll back to the end or click **↓** to follow again. |
| Chat row | Resume the saved chat through its original account. A filled dot marks completed work until you view the chat. |
| **Shift+Enter** in a chat | Insert a line break in the draft. |
| Account usage in the header | Click the card to refresh. When refresh fails, the last known percentages are marked **Outdated**. Open the error to copy its details or check the next retry. |
| Press and hold a supported Codex usage card or press **Shift+Enter** on it | View available saved resets. Choose **Use reset** and confirm to redeem one for that account. |
| Link in a chat or terminal | Open the HTTP or HTTPS address in a new browser tab. |
| **⋯** beside a project | In project settings, choose a destination under **Accounts** or **Lists**, or select **Purgatory** to unassign the project. Select **Save** to apply the move. You can also manage access to tools, skills and plugins, or delete the project. |
| **⋯** beside a chat | Open the menu without switching chats. Rename, restart, open in Split View, archive, restore or delete the chat. Click **⋯** again to close the menu. |
| Chat and terminal width | The field shows the automatic width until you choose a fixed maximum in pixels. Clear it to use all available width. |
| **Settings → Dev** | Click the logo in **About** five times to show this tab. **Old values** applies the earlier sizes and 830 px limit. **New values** restores current sizes and automatic width. Both keep your other options. |
| Interface scale (%) | Resize panels, menus and dialogs from 80% to 150%. The scale is saved in this browser. Use the separate font-size control for terminal text. |
| **Theme** in **Settings** | Choose an Utaru theme in the Utaru view or a native theme for the active account in CLI. Browse dark themes first, then light and adaptive themes. |
| **↑** and the available CLI version | Update that CLI. The button gives way to a progress bar during the update. |

Idle chats and project shells close automatically when moving or renaming a project. Finish or close active tasks, Remote Control, or open terminals before deleting a project.

Utaru applies account palettes immediately and improves the contrast of low-contrast text in the browser. A running Codex CLI can keep its current syntax highlighting until its next launch. The built-in Codex presets follow [Codex CLI 0.173.0](https://github.com/openai/codex/tree/rust-v0.173.0/codex-rs/tui).

</details>

---

## Installation &amp; Usage

### Architecture &amp; Format Support

| Architecture | Status |
| --- | --- |
| x86_64 | ✅ |
| arm64 | ✅ |

### Release Scheme

Manual releases follow the most significant program change since the previous stable release. Breaking changes increment the major version, backward-compatible features increment the minor version, and fixes alone increment the patch version. Eligible dependency and security updates can also ship as weekly patches.

Each stable release publishes a multi-platform GHCR image and a signed Android APK. See the [latest stable release](https://github.com/yrmuq/utaru/releases/latest) and [all releases](https://github.com/yrmuq/utaru/releases).

### Docker / Self-Hosting

Download [compose.yaml](compose.yaml) to a Docker host with Landlock ABI 3 or newer. For a new installation, run these commands in the same directory. To customize the defaults, first save a copy of the [environment template](.env.example) as `.env`.

```sh
docker compose pull
docker compose up -d
```

Open [http://127.0.0.1:7681](http://127.0.0.1:7681). If `UTARU_WEB_PASSWORD` is empty on first launch, Utaru prompts you to create the owner username and password in the browser; if set, it seeds the initial credentials in `/core/utaru.sqlite`. Set `SAFE_MODE=true` to require a one-time setup code logged on container startup before first-run account creation. Manage password updates, optional TOTP 2FA with recovery codes, active sessions, and mobile device tokens under **Settings → Security**.

If you lose your authenticator, use a single-use recovery code with your password. If recovery codes are also unavailable, run `docker compose exec utaru utaru-reset-2fa` on the Docker host and type `RESET`. This disables 2FA and revokes all sessions, device tokens and recovery codes. Sign in with your existing password and set up 2FA again.

To expose Utaru on a domain over HTTPS (for example via **Nginx Proxy Manager** with DuckDNS or **KeenDNS** in cloud mode), proxy traffic to `127.0.0.1:7681`, enable WebSocket upgrades, and forward `Host` and `X-Forwarded-Proto: https` headers so origin checks and `Secure` session cookies work properly.

The [native API](docs/native-api.md) requires HTTPS and WSS. Keep the upstream HTTP port private. Configure the reverse proxy to overwrite forwarded headers, pass `Authorization` and disable caching for authenticated traffic. Browser sessions and existing Android tokens continue to use their original routes.

Set `UTARU_TZ` to an IANA timezone such as `Europe/Moscow` to set the service and terminal timezone. The image includes `gh`, Git LFS, `mise`, `uv`, Node.js with `npm` and `npx`, diagnostic tools including `ss` and `lsof`, and headless Chromium with Playwright and Chrome DevTools MCP. The default browser MCP is registered in the account's CLI config on first launch.

Agent shells also include `actionlint`, `yamllint`, Mike Farah's `yq`, PyYAML, Pillow, ImageMagick, `rsync`, and `socat`.

Additional agent tools include `ast-grep`, `hadolint`, `shfmt`, `dos2unix`, Ninja, `zip`, `zstd`, `xxd`, `xmlstarlet`, `rsvg-convert`, `optipng`, `jpegoptim`, WebP tools, GnuPG, Poppler, `qpdf`, `redis-cli`, `strace`, `websocat`, and `skopeo`.

For Linux GUI development, the image includes Wayland and xkbcommon development files, the xkbcommon X11 library, Sway, `grim`, `wtype`, `gdbus`, Xvfb, `x11-utils`, and Noto core fonts. Both architectures include `wlrctl`.

Agents can inspect installed packages with `dpkg-query`. The sandbox grants read-only access to `/var/lib/dpkg`.

Utaru uses Docker's default security profiles. It checks Landlock at startup and applies filesystem restrictions before launching each account's processes. Codex uses this outer isolation and keeps its approval prompts. Keep Docker's `no-new-privileges` option enabled.

| Container Path | Purpose |
| --- | --- |
| `/core` | Account registry, CLI binaries, and separate account folders such as `agy-1`, `agy-2` and `codex-1`. |
| `/projects` | Shared workspace folders. Set `UTARU_PROJECTS_PATH` to an absolute host directory to copy existing projects in manually. Use a filesystem with POSIX ACL support. Utaru assigns each account a unique UID and manages project access when you drag between accounts. |
| `/skills` | Shared skills for both CLIs. Use the `skills` volume or set `UTARU_SKILLS_PATH` to an absolute host directory. Put each skill at `/skills/<name>/SKILL.md`. On a writable volume with POSIX ACL support, Utaru grants its account group read access at startup and when opening a session. With `/skills:ro`, Utaru leaves permissions unchanged. Grant group `1000` read access to files and read and traversal access to directories on the host. |
| `/plugins` | Shared plugins, writable by Utaru and read-only for agent sessions. Use the `plugins` volume or set `UTARU_PLUGINS_PATH` to an existing absolute host directory readable by UID 1000. |
| `/builds` | Project builds under `apps/<project>` and private caches under `cache/<tool>`. The default host folder is `./builds` next to the Compose file. Override it with `UTARU_BUILDS_PATH`. |
| `/utilities` | Common binaries, runtimes and shared software installed once per name and version under `versions/`. |
| `/terminal` | Shared appearance directory. Defaults to `./terminal` next to `compose.yaml`. Set `UTARU_TERMINAL_PATH` to choose another host directory. Utaru creates `fonts/` and `themes/` at startup. |
| `/uploads` | Original chat attachments in one folder per project. Set `UTARU_UPLOADS_PATH` to manage them from a host directory. Agents can read their current project's files at `$UTARU_UPLOADS_DIR`. |
| `/shared` | Persistent file exchange for all projects and bots. Both Compose configurations use a named volume by default. Set `UTARU_SHARED_PATH` to a dedicated absolute host directory with POSIX ACL support to exchange files directly with the host. |

**Build storage on upgrade.** Update the Compose configuration as well as the image. Existing deployments without the dedicated `/builds` mount keep their old builds in place. On the first start with persistent `/builds` and `/utilities`, Utaru checks assigned projects and account folders. This update also checks installations that completed the first import. The startup page and container logs show the current stage, progress, elapsed time and a time estimate once copying starts. Wait for the page to refresh automatically. The Docker health check uses `/livez` to detect a responsive process. Wait for `/healthz` to return 200 before sending work.

This upgrade scans existing installations once more, including projects without an assigned account. Utaru checks ignored Cargo, Android and AppImage builds, account workspaces, temporary Cargo output, package caches and supported Rust, Java, Gradle and Android tools. It skips separately mounted projects. When a Cargo directory also holds settings, only identified build profiles are eligible. Mixed data and databases stay in place.

Utaru checks the copy before replacing the original. Recovered files from unassigned projects keep their old paths through links and follow project assignments and renames. Project tools stay separate from shared installations. Two toolchains with the same version and different components get separate copies. Allow space for one verified copy at a time plus 128 MiB for other writes. An incomplete import retries on restart.

Open **Settings → Data → Disk usage** to check the last transfer, compare directory sizes, and expand the project and account breakdowns. Free space refers to the disk containing `/core`. Sizes appear as each folder finishes. The percentage counts top-level folders, so a large folder can take longer than the others combined. A dash means the size is still unknown. Select **Refresh** to retry or rejoin an ongoing scan. Totals include data outside the listed projects and accounts. Links do not count their targets twice.

Under **Settings → Main**, set separate retention periods for build output and disposable caches. Both default to seven days. The hourly check respects existing choices, including disabled cleanup. It skips active work, recent files, installed tools, Gradle distributions and recovered project directories. At 20 GB free or less the sidebar shows a warning. At 10 GB or less Utaru runs an extra check for expired files, at most once every 15 minutes. Low space never blocks a new task.

In **Settings → Data**, preview eligible sizes, then choose which categories to clear. Utaru checks for changes again before removal. **Installed tools** shows versions, sizes and projects that requested each version through Utaru. References found in project settings appear separately. Older use outside Utaru may have no record. Removing an unused shared version requires confirmation. Linked copies stay in place. Each account gets separate build space under the project and separate caches for bot and interactive use.

Use `$UTARU_TASK_DIR` for disposable work that ends with the task. The session keeps a separate temporary directory until its process exits. Use `$UTARU_BUILD_DIR` for reusable test environments and custom build systems. With build storage mounted, project sessions can write CLI state and settings in the account but cannot create new directories directly under `$HOME` or populate old build folders there. Temporary files, Python bytecode and the Node.js compile cache use project storage. Use `$XDG_CACHE_HOME` for other private caches.

Cargo and Gradle output is redirected automatically. Set `UTARU_IN_TREE_BUILD=1` for Gradle packaging scripts that depend on fixed paths. Custom scripts can still explicitly write to a writable project. Moving files between directories on the same disk does not free space unless duplicate copies are removed.

Run `utaru-tool install NAME VERSION COMMAND [ARG...]` for relocatable software. The command runs in the requesting session with `$UTARU_TOOL_DIR` as its destination. Concurrent requests for the same version wait for the first installer. The command prints the shared directory. Only install software safe for all accounts. Verify its origin and contents before use. Keep credentials and configuration outside the package.

Use the same `/shared` mount for both areas. The host can exchange files directly with each directory. The mount must support POSIX ACLs.

- `/shared/public` is readable by all projects and bots. Writable sessions can change and delete files here. In Utaru chat, use `[Report](/shared/public/report.pdf)` to open a file or `[Download](/shared/public/report.pdf?download)` to save it. Encode spaces as `%20`. Links require sign-in.
- `/shared/private/<project>` is for private files such as keys, certificates and configuration. Each session gets its own project's directory with the same write restrictions as the project. Bots have no access by default. Enable **Access the task project’s private folder** under **Permissions** for a trusted bot. The grant applies to each task’s own project. Private files are never served through chat links. Agents with access can still copy their contents.
- Renaming a project moves its private directory. Deleting the project archives it under `/shared/private/.archive/<deletion-id>/<project>` for recovery from the host. A new project with the same name starts with an empty directory.

At the first upgrade, Utaru keeps existing `public` and `private` directories in place and moves other entries into `public`, adding a numeric suffix on collisions. Old file links still resolve inside `public` except for reserved paths. The viewer blocks hidden paths, symlinks and hard-linked files. Use the new paths for subsequent transfers. Host users in group `1000` can browse both folders. Utaru sets default ACLs for this group. Moved files and keys created with restrictive permissions such as `0600` retain their private file modes and may require host-side permissions for another account.

Renaming a project moves its uploads folder with it. When a project is deleted, Utaru preserves its attachments under `/uploads/.archive/<deletion-id>/<project>` for recovery from the host.

Utaru copies missing bundled fonts into a writable font directory at startup. Add `.woff`, `.woff2`, `.ttf`, or `.otf` files to `/terminal/fonts` and reopen **Settings** to refresh the font list.

Put each custom theme in a folder containing a matching INI file under `/terminal/themes/<Name>/<Name>.ini` starting with `theme = Black` or `theme = White`. Omitted colors resolve from the chosen dark/light base, and optional `background_image` / `background_mode` (`stretch` or `tile`) lines apply a theme background image. Reopen **Settings** to refresh the Utaru theme list.

#### Optional outbound proxy

Use [utaru.yml](utaru.yml) in place of `compose.yaml` to route Utaru, account shells, bots and integrations through one connection. It contains both services. Keep your existing Compose project name, volume names and bind paths when switching. Stop the previous Utaru service before moving its published port. To include the file from a parent Compose project, save it next to the parent file and add this entry.

```yaml
include:
  - utaru.yml
```

Run `docker compose pull` and `docker compose up -d` from the parent project. For standalone use, add `-f utaru.yml` after `docker compose` in each command. The Linux Docker host needs `/dev/net/tun` and nftables support. Only `utaru-proxy` receives the TUN device and `NET_ADMIN`. It publishes the web port and shares its network with `utaru`. The helper has no public control port. Attach any additional reverse proxy networks to the helper.

1. Open **Settings → Proxy**, select the connection type and click **Install**. All three types use Xray-core. Utaru downloads the official Linux build from GitHub and verifies its SHA-256 digest. Updates and rollback require manual confirmation with the connection disconnected.
2. Enter SOCKS5 or HTTP(S) credentials, paste a share link or configure VLESS, VMess, Trojan or Shadowsocks manually. The form supports Vision, REALITY and XHTTP. Advanced profiles accept a single Xray client outbound. Utaru manages listeners, DNS and routing. Use only trusted profiles and subscriptions.
3. Click **Connect**. Utaru checks the tunnel over HTTPS at `www.cloudflare.com/cdn-cgi/trace`. If that check fails or the domain is excluded, it tries `1.1.1.1/cdn-cgi/trace` unless that address is excluded too. Keep at least one check destination available. The status shows the exit IP, country and elapsed time, or the cause of the failed check. The default check interval is 60 seconds.
4. Under **Routing**, choose failover in list order or by measured latency. Automatic return to the preferred server is optional. By default Utaru reconnects on startup, keeps local networks reachable and blocks direct internet traffic during an outage. **Disconnect** deliberately restores direct access. Change connections between tasks when possible, as existing streams may break.
5. Under **Notifications**, select proxy alerts. Alerts may be delayed while external traffic is blocked. The local log keeps the last 100 events.

By default, public address lookups use DNS over HTTPS via the proxy to Quad9 at `9.9.9.9`. Resolving the upstream server and local names uses the system resolver. IP and CIDR exclusions apply at the network layer. Domain exclusions require a visible hostname. Proxy transport limits still apply, including lack of general UDP forwarding on HTTP proxies.

A subscription accepts a public HTTPS URL without redirects and a list of links (plain text or Base64) or JSON outbounds. Choose a refresh interval or refresh manually. A failed refresh keeps the previous list. The private `utaru-proxy-data` volume contains installed binaries and a root-only state file with unencrypted connection secrets and subscription URLs. Protect backups accordingly. Replacing a profile requires entering its credentials again.

#### Updating Utaru

**One-time change for older installations.** `docker compose pull` leaves your Compose file unchanged. Replace the `image` line under `services.utaru` with the line below. Keep your project name, volume mappings and other settings.

```yaml
image: ghcr.io/yrmuq/utaru:${APP_TAG:-latest}
```

The new line ignores `UTARU_IMAGE`. Before switching, choose how to handle any existing override.

- To follow stable releases, including major upgrades, leave `APP_TAG` unset. You can remove the old `UTARU_IMAGE` entry.
- To stay on a [published version](https://github.com/yrmuq/utaru/pkgs/container/utaru), set only its tag in `.env`, for example `APP_TAG=v0.5.0`. Remove that line to resume tracking stable releases.
- To keep an exact digest or a custom registry, keep `UTARU_IMAGE` in `.env` and set `image: ${UTARU_IMAGE:?Set UTARU_IMAGE}` under `services.utaru` in a local `compose.override.yaml`.

Run these commands whenever you want to update to the selected image.

```sh
docker compose pull
docker compose up -d
```

Install or update the official CLIs at runtime. Codex uses [device code sign-in](https://learn.chatgpt.com/docs/auth#login-on-headless-devices) in the Utaru card. Enter the one-time code on OpenAI’s page and Utaru will pick up the result automatically. Device code sign-in must be enabled in ChatGPT security settings or allowed by the workspace administrator. Antigravity accepts its browser authorization code in the Utaru card.

The sidebar lists the installed CLI versions and available updates. Utaru checks for new versions after startup. Start an update once the provider finishes its work. A missing CLI is installed on first use.

The bottom row shows the installed Utaru version and any newer version on the same channel. Stable installations check GitHub Releases. Development installations check the published development image.

### Mobile App (Android APK) & Notifications

Download the signed `.apk` from the [latest stable release](https://github.com/yrmuq/utaru/releases/latest) (compatible with Obtainium updates) or the [release history](https://github.com/yrmuq/utaru/releases). The Android client supports switching between multiple Utaru servers (HTTPS public domains such as DuckDNS/NPM and KeenDNS cloud instances, as well as HTTP for local LAN and VPN IP ranges), one-time sign-in with per-device revocable tokens stored in Android Keystore, optional biometric lock, file/camera attachments, and deep-linking from notifications directly into the target chat.

Configure background alerts in **Settings → Notifications**:

- **Delivery channel:** **Direct (built-in)** maintains a background connection to Utaru while tasks are active or always-on background mode is enabled; **Google Firebase (FCM)** reads a read-only `firebase.json` supplied via `FCM_CONFIG_FILE` in Compose (`project_id`, `client_email`, `private_key`, `api_key`, `sender_id`, `app_id`, and optional `dev_app_id`), keeping the service account key on the server and exposing only the public Android client fields to authenticated devices; **ntfy** publishes to your configured `ntfy` topic, which the Utaru APK listens to directly in the background without requiring a separate `ntfy` app.
- **Detail level:** **Short** sends only the account, project, and status; **Full** keeps approval prompts short while including a result summary for finished tasks.

### Shared integrations & Vault

Open **Settings → Vault** to configure credentials shared across all Utaru accounts without exposing secrets inside agent sandboxes:

- **Authorized apps (GitHub):** Sign in to GitHub via device code so `gh` and Git over HTTPS on `github.com` work across every account.
- **MCP:** Add local or remote Streamable HTTP MCP servers (exposed with the `utaru-` prefix). Utaru automatically handles OAuth/Bearer auth and transparently recovers expired remote MCP sessions.
- **SSH:** Save host connections using either a password or a private key (with optional passphrase). Agents run commands via `utaru-ssh list` and `utaru-ssh <name> "<command>"` without ever seeing the password or key.
- **Secrets & tokens:** Save API keys or bearer tokens and execute HTTP(S) calls via `utaru-secret list` and `utaru-secret request <name> ...` with host-side substitution and response redaction.

Credentials are stored in `/core/shared-auth` with root-only file permissions. Each session uses a dedicated broker socket. Local MCP commands run inside the calling account’s sandbox.

For remote MCP, enter the Streamable HTTP URL and follow the authorization link when the server requests OAuth. If the service requires a registered OAuth client, use the redirect URL shown under **OAuth client settings**.

If a connected MCP server restarts, Utaru reconnects in the same chat. A request can wait up to 15 seconds for the connection to return. After that, Utaru drops the request and keeps trying to reconnect. If the server may have run a tool before the reply was lost, Utaru reports `UTR-695` and skips the automatic retry. Check the result before repeating the action.

### Account skills and memory

Utaru turns off personal cross-chat memory in Codex and in Antigravity versions that support this setting. The usual account skill and memory directories are read-only. Add reusable skills to `/skills` and grant access per project. Chat history, built-in tools, plugins and the memory window of each bot task are preserved.

**Startup cleanup permanently removes personal skills and memories from the managed account folders.** Move any skills you want to keep into `/skills` before upgrading. No archive is created.

Utaru also clears leftover Antigravity drafts at startup. After a successful turn, it removes only new account-owned `.md` and `.txt` drafts directly inside that conversation's scratch folder. Interrupted or failed turns keep their drafts until the next startup. The cleanup skips common project files, nested directories, Git worktrees, links and mounted data. The `/shared` exchange stays outside this cleanup.

### Project access and security journal

Choose access when creating a project or edit it later from the project menu. New projects start with all entries unchecked. On upgrade, existing projects keep access to the current catalog. Newly added integrations, shared skills and plugins require explicit selection. Built-in skills remain available.

- Choose GitHub, individual MCP servers, SSH connections and secrets. Agents can see restricted integrations and are instructed to avoid them. A blocked local MCP server advertises a placeholder tool so its command and credentials stay private. Discovery alone creates no alert.
- The broker denies requests before saved approvals or Turbo mode can take effect. For permitted integrations the usual confirmation rules apply. Removing access also clears related saved project approvals.
- Only selected shared skills and plugins are available to new sessions. Open chats refresh their environment when idle. A running operation can finish with the files and instructions it already received. Earlier messages remain in provider history.
- These controls cover Utaru Vault. They do not restrict unrelated network connections, credentials supplied independently or built-in provider tools.

Open the shield in the header to filter denied attempts by account, project or integration, inspect repeat times and return to the chat. The journal stores the tool and operation without arguments or credential values. **Settings → Security** controls retention (90 days by default) and optional automatic stopping (three denied requests in ten minutes per chat by default). A stop cancels the current operation. On a bot it also suspends that task until you resume it. **Settings → Notifications** can send phone alerts with five-minute suppression of identical repeats. Both alerts and automatic stopping start off.

### Chat previews

The server keeps text from up to 24 recent user messages and final replies per chat in its SQLite database, up to 256 KiB for each of the 128 most recently saved previews. Previews survive a container restart with the same data volume. They exclude tool output, reasoning and attachment files. Opening a chat for the first time after upgrading builds its preview. The provider's history replaces the preview once connected. Deleting the chat, project or account in Utaru also removes its previews.

### Manage skills and plugins

Open **Settings → Skills** or **Settings → Plugins**. Search by name, description or folder. Each card shows validation errors and the projects with access. Use **New skill** or **New plugin** to start with a template.

- Drop folders, ZIP archives or a standalone `SKILL.md` on the tab. You can also choose files or a folder. For GitHub, paste a repository or folder URL. Private repositories use the connected GitHub account. Select the packages to install and check their folder names. Replacing a folder replaces all its files and keeps its project permissions.
- Open **Edit** to manage files and directories. Text files up to 2 MiB support syntax highlighting. Replace larger files and binary assets with the file picker. Save the complete package with **Save** or Ctrl/Cmd+S. **Export ZIP** downloads the last saved version.
- Each package or local import can contain up to 1,500 files and directories and 24 MiB of data. GitHub downloads are limited to 48 MiB before unpacking. The editor rejects links and reserved paths. Manage nested skills individually.
- **Move to trash** revokes project access. Restore the package within 30 days or delete it permanently. Restoring requires a free folder name. Grant access to new and restored packages in **Project settings**.

Both Compose configurations mount `/skills` and `/plugins` with write access for the server. For an existing custom deployment, keep the same volume sources, remove `:ro` from the mounts you want to edit and recreate the container with `docker compose up -d`. Read-only mounts still support browsing and export. Agents retain read-only access to the packages granted to their project.

### Shared rule plugins

Create a directory such as `/plugins/communication/` and add two files.

- `plugin.json` contains `{"name":"Communication","version":"1.0","author":"Team","description":"Response style"}`. Only `name` is required.
- `rules/AGENTS.md` contains the instructions, for example `Use short paragraphs and explain unfamiliar terms.` Utaru includes all UTF-8 `.md` files under `rules/` recursively in path order.

Use only plugins you trust. New folders enter the global catalog automatically. Each project must allow them before use. Rules are sent to the model and can affect automated work. Keep secrets out of the directory. Utaru reads regular files and skips symbolic links in the catalog. Review hook commands and MCP definitions before enabling a plugin. They can run programs with the permissions of the selected account session. A manifest can contain up to 64 KiB and each plugin can contain up to 1 MiB of Markdown. The folder name identifies the plugin across edits.

For portable command hooks, use the [Agent Plugins 1.1.0 hooks schema](https://agent-plugins.org/schemas/1.1.0/hooks.schema.json) in a plugin's `hooks.json`. A hook-only plugin still needs `plugin.json`. Utaru takes a snapshot of the active handlers for each session. The provider invokes them from the read-only plugin directory with separate arguments and JSON on standard input. For example, use `{"command":"python3","args":["./scripts/check.py"]}` to run a Python handler.

The adapter handles `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse` and `Stop` events supplied by the CLI. Portable handlers share a 2.2-second budget per event. Failed or timed-out handlers are skipped. A denial can block a prompt or tool call. An allow decision leaves provider approvals in effect. Keep access restrictions in project settings.

In **Settings → Plugins**, review the text, switch plugins on or off, and drag them or use the arrows to change the order. The estimated token total is based on UTF-8 size. Above 10,000 tokens Utaru shows a warning. **Project settings → Plugins** overrides the global choice. Within the project access list, the bot can override that choice and a task can supply its own plugin settings. Choose **Inherit** to follow the parent again.

Utaru checks the folder when starting or resuming a session and while the settings list is open. Changes apply to the next session launch or bot job. Returning to a running tab keeps its current rules. Codex receives session context through `SessionStart`. Antigravity receives a system message through `PreInvocation`. This also covers CLI chats and webhooks. Existing `AGENTS.md` files are preserved. Each account keeps a per-chat fingerprint to avoid re-sending unchanged rules on resume. Earlier instructions can remain in provider history.

### Bots and task chats

Create bots above the account list and drag portraits to reorder them. **Settings → General** switches between the default wrapping portrait grid and a collapsible vertical list. Hover over a portrait to see the name. Bots always open in the Utaru chat interface.

Create a task in the bot settings and select its project. Each tab has its own conversation, incoming messages, schedule and check log. You can write directly in a task chat. Tasks can use different projects concurrently. A task inherits the bot defaults and can customize instructions, models, effort, skills, plugins and Vault access. Project access always takes precedence.

In **Bot settings → Models**, select a model for each provider. Open the same menu again to choose a supported reasoning level. **Advanced settings** in a task lets you override either provider or return to **Inherit from bot**. The task menu uses the project account and the bot’s selected backups.

Utaru checks the selected model and reasoning level before sending the task. It skips incompatible accounts. If you choose a specific model for the project’s provider, choose one for the other provider too if you want to use its backups. If no eligible account supports the selection, check the bot’s model settings and account limits.

Reassigning the project to another account preserves the task and history. Changing a task’s project archives its old chat, cancels pending work and creates a fresh chat and token. Deleting a project suspends its tasks. Each job starts a fresh CLI session. The default memory window is one hour. Completed messages and check logs remain visible for six months by default. Change these periods independently in the bot settings. Project files and external services can retain the results of older work.

On upgrade Utaru saves a private `before-task-chats-*.sqlite` copy in `/core` before migrating project bots. Keep it as sensitive data. Unique scheduled task names identify old messages. Unmatched completed messages go into a read-only archive. Existing webhook bots receive a webhook task with the original token.

The assigned account has priority. By default an eligible account needs at least 5% weekly balance and, when reported, 15% five-hour balance. If the assigned account is ineligible, the bot tries the selected backups in descending order of weekly balance, using the five-hour balance to break ties. Backups can use another provider and receive temporary project access for the job. A quota failure prompts the next attempt to check existing changes before continuing. Review external actions if their outcome is uncertain.

By default bots wait for the project to become idle. Parallel mode can modify the same files as your session. Worktree mode keeps a separate branch named `utaru/<job-id>` and checkout under `.git/utaru-<job-id>` per job. Review and remove unused worktrees with Git. Unassigned projects and paused bots keep incoming jobs in the queue. An interrupted running job is marked failed on restart so that external actions are not blindly repeated.

Bots can run commands and edit project files. Use **Permissions** to grant individual Vault integrations. Grant only the services you trust the bot to operate. The server uses the connected GitHub account for monitoring independently of the bot's GitHub grant. Confirm permitted requests in the task chat. **Always allow** applies to that task alone. Duplicated bots start paused with fresh tokens, disabled schedules and no integration grants.

#### Scheduled tasks

Open **Tasks → Create task** and choose an interval, weekdays and time, a date and time or a delay. The schedule uses the server time zone. Select **No service** for a plain scheduled message. For GitHub, select releases, issues or pull requests and add repositories in `owner/repo` format with optional comments. Insert variables such as `{{repository}}`, `{{comment}}`, `{{version}}` and `{{url}}` into the message.

The initial check records the current state unless you enable immediate processing of the latest match. Later checks enqueue only matching changes. Multiple events can share a message. The log shows checks even when the agent did not run. Polling observes snapshots, so an item that changes state and returns to its previous state between checks can go unnoticed.

#### Bot webhook

Select the webhook trigger or enable an additional webhook on a scheduled task. Save the task, then copy its URL, token and request example. Pass its token in the `X-Webhook-Token` header for both `POST /api/webhook` and the returned status URL. This route works without a global webhook token. Reuse an `Idempotency-Key` for retries of the same request while the job remains in history.

```json
{
  "task": "b4a9b846-dac2-40c1-bc46-d6c6d81ad203",
  "message": "Review this release for relevant changes.",
  "event": { "repository": "example/library", "version": "v1.2.3" }
}
```

Use the ID shown in your task settings. Changing the display name, project name or assigned account preserves the task ID. Older callers using `project` and `bot` must update those names after a rename. Rotating the token invalidates the old token immediately.

### Automation webhook

Set `UTARU_WEBHOOK_TOKEN` to enable the webhook. Send the token as `X-Webhook-Token` or `Authorization: Bearer <token>`. This token works independently of the web sign-in.

Submit a JSON body to `POST /api/webhook` and fetch the response later from the returned `statusUrl` (`GET /api/webhook/jobs/<jobId>`). A new job returns `202`. An identical retry with the same `Idempotency-Key` header or `idempotencyKey` body field returns the existing job, even after a restart. Reusing the key with a different request returns `409`.

| Field | Behavior |
| --- | --- |
| `project`, `message` | Required project folder name and prompt. The project assignment selects the CLI and account. |
| `chat` | Omit it or use `new` for a new conversation. An alias continues a conversation for its account and project. A saved chat UUID resumes in the original account with read-only project access if ownership changed. |
| `mode` | Antigravity supports `plan`, `accept-edits`, `auto` and `turbo` (auto-approves all tools via `--dangerously-skip-permissions`). Codex additionally accepts `read-only`, `workspace-write` and `danger-full-access`. Utaru enforces project access for all modes. |
| `allowMcp` | Optional per-request MCP allowlist for Antigravity (alias: `allow_mcp`), applied via one-shot `--settings` without changing saved preferences. Accepts `true` / `"*"`, a server name (`"utaru-n8n"`), or an array of server or `server/tool` rules (works in `plan` mode too). Shared skills (`/skills`, `/opt/utaru/scripts/agent-skills`) are always readable in headless runs. |
| `allowCommands` | Optional per-request shell command prefix allowlist for Antigravity (alias: `allow_commands`), applied via one-shot `--settings`. Accepts `"read-only"` (`ls`, `pwd`, `stat`, `which`, `wc`, `git status`, `git diff`, `git log`), a command prefix (e.g. `"npm test"`), or a non-empty array of prefixes. No shell commands are pre-approved by default. |
| `model` | A model ID, a family name such as `sol` or `neon`, or an array of either in priority order. Utaru chooses the first entry available to the job’s account at the requested reasoning level. A family name selects the highest available version in that family. |
| `reasoning` | Optional reasoning level for the run. Both CLIs support `low`, `medium`, `high`, `xhigh` and `max` on compatible models. Codex also accepts `none`, `minimal` and `ultra` on compatible models. |
| `jsonSchema` | Optional JSON schema for structured output. |
| `callbackUrl` | Optional HTTP(S) URL. Utaru posts the finished job to it and reports the delivery status on the job endpoint. |

A request with `"model": ["sol", "neon"], "reasoning": "high"` can follow a project between Codex and Antigravity. Utaru resolves the concrete model before sending the prompt. If no candidate supports the requested level, the job fails with `UTR-118`. When `model` is omitted and there is no configured override, the CLI selects its default model.

Jobs for the same project run in order. Other projects can run in parallel. The result includes the conversation ID, selected `model` and `reasoning`, response, structured output, usage and any error. A restart preserves finished results and aliases and marks interrupted jobs as failed without running them again. The default CLI timeout is 30 minutes. Use `UTARU_WEBHOOK_TIMEOUT_MS` to override it, or set `UTARU_WEBHOOK_MODEL`, `UTARU_WEBHOOK_REASONING` and `UTARU_WEBHOOK_CALLBACK_URL` for request defaults.

In existing automations, rename `effort` to `reasoning` in the request and when reading new results. In the Compose environment, rename `UTARU_WEBHOOK_EFFORT` to `UTARU_WEBHOOK_REASONING`.

When moving an automation from a standalone Antigravity or Codex container, use Utaru’s host in the existing webhook URL and assign the project to the intended account. Set `UTARU_WEBHOOK_TOKEN` to the token already used by the client.

---

## License &amp; Attribution

Utaru is licensed under [`GPL-3.0`](LICENSE).

| Component | Upstream | License | Integration Details |
| --- | --- | --- | --- |
| Google Antigravity CLI | [Google Antigravity](https://antigravity.google/download) | [Google Antigravity terms](https://www.antigravity.google/terms) | Downloaded through Google's official installer. |
| OpenAI Codex CLI | [openai/codex](https://github.com/openai/codex) | `Apache-2.0` | Downloaded from the official GitHub Releases. |
| Marked | [markedjs/marked](https://github.com/markedjs/marked) | `MIT` | Parses Markdown in chat messages. |
| DOMPurify | [cure53/DOMPurify](https://github.com/cure53/DOMPurify) | `Apache-2.0 OR MPL-2.0` | Sanitizes rendered chat HTML. |
| Zod | [colinhacks/zod](https://github.com/colinhacks/zod) | `MIT` | Validates native requests and generates OpenAPI schemas. |
| MCP SDK | [modelcontextprotocol/typescript-sdk](https://github.com/modelcontextprotocol/typescript-sdk) | `MIT` | Connects shared MCP services. |
| OkHttp | [square/okhttp](https://github.com/square/okhttp) | `Apache-2.0` | Handles Android HTTP and WebSocket requests. |
| Inter | [rsms/inter](https://github.com/rsms/inter) | [OFL-1.1](terminal/ui/Inter-OFL.txt) | Web interface text. |
| Onest | [googlefonts/onest](https://github.com/googlefonts/onest) | [OFL-1.1](terminal/ui/Onest-OFL.txt) | Web interface headings. |
| Noto Color Emoji | [googlefonts/noto-emoji](https://github.com/googlefonts/noto-emoji) | [OFL-1.1](terminal/ui/NotoColorEmoji-OFL.txt) | Fallback emoji for account and bot avatars. |
| xterm.js | [xtermjs/xterm.js](https://github.com/xtermjs/xterm.js) | `MIT` | Browser terminal with the Fit add-on. |
| Xray-core | [XTLS/Xray-core](https://github.com/XTLS/Xray-core) | `MPL-2.0` | Optional proxy engine downloaded on request. |
| Playwright | [microsoft/playwright](https://github.com/microsoft/playwright) | `Apache-2.0` | Browser automation on the included Chromium. |
| Chrome DevTools MCP | [ChromeDevTools/chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | `Apache-2.0` | Connects supported agents to Chromium. |
| tmux | [tmux/tmux](https://github.com/tmux/tmux) | `ISC` | Keeps terminal sessions running after the browser disconnects. |
| ws | [websockets/ws](https://github.com/websockets/ws) | `MIT` | WebSocket transport for terminal input and output. |
| Node.js | [nodejs/node](https://github.com/nodejs/node) | `MIT` | JavaScript runtime for the web server and account management. |
| actionlint | [rhysd/actionlint](https://github.com/rhysd/actionlint) | [MIT](docs/licenses/mit-tools.txt) | Validates GitHub Actions workflows in agent shells. |
| yq | [mikefarah/yq](https://github.com/mikefarah/yq) | [MIT](docs/licenses/mit-tools.txt) | Reads and edits YAML from agent shells. |
| ast-grep | [ast-grep/ast-grep](https://github.com/ast-grep/ast-grep) | [MIT](docs/licenses/mit-tools.txt) | Searches and rewrites code by syntax. |
| websocat | [vi/websocat](https://github.com/vi/websocat) | [MIT](docs/licenses/mit-tools.txt) | Connects to WebSocket endpoints from agent shells. |
| Hadolint | [hadolint/hadolint](https://github.com/hadolint/hadolint) | [GPL-3.0](docs/licenses/hadolint.txt) | Lints Dockerfiles. |
| Fira Code | [tonsky/FiraCode](https://github.com/tonsky/FiraCode) | `OFL-1.1` | Bundled terminal font. |
| JetBrains Mono | [JetBrains/JetBrainsMono](https://github.com/JetBrains/JetBrainsMono) | `OFL-1.1` | Bundled terminal font. |
