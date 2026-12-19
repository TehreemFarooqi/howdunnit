#!/bin/sh
# Opens the app that npm run setup installed, as Finder would, and checks it starts: the main process stays up,
# a renderer starts, and no process of it runs with the sandbox off.
# Usage: scripts/ci-mac-installed.sh
set -eu
app="$HOME/Applications/howdunnit.app"
test -d "$app"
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
ours | grep -F "$app/Contents/MacOS/howdunnit" >/dev/null
if ours | grep -E -- '(^| )--no-sandbox( |=|$)'; then
  echo 'a process runs with the sandbox off'
  exit 1
fi
pkill -f "$app/Contents/MacOS/howdunnit" || true
