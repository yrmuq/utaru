#!/usr/bin/env bash
set -euo pipefail
umask 022
case "${1:-}" in antigravity|codex|grok) ;; *) exit 2 ;; esac
operation=${2:-install}
case "$operation" in install|versions|update) ;; *) exit 2 ;; esac
export HOME="$HOME/$1"
mkdir -p "$HOME/.local/bin"
extract_semver() {
    grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1
}
agy_version() {
    local arch
    case "$(uname -m)" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; *) return 1 ;; esac
    /usr/bin/curl -fsSL --retry 3 --connect-timeout 15 --max-time 30 \
        "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_${arch}.json" \
        | jq -er '.version | select(test("^[0-9]+\\.[0-9]+\\.[0-9]+$"))'
}
grok_feed=https://storage.googleapis.com/grok-build-public-artifacts/cli/unified
grok_version() {
    /usr/bin/curl -fsS --retry 3 --connect-timeout 15 --max-time 30 "$grok_feed/latest" |
        tr -d '\r' | grep -Ex '[0-9]+\.[0-9]+\.[0-9]+'
}
codex_tag() {
    local effective_url tag
    effective_url=$(/usr/bin/curl -fsSLI --retry 3 --connect-timeout 15 --max-time 30 \
        -o /dev/null -w '%{url_effective}' https://github.com/openai/codex/releases/latest) || return
    tag=${effective_url##*/}
    [[ $tag =~ ^(rust-v|v)?([0-9]+\.[0-9]+\.[0-9]+)$ ]] || return 1
    printf '%s\n' "$tag"
}

if [[ $operation == versions ]]; then
    bin=agy
    if [[ $1 != antigravity ]]; then bin=$1; fi
    current=$("$HOME/.local/bin/$bin" --version 2>/dev/null | extract_semver) || current=""
    if [[ $1 == codex ]]; then latest=$(codex_tag | extract_semver) || latest=""
    elif [[ $1 == grok ]]; then latest=$(grok_version) || latest=""
    else latest=$(agy_version) || latest=""; fi
    jq -cn --arg current "$current" --arg latest "$latest" '{current:$current,latest:$latest}'
    exit 0
fi

report_installing() {
    printf 'UTARU_INSTALL {"stage":"installing","percent":92}\n' >&2
}

curl() {
    local arg
    for arg in "$@"; do
        if [[ $arg == -o || $arg == --output ]]; then
            /usr/bin/python3 /opt/utaru/scripts/download-cli.py download "$@" || return
            report_installing
            return 0
        fi
    done
    /usr/bin/curl "$@"
}

install_grok() (
    local target="$HOME/.local/bin/grok" staging remote current arch url sha installed
    flock 9 || return
    if [[ $operation == install && -x $target ]]; then return 0; fi
    case "$(uname -m)" in
        x86_64|amd64) arch=x86_64 ;;
        aarch64|arm64) arch=aarch64 ;;
        *) return 1 ;;
    esac
    remote=$(grok_version) || return 1
    [[ $remote =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
    current=$("$target" --version 2>/dev/null | extract_semver) || current=""
    if [[ $current == "$remote" ]]; then return 0; fi
    staging=$(mktemp -d "$HOME/.local/bin/.install.XXXXXXXX") || return
    trap 'rm -rf -- "$staging"' EXIT
    trap 'exit 143' TERM INT
    url="$grok_feed/agent-host-$remote-linux-$arch"
    sha=$(/usr/bin/curl -fsS --retry 3 --connect-timeout 15 --max-time 30 "$url.sha256" | cut -d' ' -f1) || return 1
    [[ $sha =~ ^[0-9a-f]{64}$ ]] || return 1
    curl -fsS --retry 3 --connect-timeout 15 --max-time 600 --retry-max-time 180 "$url" -o "$staging/grok" || return 1
    printf '%s  %s\n' "$sha" "$staging/grok" | sha256sum --check --status - || return 1
    chmod 755 "$staging/grok"
    installed=$("$staging/grok" --version | extract_semver) || return 1
    [[ $installed == "$remote" ]] || return 1
    mv -T -- "$staging/grok" "$target"
) 9>"$HOME/.local/bin/.install.lock"

install_agy() (
    local target="$HOME/.local/bin/agy" staging remote="" current="" installed
    flock 9 || return
    if [[ $operation == install && -x $target ]]; then return 0; fi
    remote=$(agy_version) || remote=""
    if [[ -x $target ]]; then
        current=$("$target" --version 2>/dev/null | head -n 1 | tr -d '[:space:]') || current=""
        if [[ -n $remote && $current == "$remote" ]]; then
            return 0
        fi
        if [[ -z $remote ]]; then
            return 0
        fi
    fi
    staging=$(mktemp -d "$HOME/.local/bin/.install.XXXXXXXX") || return
    trap 'rm -rf -- "$staging"' EXIT
    trap 'exit 143' TERM INT
    if ! /usr/bin/python3 /opt/utaru/scripts/download-cli.py bootstrap -fsSL --retry 3 --connect-timeout 15 --max-time 60 \
        https://antigravity.google/cli/install.sh -o "$staging/install.sh"; then
        [[ -x $target ]]
        return
    fi
    export -f curl
    if ! HOME="$staging" bash "$staging/install.sh"; then
        [[ -x $target ]]
        return
    fi
    installed=$("$staging/.local/bin/agy" --version 2>/dev/null | head -n 1 | tr -d '[:space:]') || installed=""
    if [[ -z $installed || ( -n $remote && $installed != "$remote" ) ]]; then
        [[ -x $target ]]
        return
    fi
    mv -T -- "$staging/.local/bin/agy" "$target"
) 9>"$HOME/.local/bin/.install.lock"

install_codex() (
    local target="$HOME/.local/bin/codex"
    local pkg_dir="$HOME/.local/share/codex-package"
    local staging="" backup="" tag="" remote="" current="" arch installed pkg_name
    flock 9 || return
    if [[ $operation == install && -x $target ]]; then return 0; fi
    case "$(uname -m)" in
        x86_64|amd64) arch=x86_64 ;;
        aarch64|arm64) arch=aarch64 ;;
        *) return 1 ;;
    esac
    tag=$(codex_tag) || tag=""
    remote=$(printf '%s\n' "$tag" | extract_semver) || remote=""
    if [[ -x $target && -L $target && -f $pkg_dir/codex-package.json && -x $pkg_dir/bin/codex ]]; then
        current=$("$target" --version 2>/dev/null | extract_semver) || current=""
        if [[ -n $remote && $current == "$remote" ]]; then
            return 0
        fi
        if [[ -z $remote ]]; then
            return 0
        fi
    fi
    [[ -n $tag ]] || return 1
    mkdir -p "$HOME/.local/share" || return
    staging=$(mktemp -d "$HOME/.local/share/.codex-install.XXXXXXXX") || return
    trap 'rm -rf -- "${staging:-}"' EXIT
    trap 'exit 143' TERM INT
    pkg_name="codex-package-${arch}-unknown-linux-musl"
    if ! curl -fsSL --retry 3 --connect-timeout 15 --max-time 300 \
        "https://github.com/openai/codex/releases/download/${tag}/${pkg_name}.tar.gz" \
        -o "$staging/codex-package.tar.gz"; then
        [[ -x $target ]]
        return
    fi
    if ! tar -xzf "$staging/codex-package.tar.gz" -C "$staging"; then
        [[ -x $target ]]
        return
    fi
    rm -f -- "$staging/codex-package.tar.gz"
    chmod 755 "$staging" || return
    if [[ ! -f $staging/codex-package.json || ! -f $staging/bin/codex ]]; then
        [[ -x $target ]]
        return
    fi
    chmod 755 "$staging/bin/codex"
    installed=$("$staging/bin/codex" --version 2>/dev/null | extract_semver) || installed=""
    if [[ -z $installed || ( -n $remote && $installed != "$remote" ) ]]; then
        [[ -x $target ]]
        return
    fi
    if [[ -e $pkg_dir || -L $pkg_dir ]]; then
        backup="$HOME/.local/share/.codex-old.$$"
        rm -rf -- "$backup"
        mv -T -- "$pkg_dir" "$backup" || return 1
    fi
    if ! mv -T -- "$staging" "$pkg_dir"; then
        if [[ -n $backup && -e $backup ]]; then
            mv -T -- "$backup" "$pkg_dir" || true
        fi
        return 1
    fi
    ln -sfn ../share/codex-package/bin/codex "$target"
    if [[ -n $backup ]]; then
        rm -rf -- "$backup"
    fi
) 9>"$HOME/.local/bin/.install.lock"
case "$1" in
    antigravity) install_agy ;;
    codex) install_codex ;;
    grok) install_grok ;;
    *) exit 2 ;;
esac
