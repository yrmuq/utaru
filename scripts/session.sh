#!/usr/bin/env bash
set -euo pipefail
umask 022
provider=$1
mode=$2
chat=$3
socket="$XDG_RUNTIME_DIR/$4"
export UTARU_SESSION_ID=$4
if [[ $mode == login || $mode == shell || $mode == new || $mode == resume ]]; then
    export BROWSER=/opt/utaru/scripts/open-url.sh
fi
if [[ $mode == login ]]; then
    export UTARU_OAUTH_FILE="$XDG_RUNTIME_DIR/$UTARU_SESSION_ID.oauth"
fi
cli="/core/cli/$provider/.local/bin"
mkdir -p "$HOME/.local/bin"
if [[ -n ${UTARU_BUILD_DIR:-} && ! -e $HOME/.zshrc && ! -L $HOME/.zshrc ]]; then
    export ZDOTDIR="$XDG_CONFIG_HOME/zsh"
    mkdir -p "$ZDOTDIR"
fi
rc="${ZDOTDIR:-$HOME}/.zshrc"
if [[ ! -e $rc && ! -L $rc ]]; then
    (umask 077; set -o noclobber; cat /opt/utaru/scripts/zshrc > "$rc") || [[ -f $rc ]]
fi
if [[ $provider == grok ]]; then
    bin="$cli/grok"
    args=(--no-auto-update --no-memory)
    if [[ $mode == login ]]; then args+=(login --device-auth); fi
    if [[ $mode == new || $mode == resume ]]; then export UTARU_GROK_CONVERSATION="$chat"; fi
    if [[ $mode == new ]]; then args+=(--session-id "$chat"); fi
    if [[ $mode == resume ]]; then args+=(--resume "$chat"); fi
elif [[ $provider == antigravity ]]; then
    bin="$cli/agy"
    args=()
    if [[ $mode == login && $5 == code ]]; then args=(login --no-browser); fi
    if [[ $mode == resume ]]; then args=(--conversation "$chat"); fi
    if [[ $mode == remote ]]; then args=(--remote-control); fi
    if [[ $mode == new || $mode == resume ]]; then
        # Older installations reject this option. Never start a second interactive server when supported.
        if timeout 4 "$bin" --help 2>&1 | grep -E -- '(^|[[:space:]])--no-server([[:space:]]|$)' >/dev/null; then
            args+=(--no-server)
        fi
    fi
else
    bin="$cli/codex"
    mkdir -p "$CODEX_HOME" "$HOME/.agents"
    args=()
    if [[ $mode == login ]]; then
        args=(login)
        if [[ $5 == code ]]; then args+=(--device-auth); fi
    fi
    if [[ $mode == new || $mode == resume ]]; then
        # Utaru has already confined this session. Keep Codex's approvals enabled.
        args=(--no-daemon --sandbox danger-full-access --ask-for-approval on-request)
        if [[ $mode == resume ]]; then args+=(resume "$chat"); fi
    fi
fi
export PATH="$cli:$PATH"
if [[ -n ${UTARU_SHARED_AUTH_DIR:-} ]]; then
    export PATH="/opt/utaru/scripts/shared-bin:$PATH"
    bin="/opt/utaru/scripts/shared-bin/${bin##*/}"
fi
if [[ $mode != shell ]]; then
    /usr/bin/python3 /opt/utaru/scripts/session-hook.py prepare "$provider"
fi
if [[ $provider == grok && -n ${UTARU_PLUGIN_RULES:-} && ( $mode == new || $mode == resume ) ]]; then
    args+=(--rules "$(<"$UTARU_PLUGIN_RULES")")
fi
if [[ $mode == protocol ]]; then
    shift 4
    exec "$bin" "$@"
fi
if [[ $mode == headless ]]; then
    IFS= read -r schema
    shift 4
    if [[ $provider == antigravity ]]; then
        settings="$HOME/.gemini/antigravity-cli/settings.json"
        mkdir -p "$(dirname -- "$settings")"
        (
            flock 9
            if [[ ! -e $settings ]]; then
                (umask 077; printf '%s\n' '{"enableTerminalSandbox":false}' > "$settings")
            elif ! jq -e '.enableTerminalSandbox == false' "$settings" >/dev/null; then
                temp=$(mktemp "${settings}.XXXXXXXX")
                trap 'rm -f -- "$temp"' EXIT
                jq '.enableTerminalSandbox = false' "$settings" > "$temp"
                mv -T -- "$temp" "$settings"
            fi
        ) 9>"$XDG_RUNTIME_DIR/agy-settings.lock"
    fi
    args=("$@")
    if [[ $provider == grok ]]; then
        if [[ -n ${UTARU_PLUGIN_RULES:-} ]]; then args=(--rules "$(<"$UTARU_PLUGIN_RULES")" "${args[@]}"); fi
        if [[ -n $schema ]]; then args=(--json-schema "$schema" "${args[@]}"); fi
        exec "$bin" --no-auto-update --no-memory "${args[@]}"
    fi
    if [[ -n $schema ]]; then
        temp=$(mktemp --suffix=.json "$TMPDIR/utaru-schema.XXXXXXXX")
        trap 'rm -f -- "$temp"' EXIT
        printf '%s' "$schema" > "$temp"
        if [[ $provider == antigravity ]]; then args+=(--json-schema "$temp"); else args+=(--output-schema "$temp"); fi
    fi
    if [[ $provider == codex ]]; then args+=(-); fi
    if [[ -z $schema ]]; then exec "$bin" "${args[@]}"; fi
    "$bin" "${args[@]}"
    exit $?
fi
if [[ $mode == shell ]]; then
    exec tmux -S "$socket" -f /etc/tmux.conf new-session /usr/bin/zsh -il
fi
exec tmux -S "$socket" -f /etc/tmux.conf new-session "$bin" "${args[@]}"
