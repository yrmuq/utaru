#!/usr/bin/env bash
set -euo pipefail

destination=$2
ast_version=0.51.3
websocat_version=1.14.2
case "$1" in
    amd64)
        arch=x86_64
        ast_sha=22803eb0c5bf83164fb7fd76d4721d355ecf0c8466ef47342c1ec7d80897ca47
        websocat_sha=cd26f92cb507f620e2d54fe6e126f4dc191f3eee90f2b53bccf07eac0645ec84
        ;;
    arm64)
        arch=aarch64
        ast_sha=5b44fd68e78744934b359b07badce347d4197ed50b341d50f1f99d056ecedb08
        websocat_sha=cdd6b0bee24c81c537cb9ef257b433625355e0bbe002235f8df1e70acbd2c1dd
        ;;
    *)
        printf 'Unsupported agent tool architecture: %s\n' "$1" >&2
        exit 1
        ;;
esac

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT

fetch() {
    local url=$1 checksum=$2 file=$3
    curl --proto '=https' --proto-redir '=https' --retry 3 -fsSL "$url" -o "$file"
    printf '%s  %s\n' "$checksum" "$file" | sha256sum --check
}

fetch "https://github.com/ast-grep/ast-grep/releases/download/${ast_version}/app-${arch}-unknown-linux-gnu.zip" \
    "$ast_sha" "$scratch/ast-grep.zip"
unzip -p "$scratch/ast-grep.zip" ast-grep > "$scratch/ast-grep"
fetch "https://github.com/vi/websocat/releases/download/v${websocat_version}/websocat.${arch}-unknown-linux-musl" \
    "$websocat_sha" "$scratch/websocat"
install -m 0755 "$scratch/ast-grep" "$scratch/websocat" "$destination/"
