#!/bin/bash
set -eu
[[ "$DISPLAY" =~ ^:2[0-9][0-9]$ && "$HOME" =~ ^/tmp/oc-ux-home- ]]
printf '<JWM><FocusModel>click</FocusModel></JWM>\n' > "$HOME/.jwmrc"
jwm > "$HOME/wm.log" 2>&1 &
wm=$!
trap 'kill "$wm" 2>/dev/null || true' EXIT
sleep 0.2
kill -0 "$wm"
node "$@"
