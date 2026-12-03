# Map

- `scripts/server.mjs` serves the authenticated web application, project/account APIs and terminal WebSockets.
- `scripts/state.mjs` stores account and project bindings in SQLite, assigns provider-specific home names under `/core`, and journals project moves and deletes.
- `scripts/sandbox.mjs` builds bubblewrap environments with isolated process IDs, account homes and D-Bus sockets. `scripts/keyring.sh` runs each account's Linux Secret Service.
- `scripts/history.mjs` reads provider storage and updates Antigravity workspace URIs and Codex SQLite and JSONL histories.
- `scripts/sessions.mjs`, `scripts/pty-bridge.py` and `scripts/session.sh` launch and relay terminal sessions. `scripts/install-cli.sh` fetches official releases into the state volume.
- `terminal/` contains the xterm.js frontend and the account/project tree. `languages/` holds English and Russian catalogs.
- `deployment/` defines the AppArmor and seccomp profiles for unprivileged Bubblewrap sessions.
- `Dockerfile` and `compose.yaml` build and run the Linux container. `tests/` covers history, project state and the Docker integration.
