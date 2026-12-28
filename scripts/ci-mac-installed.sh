#!/bin/sh
# Opens a packed app, as Finder would, and checks it starts: the main process stays up, a renderer starts, and no
# process of it runs with the sandbox off. With no argument it opens the app that npm run setup installed.
# Usage: scripts/ci-mac-installed.sh [<absolute path of the .app>]
set -eu
app=${1:-$HOME/Applications/howdunnit.app}
test -d "$app"
# The main program is named as the bundle is.
program="$app/Contents/MacOS/$(basename "$app" .app)"
unset ELECTRON_RUN_AS_NODE ELECTRON_DISABLE_SANDBOX

ours() {
  ps -axo pid=,command= | grep -F "$app/Contents/" | grep -v grep || true
}

open -n "$app"
ready=0
for _ in $(seq 1 40); do
  if ours | grep -q -- '--type=renderer'; then
    ready=1
    break
  fi
  sleep 1
done
ours
test "$ready" = 1
sleep 3
ours | grep -F "$program" >/dev/null
if ours | grep -E -- '(^| )--no-sandbox( |=|$)'; then
  echo 'a process runs with the sandbox off'
  exit 1
fi
pkill -f "$program" || true
