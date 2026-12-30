#!/usr/bin/env bash
set -eu
# Run as the session user. The server never writes into an agent-owned cache.
# Hold the account cache lock until the last process using this environment exits.
exec {guard}<"$XDG_CACHE_HOME"
flock -s "$guard"
init="$GRADLE_USER_HOME/init.d"
mkdir -p "$init" "$GRADLE_USER_HOME/caches"
if [[ ! -e $init/utaru-builds.gradle && ! -L $init/utaru-builds.gradle ]]; then
    ln -s /opt/utaru/scripts/utaru-builds.gradle "$init/utaru-builds.gradle" || test -e "$init/utaru-builds.gradle"
fi
exec "$@"
