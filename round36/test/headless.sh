#!/usr/bin/env bash
# Throwaway headless GNOME Shell with the real bars + Kuro Displays, isolated from the real session (own D-Bus,
# dconf, XDG dirs). Hotplug a fake portable monitor with test/plug.py.
#   bash headless.sh &   then: T=$T bash ../../media-widget/test/drive.sh eval 'JS'
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
OS=$(cd "$HERE/../.." && pwd)
T=${T:-/tmp/claude-1000/kuro-r36-test}
INST=~/.local/share/gnome-shell/extensions
rm -rf "$T"; mkdir -p "$T"/{config,data/gnome-shell/extensions,data/themes,cache,state}
E=$T/data/gnome-shell/extensions
[[ -d $HERE/../bapirlo-displays@bapirlo-os ]] && { cp -r "$HERE/../bapirlo-displays@bapirlo-os" "$E/"; glib-compile-schemas "$E/bapirlo-displays@bapirlo-os/schemas" 2>/dev/null || true; }
ln -s "$OS/media-widget/test/testhelper@bapirlo-os" "$E/"
# only the extensions that put something on a monitor; nothing that touches hardware or real state
SET="${SET:-user-theme@gnome-shell-extensions.gcampax.github.com dash-to-dock@micxgx.gmail.com arcmenu@arcmenu.com bapirlo-bar@bapirlo-os bapirlo-island@bapirlo-os bapirlo-media@bapirlo-os bapirlo-control-centre@bapirlo-os bapirlo-desk@bapirlo-os}"
for u in $SET; do [[ -d $INST/$u ]] && cp -r "$INST/$u" "$E/"; done
cp "$OS/desk/bapirlo-desk@bapirlo-os/widgets.js" "$E/bapirlo-desk@bapirlo-os/"
cp "$OS/control-centre/bapirlo-control-centre@bapirlo-os/cc.js" "$E/bapirlo-control-centre@bapirlo-os/"
ln -s ~/.local/share/themes "$T/data/themes-real" 2>/dev/null || true
cp -r ~/.local/share/themes/* "$T/data/themes/" 2>/dev/null || true
cp -r ~/.themes/* "$T/data/themes/" 2>/dev/null || true
ln -s ~/.local/share/fonts "$T/data/fonts"
[[ -d ~/.local/share/icons ]] && ln -s ~/.local/share/icons "$T/data/icons"
dconf dump /org/gnome/shell/extensions/ > "$T/ext.dconf"
dconf dump /org/gnome/desktop/interface/ > "$T/iface.dconf"
LIST="\"testhelper@bapirlo-os\""
for u in $SET; do LIST="$LIST, \"$u\""; done
[[ -d $E/bapirlo-displays@bapirlo-os ]] && LIST="$LIST, \"bapirlo-displays@bapirlo-os\""
export XDG_CONFIG_HOME=$T/config XDG_DATA_HOME=$T/data XDG_CACHE_HOME=$T/cache XDG_STATE_HOME=$T/state
export PULSE_SERVER=unix:/nonexistent GSETTINGS_BACKEND=dconf
exec dbus-run-session -- bash -c '
  set -e
  dconf load /org/gnome/shell/extensions/ < '"$T"'/ext.dconf
  dconf load /org/gnome/desktop/interface/ < '"$T"'/iface.dconf
  g() { gsettings set "$@"; }
  g org.gnome.shell enabled-extensions '"'[$LIST]'"'
  g org.gnome.shell disable-user-extensions false
  g org.gnome.shell welcome-dialog-last-shown-version "999"
  echo "DBUS_SESSION_BUS_ADDRESS=$DBUS_SESSION_BUS_ADDRESS" > '"$T"'/env
  echo "export XDG_CONFIG_HOME='"$T"'/config XDG_DATA_HOME='"$T"'/data XDG_CACHE_HOME='"$T"'/cache XDG_STATE_HOME='"$T"'/state WAYLAND_DISPLAY=kuro-r36" >> '"$T"'/env
  exec gnome-shell --headless --wayland --no-x11 --wayland-display kuro-r36 --virtual-monitor ${MON:-2560x1600} ${MON2:+--virtual-monitor $MON2} 2>&1 | tee '"$T"'/shell.log
'
