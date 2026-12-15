#!/bin/bash
# Run from companion. Only the test runner receives the isolated display and home.
set -euo pipefail
ulimit -c 0
script=$(realpath "$1")
shift
home=$(mktemp -d /tmp/oc-ux-home-XXXXXXXX)
trap 'rm -rf -- "$home"' EXIT
env -i HOME="$home" XDG_CONFIG_HOME="$home/config" XDG_RUNTIME_DIR="$home" XDG_CACHE_HOME="$home/cache" \
  COMPANION_MUTED=1 PATH="$PATH" TMPDIR="$home" xvfb-run -a -n 264 -s '-screen 0 1536x1024x24 -nolisten tcp' \
  timeout -k 5 "${DISPLAY_CHECK_TIMEOUT:-180}" bash checks/modules/wm.sh "$script" "$@"
