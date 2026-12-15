#!/usr/bin/env bash
set -euo pipefail

case "$1" in
    amd64) arch=x64; sha=8cca2e7a67e8e7d21ba7929638b18c5ad1c77a3229c1105b687dd1522b7c3fc6 ;;
    arm64) arch=arm64; sha=9e5b85bcf94d014fa1790a3215f9d72974ad5832fa9f9b9459fa01d415fd30af ;;
    *) exit 1 ;;
esac
version=v26.15.0
archive=$(mktemp)
trap 'rm -f -- "$archive"' EXIT
curl -fsSL --retry 3 "https://nodejs.org/dist/$version/node-$version-linux-$arch.tar.xz" -o "$archive"
printf '%s  %s\n' "$sha" "$archive" | sha256sum --check
tar -xJf "$archive" --strip-components=1 -C /usr/local
