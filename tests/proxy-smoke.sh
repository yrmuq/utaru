#!/usr/bin/env bash
set -euo pipefail

image=$1
case "$(docker image inspect -f '{{.Architecture}}' "$image")" in
    amd64) arch=64; digest=b651f7e1d9966ee2c1b1ee1bf8b52c72771824d3065dce96bbc8bcc19ed95f82 ;;
    arm64) arch=arm64-v8a; digest=64ed6858982a7f5eb85d88b811089063bd4f17561f4c8f44e0f1dc8e6f6430be ;;
    *) exit 1 ;;
esac
testdir=$(mktemp -d)
trap 'rm -rf -- "$testdir"' EXIT
printf 'include:\n  - %s/utaru.yml\n' "$PWD" > "$testdir/parent.yml"
test "$(APP_TAG=dev docker compose -p proxy-test -f "$testdir/parent.yml" config --images | sort -u)" = ghcr.io/yrmuq/utaru:dev
version=v26.11.9
curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --max-time 90 \
    "https://github.com/XTLS/Xray-core/releases/download/$version/Xray-linux-$arch.zip" -o "$testdir/core.zip"
echo "$digest  $testdir/core.zip" | sha256sum -c -
unzip -p "$testdir/core.zip" xray > "$testdir/xray"
chmod 755 "$testdir/xray"
docker run --rm --network none --cap-add NET_ADMIN --device /dev/net/tun \
    --security-opt no-new-privileges:true --entrypoint python3 \
    --sysctl net.ipv4.conf.all.rp_filter=0 --sysctl net.ipv4.conf.default.rp_filter=0 \
    -v "$testdir/xray:/var/lib/utaru-proxy/bin/$version:ro" \
    -v "$PWD/tests/proxy-network.py:/opt/utaru/tests/proxy-network.py:ro" \
    "$image" -B /opt/utaru/tests/proxy-network.py "$version"
