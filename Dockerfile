FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS web
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
RUN set -eu; \
    npm install --prefix /opt/npm --no-save --ignore-scripts --no-audit --no-fund npm@12.2.3; \
    npm install --prefix /opt/npm-tar --no-save --ignore-scripts --no-audit --no-fund tar@7.5.24; \
    rm -rf /opt/npm/node_modules/npm/node_modules/tar /opt/npm-tar/node_modules/tar/node_modules; \
    mv /opt/npm-tar/node_modules/tar /opt/npm/node_modules/npm/node_modules/tar; \
    mv /opt/npm-tar/node_modules /opt/npm/node_modules/npm/node_modules/tar/node_modules

FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391 AS isolation
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev linux-libc-dev
COPY scripts/landlock.c /tmp/landlock.c
RUN gcc -O2 -Wall -Wextra -Werror -o /tmp/utaru-landlock /tmp/landlock.c

FROM golang:1.27.4-bookworm@sha256:ce59b41415e2524ae99926fe1f37ce48ba8c194dcbd2a56a65436cdcefa2bd34 AS go-tools
RUN CGO_ENABLED=0 GOTOOLCHAIN=local GOBIN=/out go install -trimpath github.com/rhysd/actionlint/cmd/actionlint@v1.7.12 \
    && CGO_ENABLED=0 GOTOOLCHAIN=local GOBIN=/out go install -trimpath github.com/mikefarah/yq/v4@v4.54.3
FROM ghcr.io/hadolint/hadolint:v2.15.1@sha256:32dac94127fd60b7b7e3fbfc65e1383b9b5e25c9bfd7b8536de7a539fe68a12d AS hadolint

FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391
ARG UTARU_REVISION=unknown
ARG UTARU_VERSION=0.4.0
ARG TARGETARCH
LABEL org.opencontainers.image.source="https://github.com/yrmuq/utaru" \
      org.opencontainers.image.revision="${UTARU_REVISION}" \
      org.opencontainers.image.version="${UTARU_VERSION}" \
      org.opencontainers.image.licenses="GPL-3.0"
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) set -- wlrctl ;; \
      arm64) set -- ;; \
      *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    apt-get update && apt-get install -y --no-install-recommends \
      acl apache2-utils bash build-essential ca-certificates curl dbus dnsutils dos2unix fd-find file fonts-liberation \
      fzf gh git git-lfs gnome-keyring gnupg imagemagick iproute2 jpegoptim jq less libatomic1 libcap2-bin librsvg2-bin \
      libsecret-tools locales lsof nano netcat-openbsd ninja-build openssh-client optipng pkg-config poppler-utils procps \
      python3 python3-pil python3-pip python3-venv python3-yaml qpdf redis-tools ripgrep rsync shellcheck shfmt skopeo \
      socat sqlite3 strace tmux tree tzdata unzip util-linux vim-tiny webp xmlstarlet xxd xz-utils yamllint zip zsh zstd \
      libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libcairo2 libcups2t64 libdrm2 libgbm1 \
      libnspr4 libnss3 libpango-1.0-0 libxcomposite1 libxdamage1 libxfixes3 libxkbcommon0 libxrandr2 \
      fonts-noto-core grim libglib2.0-bin libwayland-dev libxkbcommon-dev libxkbcommon-x11-0 sway wtype x11-utils xvfb "$@" \
    && rm -rf /var/lib/apt/lists/* \
    && if getent passwd ubuntu >/dev/null; then \
        usermod -l coder -d /core -s /usr/bin/zsh ubuntu && groupmod -n coder ubuntu; \
      else \
        groupadd -g 1000 coder && useradd -u 1000 -g coder -d /core -s /usr/bin/zsh coder; \
      fi \
    && install -d -m 0755 /projects /utilities /skills /uploads /terminal/fonts /terminal/themes \
    && install -d -m 0755 /etc/codex && ln -s /skills /etc/codex/skills \
    && install -d -m 0711 /core /run/utaru
COPY --from=web /usr/local/bin/node /usr/local/bin/node
COPY --from=web /opt/npm/node_modules/npm /usr/local/lib/node_modules/npm
COPY --from=isolation /tmp/utaru-landlock /usr/local/libexec/utaru-landlock
COPY --from=go-tools /out/actionlint /out/yq /usr/local/bin/
COPY --from=hadolint --chmod=0755 /bin/hadolint /usr/local/bin/hadolint
COPY docs/licenses/mit-tools.txt docs/licenses/hadolint.txt /usr/local/share/doc/utaru/
COPY LICENSE /usr/local/share/doc/utaru/GPL-3.0.txt
WORKDIR /opt/utaru
COPY VERSION ./VERSION
COPY --from=web /build/node_modules ./node_modules
COPY scripts/ scripts/
COPY --chmod=0755 scripts/reset-2fa.mjs /usr/local/bin/utaru-reset-2fa
RUN bash scripts/install-agent-tools.sh "$TARGETARCH" /usr/local/bin
COPY terminal/ terminal/
COPY assets/favicon.ico assets/favicon-large.ico assets/icon-192.png assets/sheep-logo.png assets/
COPY languages/ languages/
COPY tmux.conf /etc/tmux.conf
COPY scripts/codex-hooks.json /etc/codex/hooks.json
COPY scripts/chrome-mcp.sh /usr/local/bin/utaru-chrome-mcp
ENV PLAYWRIGHT_BROWSERS_PATH=/usr/local/share/ms-playwright \
    GH_NO_UPDATE_NOTIFIER=1
RUN set -eu; \
    case "$TARGETARCH" in amd64) arch=x86_64 ;; arm64) arch=aarch64 ;; *) exit 1 ;; esac; \
    locale-gen en_US.UTF-8 ru_RU.UTF-8; \
    ln -s /usr/bin/fdfind /usr/local/bin/fd; \
    ln -s /usr/bin/vim.tiny /usr/local/bin/vim; \
    ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm; \
    ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx; \
    ln -s /opt/utaru/node_modules/.bin/chrome-devtools-mcp /usr/local/bin/chrome-devtools-mcp; \
    ln -s /opt/utaru/node_modules/.bin/playwright-core /usr/local/bin/playwright; \
    ln -s /opt/utaru/node_modules/.bin/playwright-core /usr/local/bin/playwright-core; \
    curl -fsSL --retry 3 https://mise.jdx.dev/install.sh -o /tmp/mise-install.sh; \
    MISE_INSTALL_PATH=/usr/local/bin/mise sh /tmp/mise-install.sh; \
    rm /tmp/mise-install.sh; \
    curl -fsSL --retry 3 "https://github.com/astral-sh/uv/releases/latest/download/uv-${arch}-unknown-linux-gnu.tar.gz" -o /tmp/uv.tar.gz; \
    tar -xzf /tmp/uv.tar.gz --strip-components=1 -C /usr/local/bin; \
    rm /tmp/uv.tar.gz; \
    /usr/local/bin/playwright install --no-shell chromium; \
    chrome_bin=$(node -e "console.log(require('playwright-core').chromium.executablePath())"); \
    test -x "$chrome_bin"; \
    ln -s "$chrome_bin" /usr/local/bin/chromium; \
    ln -s "$chrome_bin" /usr/local/bin/google-chrome; \
    ln -s /opt/utaru/scripts/gh-wrapper.py /usr/local/bin/gh; \
    chmod a+x /opt/utaru/scripts/gh-wrapper.py /usr/local/bin/utaru-chrome-mcp; \
    git config --system --add credential.https://github.com.helper ''; \
    git config --system --add credential.https://github.com.helper '!/usr/bin/gh auth git-credential'; \
    git config --system --add credential.https://gist.github.com.helper ''; \
    git config --system --add credential.https://gist.github.com.helper '!/usr/bin/gh auth git-credential'; \
    chmod -R a+rX /usr/local/share/ms-playwright; \
    printf '\nsource /opt/utaru/scripts/shell-status.zsh\n' >> /etc/zsh/zshrc
EXPOSE 7681
HEALTHCHECK --interval=10s --timeout=4s --retries=5 CMD curl -fsS http://127.0.0.1:7681/healthz || exit 1
ENTRYPOINT ["/usr/local/bin/node", "/opt/utaru/scripts/server.mjs"]
