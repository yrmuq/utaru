FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd AS web
ARG TARGETARCH
RUN --mount=type=bind,source=dependencies/os-refresh.txt,target=/tmp/os-refresh.txt,ro \
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends ca-certificates curl libatomic1 xz-utils
COPY scripts/install-node.sh /tmp/
RUN bash /tmp/install-node.sh "$TARGETARCH"
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
RUN set -eu; \
    PLAYWRIGHT_BROWSERS_PATH=/browser/usr/local/share/ms-playwright ./node_modules/.bin/playwright-core install --no-shell chromium; \
    chmod -R a+rX /browser; \
    find /browser -exec touch -h -d @0 {} +
RUN set -eu; \
    npm install --prefix /opt/npm --no-save --ignore-scripts --no-audit --no-fund npm@12.2.3; \
    npm install --prefix /opt/npm-tar --no-save --ignore-scripts --no-audit --no-fund tar@7.5.24; \
    rm -rf /opt/npm/node_modules/npm/node_modules/tar /opt/npm-tar/node_modules/tar/node_modules; \
    mv /opt/npm-tar/node_modules/tar /opt/npm/node_modules/npm/node_modules/tar; \
    mv /opt/npm-tar/node_modules /opt/npm/node_modules/npm/node_modules/tar/node_modules
COPY terminal/editor.mjs terminal/
COPY scripts/build-editor.mjs scripts/
# Ship only the bundled editor and runtime modules, with stable layer timestamps.
RUN set -eu; \
    npm run --silent build:editor > codemirror.js; \
    npm prune --omit=dev --ignore-scripts --no-audit --no-fund --offline; \
    mkdir -p /deps/opt/utaru; \
    mv node_modules /deps/opt/utaru/; \
    find /deps codemirror.js -exec touch -h -d @0 {} +

FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd AS lint
ARG TARGETARCH
RUN --mount=type=bind,source=dependencies/os-refresh.txt,target=/tmp/os-refresh.txt,ro \
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends ca-certificates curl
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) sha=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91 ;; \
      arm64) sha=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb ;; \
      *) exit 1 ;; \
    esac; \
    curl -fsSL --retry 3 "https://go.dev/dl/go1.27.5.linux-$TARGETARCH.tar.gz" -o /tmp/go.tgz; \
    echo "$sha  /tmp/go.tgz" | sha256sum --check; \
    tar -xzf /tmp/go.tgz -C /usr/local; \
    CGO_ENABLED=0 GOTOOLCHAIN=local GOBIN=/out /usr/local/go/bin/go install -trimpath github.com/rhysd/actionlint/cmd/actionlint@v1.7.12; \
    /usr/local/go/bin/go version -m /out/actionlint | grep -F 'go1.27.5'

FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd AS isolation
RUN --mount=type=bind,source=dependencies/os-refresh.txt,target=/tmp/os-refresh.txt,ro \
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends gcc libc6-dev linux-libc-dev
COPY scripts/landlock.c /tmp/landlock.c
RUN gcc -O2 -Wall -Wextra -Werror -o /tmp/utaru-landlock /tmp/landlock.c

FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd AS tools
ARG TARGETARCH
RUN --mount=type=bind,source=dependencies/os-refresh.txt,target=/tmp/os-refresh.txt,ro \
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends ca-certificates curl unzip
COPY scripts/install-agent-tools.sh /tmp/
RUN mkdir -p /out/usr/local/bin && bash /tmp/install-agent-tools.sh "$TARGETARCH" /out/usr/local/bin \
    && find /out -exec touch -h -d @0 {} +

FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd AS packages
ARG TARGETARCH
RUN --mount=type=bind,source=dependencies/os-refresh.txt,target=/tmp/os-refresh.txt,ro \
    set -eu; \
    case "$TARGETARCH" in amd64|arm64) ;; *) exit 1 ;; esac; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends \
      acl apache2-utils bash build-essential ca-certificates curl dbus bind9-dnsutils dos2unix fd-find file fonts-liberation \
      fzf gh git git-lfs gnome-keyring gnupg imagemagick iproute2 jpegoptim jq less libatomic1 libcap2-bin librsvg2-bin \
      libsecret-tools locales lsof nano netcat-openbsd nftables ninja-build openssh-client optipng pkg-config poppler-utils procps \
      python3 python3-pil python3-pip python3-venv python3-yaml qpdf redis-tools ripgrep rsync shellcheck shfmt skopeo \
      socat sqlite3 strace tmux tree tzdata unzip util-linux vim-tiny webp xmlstarlet xxd xz-utils yamllint zip zsh zstd \
      libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libcairo2 libcups2t64 libdrm2 libgbm1 \
      libnspr4 libnss3 libpango-1.0-0 libxcomposite1 libxdamage1 libxfixes3 libxkbcommon0 libxrandr2 \
      fonts-noto-core grim libglib2.0-bin libwayland-dev libxkbcommon-dev libxkbcommon-x11-0 sway wtype x11-utils xvfb wlrctl \
    && rm -rf /var/lib/apt/lists/* \
    && rm -f /usr/bin/pebble \
    && if getent passwd ubuntu >/dev/null; then \
        usermod -l coder -d /core -s /usr/bin/zsh ubuntu && groupmod -n coder ubuntu; \
      else \
        groupadd -g 1000 coder && useradd -u 1000 -g coder -d /core -s /usr/bin/zsh coder; \
      fi \
    && install -d -m 0755 /projects /utilities /skills /plugins /uploads /shared /terminal/fonts /terminal/themes \
    && install -d -m 0755 /etc/codex && ln -s /skills /etc/codex/skills \
    && install -d -m 0711 /core /run/utaru
RUN locale-gen en_US.UTF-8 ru_RU.UTF-8 \
    && printf '\nsource /opt/utaru/scripts/shell-status.zsh\n' >> /etc/zsh/zshrc

# Copy the updated Ubuntu filesystem once, without the superseded package files.
FROM scratch
COPY --from=packages / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
COPY --link --from=lint /out/actionlint /usr/local/bin/actionlint
COPY --link --from=web /usr/local/bin/node /usr/local/bin/node
COPY --link --from=web /opt/npm/node_modules/npm /usr/local/lib/node_modules/npm
COPY --link --from=isolation /tmp/utaru-landlock /usr/local/libexec/utaru-landlock
COPY --link --from=tools /out/ /
COPY --link --from=web /deps/ /
COPY --link --from=web /browser/ /
WORKDIR /opt/utaru
ENV PLAYWRIGHT_BROWSERS_PATH=/usr/local/share/ms-playwright \
    GH_NO_UPDATE_NOTIFIER=1
RUN set -eu; \
    ln -s /usr/bin/fdfind /usr/local/bin/fd; \
    ln -s /usr/bin/vim.tiny /usr/local/bin/vim; \
    ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm; \
    ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx; \
    ln -s /opt/utaru/node_modules/.bin/chrome-devtools-mcp /usr/local/bin/chrome-devtools-mcp; \
    ln -s /opt/utaru/node_modules/.bin/playwright-core /usr/local/bin/playwright; \
    ln -s /opt/utaru/node_modules/.bin/playwright-core /usr/local/bin/playwright-core; \
    chrome_bin=$(node -e "console.log(require('playwright-core').chromium.executablePath())"); \
    test -x "$chrome_bin"; \
    ln -s "$chrome_bin" /usr/local/bin/chromium; \
    ln -s "$chrome_bin" /usr/local/bin/google-chrome; \
    ln -s /opt/utaru/scripts/gh-wrapper.py /usr/local/bin/gh; \
    git config --system --add credential.https://github.com.helper ''; \
    git config --system --add credential.https://github.com.helper '!/usr/bin/gh auth git-credential'; \
    git config --system --add credential.https://gist.github.com.helper ''; \
    git config --system --add credential.https://gist.github.com.helper '!/usr/bin/gh auth git-credential'

COPY docs/licenses/mit-tools.txt docs/licenses/hadolint.txt /usr/local/share/doc/utaru/
COPY LICENSE /usr/local/share/doc/utaru/GPL-3.0.txt
COPY scripts/ scripts/
COPY migration/ migration/
COPY --chmod=0755 scripts/utaru-tool.py /usr/local/bin/utaru-tool
COPY --chmod=0755 scripts/reset-2fa.mjs /usr/local/bin/utaru-reset-2fa
COPY --chmod=0755 scripts/chrome-mcp.sh /usr/local/bin/utaru-chrome-mcp
COPY scripts/codex-hooks.json /etc/codex/hooks.json
COPY terminal/ terminal/
COPY --link --from=web /build/codemirror.js terminal/codemirror.js
COPY assets/favicon.ico assets/favicon-large.ico assets/icon-192.png assets/sheep-logo.png assets/
COPY languages/ languages/
COPY tmux.conf /etc/tmux.conf
COPY VERSION ./VERSION
EXPOSE 7681
HEALTHCHECK --interval=10s --timeout=4s --retries=5 CMD curl -fsS http://127.0.0.1:7681/livez || exit 1
ENTRYPOINT ["/usr/local/bin/node", "/opt/utaru/scripts/server.mjs"]
