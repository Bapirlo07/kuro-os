#!/usr/bin/env bash
# Kuro OS round 37 — Kuro Browser (apps/browser/kuro-browser). NO sudo, no logout needed for the app itself.
#   · a native GTK4 / WebKitGTK browser: tabs down the side, Spaces (Personal · Study · Private = separate logins),
#     tracker + ad blocking with a per-site shield, HTTPS first, split view, picture-in-picture, and focus blocks
#     that only let your focus sites open. New-tab page shows your Lectern day.
#   · Kuro Desk learns to pin Kuro Browser's PiP window on top (Desk changed: that part needs a logout).
#   · It does NOT become your default browser. To make it the default: xdg-settings set default-web-browser os.bapirlo.Browser.desktop
#   bash ~/bapirlo-os/3700-browser.sh            install
#   bash ~/bapirlo-os/3700-browser.sh restore    remove the app (your browsing data in ~/.local/share/kuro-browser stays)
set -euo pipefail
[ "$(id -u)" -ne 0 ] || { echo "Run WITHOUT sudo."; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/lib/kuro-install.sh"
APPS=${XDG_DATA_HOME:-$HOME/.local/share}/applications
ICONS=${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/scalable/apps
DESK=bapirlo-desk@bapirlo-os

if [ "${1:-}" = restore ]; then
  rm -f "$APPS/os.bapirlo.Browser.desktop" "$ICONS/kuro-browser.svg"
  update-desktop-database "$APPS" 2>/dev/null || true
  echo "Kuro Browser removed from the app grid. Data kept in ~/.local/share/kuro-browser (delete it by hand if you want)."
  exit 0
fi

for dep in WebKit:6.0 Adw:1 Gtk:4.0; do
  python3 -c "import gi; gi.require_version('${dep%%:*}', '${dep#*:}')" 2>/dev/null \
    || { echo "missing ${dep%%:*} ${dep#*:} (webkitgtk-6.0 / libadwaita) — not installing"; exit 1; }
done
chmod +x "$HERE/apps/browser/kuro-browser"
kuro_put "$HERE/apps/browser/kuro-browser.svg" "$ICONS/kuro-browser.svg"
kuro_put "$HERE/apps/browser/os.bapirlo.Browser.desktop" "$APPS/os.bapirlo.Browser.desktop"
sed -i "s#@REPO@#$HERE#g" "$APPS/os.bapirlo.Browser.desktop"
gtk-update-icon-cache -q -t "${ICONS%/scalable/apps}" 2>/dev/null || true
update-desktop-database "$APPS" 2>/dev/null || true
echo "== Kuro Browser installed (app grid: Kuro Browser)"
[ -d "$HERE/desk/$DESK" ] && kuro_sync_ext "$HERE/desk/$DESK" "$DESK" && echo "== Kuro Desk: browser PiP pinning (after logout)"
kuro_done
