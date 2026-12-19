#!/bin/bash
# Keeps what a failed real-audio job saw, for the artifact the workflow uploads: the page state Playwright recorded,
# the screen, the sound devices, and the system logs about privacy decisions and audio. CI only.
# Usage: scripts/ci-audio-evidence.sh   (reads and writes $RUNNER_TEMP/evidence)
set -uo pipefail
out="${RUNNER_TEMP:?}/evidence"
mkdir -p "$out"
cp -R test-results "$out/" 2>/dev/null || true

case "$(uname -s)" in
  Darwin)
    screencapture -x "$out/screen.png" || echo 'screencapture failed'
    {
      sw_vers
      echo "output: $(SwitchAudioSource -c -t output) input: $(SwitchAudioSource -c -t input) system: $(SwitchAudioSource -c -t system)"
      sudo sqlite3 '/Library/Application Support/com.apple.TCC/TCC.db' \
        "select service, client, auth_value from access where service in ('kTCCServiceAudioCapture','kTCCServiceScreenCapture','kTCCServiceMicrophone')"
    } > "$out/devices-and-grants.txt" 2>&1
    log show --last 30m --style compact --predicate 'process == "tccd"' > "$out/tccd.log" 2>/dev/null || true
    log show --last 30m --style compact --predicate 'process == "coreaudiod"' > "$out/coreaudiod.log" 2>/dev/null || true
    log show --last 30m --style compact --predicate 'process BEGINSWITH "Electron" OR process == "replayd"' > "$out/electron.log" 2>/dev/null || true
    ;;
  Linux)
    # The sound server stopped with the test step; its logs remain.
    cp /tmp/pipewire.log /tmp/wireplumber.log /tmp/pipewire-pulse.log "$out/" 2>/dev/null || true
    ;;
esac
cat "$out/devices-and-grants.txt" 2>/dev/null || true
ls -la "$out"
