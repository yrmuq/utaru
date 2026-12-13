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

case "$1" in
    amd64)
        node_arch=x64
        hadolint_arch=x86_64
        actionlint_sha=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
        yq_sha=129534601871538efe0ba4c5e62a34fb1d5f469bcb975c4fddeb467d82974973
        hadolint_sha=c7187db94eeeeca956519a6af171adc31453941a1e777961f6e680f697c8c507
        mise_sha=a2d323c21b4e5386fe556aef130f2268620ad0a2fc4c7aff664e4275868a749f
        uv_sha=0bfe1e1319fcf977189b2cae1e39de6525f9412714a580b5c6d209d03e7dceab
        ;;
    arm64)
        node_arch=arm64
        hadolint_arch=arm64
        actionlint_sha=325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6
        yq_sha=89f69310b61b68d1245065a1241d1fc843f7a36cd6103ffd77ad987613bd1b67
        hadolint_sha=f6198ef8090f404dbb771abfee086eb8c48ac177f30da7fd3510aca35b344b5d
        mise_sha=98442d0a565fbd25a8e1393e9a830c8f118215210713065668109bada9e507a4
        uv_sha=9c7ffc5ef480251577f6388ef1c09b5d717a61df5b23bdbd03ebf63ee9102767
        ;;
esac
fetch "https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_$1.tar.gz" "$actionlint_sha" "$scratch/actionlint.tgz"
tar -xzf "$scratch/actionlint.tgz" -C "$scratch" actionlint
fetch "https://github.com/mikefarah/yq/releases/download/v4.54.3/yq_linux_$1" "$yq_sha" "$scratch/yq"
fetch "https://github.com/hadolint/hadolint/releases/download/v2.15.1/hadolint-linux-$hadolint_arch" "$hadolint_sha" "$scratch/hadolint"
fetch "https://github.com/jdx/mise/releases/download/v2026.12.7/mise-v2026.12.7-linux-$node_arch.tar.gz" "$mise_sha" "$scratch/mise.tgz"
tar -xzf "$scratch/mise.tgz" -C "$scratch" mise/bin/mise
fetch "https://github.com/astral-sh/uv/releases/download/0.13.15/uv-$arch-unknown-linux-gnu.tar.gz" "$uv_sha" "$scratch/uv.tgz"
tar -xzf "$scratch/uv.tgz" --strip-components=1 -C "$scratch"
install -m 0755 "$scratch"/{actionlint,yq,hadolint,mise/bin/mise,uv,uvx} "$destination/"
