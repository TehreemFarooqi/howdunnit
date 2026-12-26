#!/bin/bash
# Prepares a GitHub macOS runner for the real-audio end-to-end tests (tests/e2e/loopback.spec.ts). CI only: it changes
# the runner's sound devices and writes the runner's privacy database, which a person's Mac must never have done to it.
#
# - BlackHole 2ch becomes the default output, so a sound played on the runner goes to a virtual device the app's PC audio
#   capture hears, and nothing plays on speakers.
# - BlackHole 16ch becomes the default input: a sound played into it is what the app's microphone hears.
# - Privacy grants (system audio recording, microphone access and sending key presses) are written for the
#   processes the tests run. macOS attributes a request from a process started by the runner to the runner's agent, so the
#   agent is granted too; without that grant the request waits on a dialog nobody can answer.
# - Screen recording is taken away from every process: the app must hear the computer without it.
set -euo pipefail

if [ "${GITHUB_ACTIONS:-}" != "true" ]; then
  echo "ci-mac-audio.sh changes system sound and privacy settings; it runs only on a GitHub Actions runner." >&2
  exit 1
fi

brew install --cask blackhole-2ch blackhole-16ch
brew install switchaudio-osx
# A new audio driver is loaded when Core Audio restarts.
sudo killall coreaudiod || true
for _ in $(seq 1 40); do
  if SwitchAudioSource -a -t output | grep -qx 'BlackHole 2ch' && SwitchAudioSource -a -t input | grep -qx 'BlackHole 16ch'; then
    break
  fi
  sleep 0.5
done
SwitchAudioSource -t output -s 'BlackHole 2ch'
SwitchAudioSource -t system -s 'BlackHole 2ch'
SwitchAudioSource -t input -s 'BlackHole 16ch'
test "$(SwitchAudioSource -c -t output)" = 'BlackHole 2ch'
test "$(SwitchAudioSource -c -t input)" = 'BlackHole 16ch'

# The electron package fetches its binary on first use (install scripts are off), so fetch it before granting it.
node -e "require('electron')" >/dev/null
electron_app="$PWD/node_modules/electron/dist/Electron.app"
electron_id=$(defaults read "$electron_app/Contents/Info" CFBundleIdentifier)
runner_agent=$(ps -axo comm= | grep -m1 'hosted-compute-agent' || true)
now=$(date +%s)
rows() {
  echo 'BEGIN IMMEDIATE;'
  echo "DELETE FROM access WHERE service = 'kTCCServiceScreenCapture';"
  for service in kTCCServiceAudioCapture kTCCServiceMicrophone kTCCServiceAccessibility kTCCServicePostEvent; do
    row "$service" "$electron_id" 0
    for client in ${runner_agent:+"$runner_agent"} "$(command -v node)" /bin/bash /bin/sh /usr/bin/osascript "$electron_app/Contents/MacOS/Electron"; do
      row "$service" "$client" 1
    done
  done
  echo 'COMMIT;'
}
row() { # service client client_type (0 bundle id, 1 path)
  echo "INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, csreq, policy_id, indirect_object_identifier_type, indirect_object_identifier, indirect_object_code_identity, flags, last_modified, pid, pid_version, boot_uuid, last_reminded) VALUES ('$1', '$2', $3, 2, 4, 1, NULL, NULL, 0, 'UNUSED', NULL, 0, $now, NULL, NULL, 'UNUSED', 0);"
}
# .timeout makes sqlite3 wait while macOS's privacy service (tccd) holds the database.
rows | sudo sqlite3 -bail -cmd '.timeout 10000' '/Library/Application Support/com.apple.TCC/TCC.db'
rows | sqlite3 -bail -cmd '.timeout 10000' "$HOME/Library/Application Support/com.apple.TCC/TCC.db"
# tccd does not wait: a read that meets a write here can make it drop the database and answer later requests with errors.
# macOS starts it again on the next request, and it then reads the grants.
sudo killall tccd
echo "Output: $(SwitchAudioSource -c -t output). Input: $(SwitchAudioSource -c -t input). Runner agent: ${runner_agent:-none found}."
