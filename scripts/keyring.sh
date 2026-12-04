#!/usr/bin/env bash
set -euo pipefail
umask 077
mkdir -p "$XDG_DATA_HOME/keyrings"
dbus-daemon --session --nofork --address="$DBUS_SESSION_BUS_ADDRESS" &
bus=$!
trap 'kill "$bus" 2>/dev/null || true' EXIT
for _ in {1..100}; do
    [[ -S "$XDG_RUNTIME_DIR/bus" ]] && break
    sleep .05
done
[[ -S "$XDG_RUNTIME_DIR/bus" ]] || exit 1
unlock="$XDG_DATA_HOME/keyrings/.utaru-unlock"
if [[ ! -s "$unlock" ]]; then
    head -c 48 /dev/urandom | base64 -w0 > "$unlock.tmp"
    mv -T -- "$unlock.tmp" "$unlock"
fi
gnome-keyring-daemon --unlock --components=secrets < "$unlock" > /dev/null
printf 'UTARU_KEYRING_READY\n'
wait "$bus"
