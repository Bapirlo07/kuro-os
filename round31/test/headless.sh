#!/usr/bin/env bash
# Throwaway headless GNOME Shell with Kuro Windows, isolated from the real session (own D-Bus, dconf, XDG dirs).
#   bash headless.sh &   then: bash ../../media-widget/test/drive.sh eval 'JS'   (T=/tmp/claude-1000/kuro-r31-test)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
OS=$(cd "$HERE/../.." && pwd)
T=${T:-/tmp/claude-1000/kuro-r31-test}
rm -rf "$T"; mkdir -p "$T"/{config,data/gnome-shell/extensions,data/applications,cache,state}
cp -r "$HERE/../bapirlo-windows@bapirlo-os" "$T/data/gnome-shell/extensions/"
glib-compile-schemas "$T/data/gnome-shell/extensions/bapirlo-windows@bapirlo-os/schemas"
ln -s "$OS/media-widget/test/testhelper@bapirlo-os" "$T/data/gnome-shell/extensions/"
sed "s#@REPO@#$OS#g" "$OS/apps/recall/os.bapirlo.Recall.desktop" > "$T/data/applications/os.bapirlo.Recall.desktop"
printf '[Desktop Entry]\nType=Application\nName=Test Window\nExec=true\nIcon=text-editor\nStartupWMClass=kuro.testwin\n' > "$T/data/applications/kuro.testwin.desktop"
ln -s ~/.local/share/fonts "$T/data/fonts"
export XDG_CONFIG_HOME=$T/config XDG_DATA_HOME=$T/data XDG_CACHE_HOME=$T/cache XDG_STATE_HOME=$T/state
export PULSE_SERVER=unix:/nonexistent GSETTINGS_BACKEND=dconf
exec dbus-run-session -- bash -c '
  set -e
  g() { gsettings set "$@"; }
  g org.gnome.shell enabled-extensions "[\"bapirlo-windows@bapirlo-os\", \"testhelper@bapirlo-os\"]"
  g org.gnome.shell disable-user-extensions false
  g org.gnome.shell welcome-dialog-last-shown-version "999"
  g org.gnome.desktop.interface color-scheme prefer-dark
  g org.gnome.desktop.interface enable-hot-corners false
  echo "DBUS_SESSION_BUS_ADDRESS=$DBUS_SESSION_BUS_ADDRESS" > '"$T"'/env
  echo "export XDG_CONFIG_HOME='"$T"'/config XDG_DATA_HOME='"$T"'/data XDG_CACHE_HOME='"$T"'/cache WAYLAND_DISPLAY=kuro-r31" >> '"$T"'/env
  exec gnome-shell --headless --wayland --no-x11 --wayland-display kuro-r31 --virtual-monitor 1920x1200 2>&1 | tee '"$T"'/shell.log
'
