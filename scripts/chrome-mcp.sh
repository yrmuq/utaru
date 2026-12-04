#!/bin/sh
export CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS=1
exec /usr/local/bin/node /usr/local/bin/chrome-devtools-mcp --headless --isolated \
    --executablePath=/usr/local/bin/chromium --chromeArg=--no-sandbox --chromeArg=--disable-dev-shm-usage "$@"
