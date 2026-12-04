#!/usr/bin/env bash
url=${1-}
if [[ $# != 1 || ( ${url,,} != http://?* && ${url,,} != https://?* ) || $url == *[[:cntrl:][:space:]]* ]]; then
    printf 'UTR-097: The browser command requires a single HTTP or HTTPS URL.\n' >&2
    exit 1
fi

if [[ -n ${UTARU_OAUTH_FILE:-} && $url == https://auth.openai.com/oauth/authorize\?* ]]; then
    (umask 077; printf '%s' "$url" > "$UTARU_OAUTH_FILE") || exit 1
fi

if ! (printf '\n%s\n' "$url" >/dev/tty) 2>/dev/null; then
    printf '\n%s\n' "$url"
fi
