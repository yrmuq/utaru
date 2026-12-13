#!/usr/bin/env bash
set -euo pipefail

case "$1" in
    amd64) arch=x64; sha=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
    arm64) arch=arm64; sha=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;;
    *) exit 1 ;;
esac
version=v24.24.0
archive=$(mktemp)
trap 'rm -f -- "$archive"' EXIT
curl -fsSL --retry 3 "https://nodejs.org/dist/$version/node-$version-linux-$arch.tar.xz" -o "$archive"
printf '%s  %s\n' "$sha" "$archive" | sha256sum --check
tar -xJf "$archive" --strip-components=1 -C /usr/local
