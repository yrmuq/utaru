<div align="center">
  <h1>Utaru</h1>
</div>

---

> [!NOTE]
> Utaru is in active development.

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

On an Ubuntu Docker host, first load the Utaru AppArmor profile. Set a unique password in the sample `.env` before starting the container:

```sh
sudo install -m 0644 deployment/utaru.apparmor /etc/apparmor.d/utaru
sudo apparmor_parser -r /etc/apparmor.d/utaru
cp .env.example .env
docker compose up -d --build
```

Open [http://127.0.0.1:7681](http://127.0.0.1:7681) and sign in with the configured username and password. To use HTTPS via a reverse proxy, forward WebSocket upgrades and preserve the original `Host` header. The profiles allow unprivileged Bubblewrap namespaces for Utaru while retaining Docker’s masked system paths. Startup checks that workspace isolation is available.

| Container Path | Purpose |
| --- | --- |
| `/state` | Account registry, private CLI state, and downloaded official CLI packages. |
| `/projects` | Shared workspace folders. Set `UTARU_PROJECTS_PATH` to an absolute host directory to copy existing projects in manually. The terminal user is UID/GID `1000:1000`. |
| `/skills` | Common skills, read by both CLIs. |
| `/utilities` | Common tool binaries and runtimes. Populate the volume from the host. |
| `/terminal/fonts` | Optional shared terminal fonts. |

Install or update the official CLIs at runtime. Use **Sign in** for Antigravity's OAuth or Codex's device-code flow. To update a source-built image, fetch the desired Git revision and run `docker compose up -d --build` again.

## License &amp; Attribution

Utaru is licensed under [GPL-3.0](LICENSE).

| Component | Upstream | License | Integration Details |
| --- | --- | --- | --- |
| Antigravity Docker | [yrmuq/antigravity-docker](https://github.com/yrmuq/antigravity-docker) | GPL-3.0 | Sidebar style, authentication and clipboard helpers, Antigravity installer and history format. |
| Codex Docker | [yrmuq/codex-docker](https://github.com/yrmuq/codex-docker) | GPL-3.0 | Codex installer and session storage conventions. |
| xterm.js | [xtermjs/xterm.js](https://github.com/xtermjs/xterm.js) | MIT | Browser terminal. |
| JetBrains Mono | [JetBrains/JetBrainsMono](https://github.com/JetBrains/JetBrainsMono) | OFL-1.1 | Terminal font. |
| Fira Code | [tonsky/FiraCode](https://github.com/tonsky/FiraCode) | OFL-1.1 | Bundled terminal font. |
