# Map

- `scripts/server.mjs` serves the authenticated web application, project/account APIs and terminal WebSockets.
- `scripts/state.mjs` stores sidebar account and project order and project bindings in SQLite, assigns provider-specific home names under `/core`, and journals project moves and deletions of projects and accounts.
- `scripts/sandbox.mjs` launches each account as its own Linux user with Landlock restrictions from `scripts/landlock.c`. `scripts/project-access.mjs` applies project ACLs. `scripts/keyring.sh` runs each account's Linux Secret Service.
- `scripts/history.mjs` reads provider storage and updates Antigravity workspace URIs and Codex SQLite and JSONL histories.
- `scripts/webhook.mjs` handles automation authentication, project queues, saved aliases, idempotency and callbacks. `scripts/webhook-models.mjs` resolves model selectors and reasoning against the account's CLI catalog. `scripts/headless.mjs` invokes the providers in the account sandbox and reads their JSON streams.
- `scripts/sessions.mjs`, `scripts/pty-bridge.py` and `scripts/session.sh` launch and relay terminal sessions. `scripts/open-url.sh` displays links requested by interactive CLIs in their terminal. `scripts/install-cli.sh` fetches official releases into the state volume, and `scripts/download-cli.py` relays transfer progress to the sign-in dialog. `scripts/account-auth.mjs` checks sign-in for each profile.
- `scripts/codex-login.mjs` validates the browser callback for the active Codex sign-in and forwards it to the CLI's loopback listener.
- `scripts/session-hook.py` reports CLI lifecycle and shell activity and prepares account integrations. `scripts/usage.mjs` caches quota per account and classifies provider errors. `terminal/ui/usage-policy.js` defines the network retry schedule used by the server and browser. `scripts/releases.mjs` checks and updates shared CLI installations.
- `scripts/remote-control.mjs` owns native project connections. `scripts/codex-rpc.mjs` connects to Codex app-server over stdio.
- `scripts/shared-auth.mjs` exposes opt-in shared integrations over a local Unix socket. `scripts/shared-mcp.mjs` manages upstream MCP OAuth and HTTP transport, `scripts/shared-github.mjs` owns the native GitHub device login, and `scripts/shared-cli.mjs` connects sandboxed CLI processes.
- `terminal/` contains the xterm.js frontend and the account/project tree. `terminal/ui/theme-colors.js` classifies account palettes and derives readable browser interface colors. `languages/` holds English and Russian catalogs.
- `Dockerfile` and `compose.yaml` build and run the Linux container. `tests/` covers history, project state and the Docker integration.
- GitHub Actions separates development image checks, stable publication, synchronization into `deps`, and vulnerability scanning. The trusted dependency scripts under `.github/scripts/` verify scan artifacts and prepare or merge dependency pull requests.
