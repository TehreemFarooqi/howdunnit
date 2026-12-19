#!/bin/sh
# Installs Howdunnit on Fedora as the README says (npm ci, then npm run setup), which takes the AppImage path, then
# opens the installed AppImage from its desktop entry and checks that it starts through FUSE with no libfuse2 present
# and with Chromium's sandbox on.
#   On the runner:       scripts/ci-fedora-setup.sh
#   In the container:    scripts/ci-fedora-setup.sh inside   (root: installs packages, then runs the rest as a user)
set -eu
root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
image='fedora:45@sha256:a7d72ba2745b100a3351087472e5ee7b2450af7cf331e7673007e3817612839c'

case "${1:-}" in
  '')
    # Fedora lets an ordinary user make the user namespace Chromium's sandbox uses; Ubuntu's AppArmor setting stops it.
    # The container shares the runner's kernel, so the runner is set as Fedora's kernel is.
    sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
    node_dir=$(dirname "$(dirname "$(command -v node)")")
    exec docker run --rm --shm-size=1g \
      --device /dev/fuse --cap-add SYS_ADMIN \
      --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
      -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
      -v "$root:/src" -v "$node_dir:/opt/node:ro" \
      "$image" sh /src/scripts/ci-fedora-setup.sh inside
    ;;

  inside)
    # What a Fedora desktop has: GTK and the libraries Electron loads, a keyring, FUSE 3 and fonts. Not libfuse2.
    dnf -y install --setopt=install_weak_deps=False \
      git gtk3 nss nspr alsa-lib mesa-libgbm libdrm libxkbcommon at-spi2-core cups-libs \
      libXcomposite libXdamage libXrandr libXfixes libxshmfence dejavu-sans-fonts \
      xorg-x11-server-Xvfb gnome-keyring dbus-x11 libsecret fuse3 \
      procps-ng python3 findutils which util-linux shadow-utils
    if rpm -q fuse-libs >/dev/null 2>&1; then
      echo 'fuse-libs (libfuse2) is installed; this check needs a system without it.'
      exit 1
    fi
    groupadd -o -g "$HOST_GID" tester
    useradd -m -o -u "$HOST_UID" -g "$HOST_GID" tester
    exec runuser -u tester -- env -i HOME=/home/tester USER=tester PATH="/opt/node/bin:/usr/bin:/bin" \
      sh /src/scripts/ci-fedora-setup.sh user
    ;;

  user)
    cd /src
    grep -E '^(NAME|VERSION_ID)=' /etc/os-release
    node --version
    ONNXRUNTIME_NODE_INSTALL=skip npm ci
    HOWDUNNIT_SETUP_NO_OPEN=1 npm run setup

    app="$HOME/.local/bin/howdunnit.AppImage"
    desktop="$HOME/.local/share/applications/howdunnit.desktop"
    test -x "$app"
    exec_line=$(sed -n 's/^Exec=//p' "$desktop")
    echo "Exec=$exec_line"
    # A desktop entry quotes the program path and escapes " ` $ and \ inside the quotes.
    exec_path=$(printf '%s' "$exec_line" | sed -E 's/^"(.*)"$/\1/; s/\\(["`$\\])/\1/g')
    test "$exec_path" = "$app"

    export XDG_RUNTIME_DIR="/tmp/runtime-$(id -u)"
    mkdir -p "$XDG_RUNTIME_DIR"
    chmod 700 "$XDG_RUNTIME_DIR"
    Xvfb :99 -screen 0 1600x1000x24 >/tmp/xvfb.log 2>&1 &
    export DISPLAY=:99
    eval "$(dbus-launch --sh-syntax)"
    eval "$(echo 'keyring' | gnome-keyring-daemon --replace --unlock --components=secrets --daemonize)"
    export XDG_CURRENT_DESKTOP=GNOME
    export DESKTOP_SESSION=gnome
    unset APPIMAGE_EXTRACT_AND_RUN ELECTRON_RUN_AS_NODE ELECTRON_DISABLE_SANDBOX

    # Opened as the desktop entry opens it.
    "$exec_path" >/tmp/howdunnit.out 2>/tmp/howdunnit.err &
    app_pid=$!
    scan() {
      python3 - << 'PY'
import glob, os
seen = 0
renderer = False
bad = []
for path in glob.glob('/proc/[0-9]*/cmdline'):
    pid = path.split('/')[2]
    try:
        exe = os.path.realpath(f'/proc/{pid}/exe')
        data = open(path, 'rb').read()
    except OSError:
        continue
    if not (exe.startswith('/tmp/.mount_') and exe.endswith('/howdunnit')):
        continue
    args = [part.decode('utf-8', 'replace') for part in data.split(b'\0') if part]
    tokens = args[0].split() if len(args) == 1 and ' ' in args[0] else args
    seen += 1
    if '--type=renderer' in tokens:
        renderer = True
    if any(t == '--no-sandbox' or t.startswith('--no-sandbox=') for t in tokens):
        bad.append(tokens)
if bad:
    raise SystemExit('sandbox off: ' + repr(bad))
if not renderer:
    raise SystemExit(f'{seen} howdunnit processes, no renderer yet')
print('checked', seen, 'processes')
PY
    }
    ready=0
    for _ in $(seq 1 40); do
      if scan; then
        ready=1
        break
      fi
      sleep 1
    done
    if [ "$ready" != 1 ]; then
      cat /tmp/howdunnit.out /tmp/howdunnit.err || true
      exit 1
    fi
    sleep 3
    scan
    kill -0 "$app_pid"
    # The AppImage is mounted through FUSE, not extracted.
    grep ' /tmp/.mount_' /proc/mounts
    grep ' /tmp/.mount_' /proc/mounts | awk '{print $3}' | grep -q '^fuse'
    kill "$app_pid" 2>/dev/null || true
    pkill -f '/tmp/.mount_' 2>/dev/null || true
    sleep 2

    # The packed ONNX binding loads on Fedora's libraries, and safeStorage uses the keyring.
    sh scripts/ci-linux-smoke.sh release/linux-unpacked
    ;;

  *)
    echo "Usage: scripts/ci-fedora-setup.sh [inside|user]"
    exit 2
    ;;
esac
