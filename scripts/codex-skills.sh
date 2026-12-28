#!/usr/bin/env bash
set -euo pipefail
umask 022
bin="$HOME/codex/.local/bin/codex"
export HOME="$HOME/codex/.utaru-builtins"
export CODEX_HOME="$HOME"
mkdir -p "$HOME"
cd "$HOME"
"$bin" app-server --listen stdio:// </dev/null >/dev/null
test -d skills/.system
chmod 755 "$HOME" skills
chmod -R a+rX skills/.system
