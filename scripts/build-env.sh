#!/usr/bin/env bash
set -eu
# Run as the session user. The server never writes into an agent-owned cache.
init="$GRADLE_USER_HOME/init.d"
mkdir -p "$init"
if [[ ! -e $init/utaru-builds.gradle && ! -L $init/utaru-builds.gradle ]]; then
    ln -s /opt/utaru/scripts/utaru-builds.gradle "$init/utaru-builds.gradle" || test -e "$init/utaru-builds.gradle"
fi
exec "$@"
