FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS web
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391 AS isolation
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev linux-libc-dev
COPY scripts/landlock.c /tmp/landlock.c
RUN gcc -O2 -Wall -Wextra -Werror -o /tmp/utaru-landlock /tmp/landlock.c

FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391
ARG UTARU_REVISION=unknown
ARG UTARU_VERSION=0.1.0
LABEL org.opencontainers.image.source="https://github.com/yrmuq/utaru" \
      org.opencontainers.image.revision="${UTARU_REVISION}" \
      org.opencontainers.image.version="${UTARU_VERSION}" \
      org.opencontainers.image.licenses="GPL-3.0"
RUN apt-get update && apt-get install -y --no-install-recommends \
      acl bash ca-certificates curl dbus file git gnome-keyring jq less libatomic1 \
      libcap2-bin libsecret-tools openssh-client python3 ripgrep sqlite3 tmux util-linux zsh \
    && rm -rf /var/lib/apt/lists/* \
    && if getent passwd ubuntu >/dev/null; then \
        usermod -l coder -d /core -s /usr/bin/zsh ubuntu && groupmod -n coder ubuntu; \
      else \
        groupadd -g 1000 coder && useradd -u 1000 -g coder -d /core -s /usr/bin/zsh coder; \
      fi \
    && install -d -m 0755 /projects /utilities /skills /terminal/fonts \
    && install -d -m 0711 /core /run/utaru
COPY --from=web /usr/local/bin/node /usr/local/bin/node
COPY --from=isolation /tmp/utaru-landlock /usr/local/libexec/utaru-landlock
WORKDIR /opt/utaru
COPY --from=web /build/node_modules ./node_modules
COPY scripts/ scripts/
COPY terminal/ terminal/
COPY languages/ languages/
COPY tmux.conf /etc/tmux.conf
EXPOSE 7681
HEALTHCHECK --interval=10s --timeout=4s --retries=5 CMD curl -fsS http://127.0.0.1:7681/healthz || exit 1
ENTRYPOINT ["/usr/local/bin/node", "/opt/utaru/scripts/server.mjs"]
