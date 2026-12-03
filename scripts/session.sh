#!/usr/bin/env bash
set -euo pipefail
umask 022
provider=$1
mode=$2
chat=$3
socket="$XDG_RUNTIME_DIR/$4"
cli="/core/cli/$provider/.local/bin"
mkdir -p "$HOME/.local/bin"
if [[ ! -e $HOME/.zshrc && ! -L $HOME/.zshrc ]]; then
    (umask 077; set -o noclobber; cat /opt/utaru/scripts/zshrc > "$HOME/.zshrc") || [[ -f $HOME/.zshrc ]]
fi
if [[ $provider == antigravity ]]; then
    bin="$cli/agy"
    mkdir -p "$HOME/.gemini/config"
    if [[ ! -e $HOME/.gemini/config/skills && ! -L $HOME/.gemini/config/skills ]]; then
        ln -s /skills "$HOME/.gemini/config/skills"
    fi
    args=()
    if [[ $mode == resume ]]; then args=(--conversation "$chat"); fi
else
    bin="$cli/codex"
    mkdir -p "$CODEX_HOME" "$HOME/.agents"
    for dir in "$CODEX_HOME" "$HOME/.agents"; do
        if [[ ! -e "$dir/skills" && ! -L "$dir/skills" ]]; then ln -s /skills "$dir/skills"; fi
    done
    args=()
    if [[ $mode == login ]]; then args=(login --device-auth); fi
    if [[ $mode == new || $mode == resume ]]; then
        # Utaru has already confined this session. Keep Codex's approvals enabled.
        args=(--no-daemon --sandbox danger-full-access --ask-for-approval on-request)
        if [[ $mode == resume ]]; then args+=(resume "$chat"); fi
    fi
fi
export PATH="$cli:$PATH"
if [[ $mode == shell ]]; then
    exec tmux -S "$socket" -f /etc/tmux.conf new-session /usr/bin/zsh -il
fi
if [[ $provider == antigravity && $mode == login ]]; then
    exec tmux -S "$socket" -f /etc/tmux.conf new-session "$bin"
fi
exec tmux -S "$socket" -f /etc/tmux.conf new-session "$bin" "${args[@]}"
