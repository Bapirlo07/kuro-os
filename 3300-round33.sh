#!/usr/bin/env bash
# Kuro OS round 33/34 — Kuro Spaces + touchpad gestures + Kuro Switcher (Super+Tab previews) in Kuro Windows, + Battery Brain (in Kuro Power).
#   bash 3300-round33.sh            install (safe to run again)
#   bash 3300-round33.sh restore    back to round 32
# Spaces / gestures load at the next log in; Battery Brain and the Kuro Battery app work straight away.
set -euo pipefail
OS=$(cd "$(dirname "$0")" && pwd)
BK=~/theme-backups/LATEST-ROUND33
EXT=~/.local/share/gnome-shell/extensions/bapirlo-windows@bapirlo-os
APPS=~/.local/share/applications
ICONS=~/.local/share/icons/hicolor/scalable/apps

if [[ ${1:-} == restore ]]; then
  [[ -d $BK/windows ]] && { rm -rf "$EXT"; cp -a "$BK/windows" "$EXT"; }
  [[ -f $BK/kuro-power ]] && cp "$BK/kuro-power" "$OS/bin/kuro-power"
  [[ -f $BK/kuro ]] && cp "$BK/kuro" "$OS/bin/kuro"
  python3 - <<'EOF'
import json, os, subprocess
st = os.path.expanduser("~/.local/state/bapirlo/battery/state.json")
try:
    for e in json.load(open(st)).get("slowed", {}).values():
        for u in e.get("scopes", []):
            subprocess.run(["systemctl", "--user", "set-property", "--runtime", u, "CPUQuota="], capture_output=True)
except (OSError, ValueError):
    pass
EOF
  rm -f "$APPS/os.bapirlo.Battery.desktop" "$ICONS/kuro-battery.svg"
  systemctl --user restart kuro-power.service 2>/dev/null || true
  echo "round 33 restored — log out and in for Kuro Windows (your Spaces stay in ~/.local/share/bapirlo/spaces.json)"
  exit 0
fi

mkdir -p "$BK"
[[ -d $BK/windows ]] || cp -a "$EXT" "$BK/windows"
[[ -f $BK/kuro-power ]] || cp "$HOME/theme-backups/LATEST-ROUND32/kuro-power.pre-r33" "$BK/kuro-power" 2>/dev/null || true
[[ -f $BK/kuro ]] || git -C "$OS" show HEAD:bin/kuro > "$BK/kuro" 2>/dev/null || true

# Kuro Windows: Spaces + touchpad gestures (next log in)
for f in extension.js spaces.js touch.js switcher.js stylesheet.css tabs.js recall.js metadata.json; do
  cp "$OS/round31/bapirlo-windows@bapirlo-os/$f" "$EXT/$f"
done
cp "$OS/round31/bapirlo-windows@bapirlo-os/schemas/"*.xml "$EXT/schemas/"
glib-compile-schemas "$EXT/schemas"

# Battery Brain: the watcher picks it up on restart; the Kuro Battery app goes in the app grid
mkdir -p "$APPS" "$ICONS"
sed "s#@REPO@#$OS#g" "$OS/apps/battery/os.bapirlo.Battery.desktop" > "$APPS/os.bapirlo.Battery.desktop"
cp "$OS/apps/battery/kuro-battery.svg" "$ICONS/kuro-battery.svg"
gtk-update-icon-cache -q -t ~/.local/share/icons/hicolor 2>/dev/null || true
update-desktop-database -q "$APPS" 2>/dev/null || true
systemctl --user restart kuro-power.service

rm -f ~/.local/state/bapirlo/whats-new-seen
echo "round 33 installed — log out and in once for Spaces + touchpad gestures; Kuro Battery works now"
