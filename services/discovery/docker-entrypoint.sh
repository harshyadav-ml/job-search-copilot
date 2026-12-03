#!/bin/sh
# docker-entrypoint.sh
# Sources the arch-specific browser environment variables baked in at build time,
# then execs the container's CMD so CHROME_BIN / CHROMEDRIVER_PATH are visible
# to the Python process via os.environ.
set -e

# Source arch-specific browser env vars written by the Dockerfile RUN step.
# File format: KEY=VALUE (no export keyword needed; we export manually below).
if [ -f /etc/chrome_env ]; then
    while IFS='=' read -r key value; do
        # Skip empty lines or lines starting with #
        case "$key" in
            ''|\#*) continue ;;
        esac
        export "$key=$value"
    done < /etc/chrome_env
fi

exec "$@"
