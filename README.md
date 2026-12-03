<div align="center">
  <h1>Utaru</h1>
</div>

---

> [!NOTE]
> Utaru is in active development.

> [!WARNING]
> Utaru is an unofficial wrapper for Google Antigravity CLI and OpenAI Codex CLI.
> The official CLI executables are distributed separately. Utaru downloads them from their providers into persistent storage at runtime.

---

Utaru is a self-hosted web terminal for Antigravity CLI and Codex CLI. One Docker container holds multiple accounts and shows their projects and chat histories in a single sidebar.

## Features

- Add multiple Antigravity and Codex accounts and sign in from their terminal tabs.
- Drag a project between accounts. Drop it into **Unassigned** to clear its assignment. Existing chats keep their original accounts.
- Open multiple terminals and switch tabs while their processes continue in the background.
- Each project account can write to its selected workspace. Other workspaces are mounted read-only in the terminal.
- Rename a project and update the saved chat paths. Deleting a project removes its local chats from all accounts, including archives.
- English and Russian, with light, dark and system themes.

<details>
<summary><h2>Controls &amp; Shortcuts</h2></summary>

| Input | Action |
| --- | --- |
| **+A** / **Sign in** | Add an account and open its authentication terminal. The official CLI installs on first use. |
| **+P** | Create a folder or assign it to an account. |
| Drag a project | Change its assignment, including **Unassigned**. Project settings provide the same action with the keyboard. |
| **+** / **>_** next to a project | Open a new chat or a shell with its assigned account. |
| Chat row | Resume the saved chat through its original account. |
| **⋯** / **×** next to a project | Change the folder name or request permanent deletion. |

Close live project terminals after their work finishes before moving, renaming or deleting the project.

</details>

## Installation &amp; Usage

### Docker / Self-Hosting

On an Ubuntu Docker host, first load the Utaru AppArmor profile and start the container:

```sh
sudo install -m 0644 deployment/utaru.apparmor /etc/apparmor.d/utaru
sudo apparmor_parser -r /etc/apparmor.d/utaru
cp .env.example .env
docker compose up -d --build
```

Open [http://127.0.0.1:7681](http://127.0.0.1:7681). Set `UTARU_WEB_PASSWORD` in `.env` to enable web sign-in, and use `UTARU_WEB_USER` to change the default username `admin`. An empty password opens the interface directly. To use HTTPS via a reverse proxy, forward WebSocket upgrades and preserve the original `Host` header. The profiles allow unprivileged Bubblewrap namespaces for Utaru while retaining Docker’s masked system paths. Startup checks that workspace isolation is available.

| Container Path | Purpose |
| --- | --- |
| `/core` | Account registry, CLI binaries, and separate account folders such as `agy-1`, `agy-2` and `codex-1`. |
| `/projects` | Shared workspace folders. Set `UTARU_PROJECTS_PATH` to an absolute host directory to copy existing projects in manually. The terminal user is UID/GID `1000:1000`. |
| `/skills` | Common skills, read by both CLIs. |
| `/utilities` | Common tool binaries and runtimes. Populate the volume from the host. |
| `/terminal/fonts` | Optional shared terminal fonts. |

To upgrade an existing Utaru deployment, mount its existing storage at `/core`. Utaru moves existing account homes into their numbered folders on startup. The external volume or bind mount stays the same.

Install or update the official CLIs at runtime. Use **Sign in** for Antigravity's OAuth or Codex's device-code flow. To update a source-built image, fetch the desired Git revision and run `docker compose up -d --build` again.

---

## License &amp; Attribution

Utaru is licensed under [`GPL-3.0`](LICENSE).

| Component | Upstream | License | Integration Details |
| --- | --- | --- | --- |
| Google Antigravity CLI | [Google Antigravity](https://antigravity.google/download) | [Google Antigravity terms](https://www.antigravity.google/terms) | Downloaded through Google's official installer. |
| OpenAI Codex CLI | [openai/codex](https://github.com/openai/codex) | `Apache-2.0` | Downloaded from the official GitHub Releases. |
| xterm.js | [xtermjs/xterm.js](https://github.com/xtermjs/xterm.js) | `MIT` | Browser terminal with the Fit add-on. |
| tmux | [tmux/tmux](https://github.com/tmux/tmux) | `ISC` | Keeps terminal sessions running after the browser disconnects. |
| ws | [websockets/ws](https://github.com/websockets/ws) | `MIT` | WebSocket transport for terminal input and output. |
| Node.js | [nodejs/node](https://github.com/nodejs/node) | `MIT` | JavaScript runtime for the web server and account management. |
| Bubblewrap | [containers/bubblewrap](https://github.com/containers/bubblewrap) | `LGPL-2.0-or-later` | Per-session filesystem isolation. |
| Docker seccomp profile | [moby/profiles](https://github.com/moby/profiles) | `Apache-2.0` | Adapted for Utaru's unprivileged namespaces. [Attribution notice](deployment/NOTICE) |
| Fira Code | [tonsky/FiraCode](https://github.com/tonsky/FiraCode) | `OFL-1.1` | Bundled terminal font. |
| JetBrains Mono | [JetBrains/JetBrainsMono](https://github.com/JetBrains/JetBrainsMono) | `OFL-1.1` | Bundled terminal font. |
