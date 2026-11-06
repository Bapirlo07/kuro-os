#!/usr/bin/env bash
# Kuro OS round 31 — Kuro Windows. NO sudo; log out after (new extension).
#   · Window Tabs: drag a window by its title bar onto the top edge of another, wait for the red frame, let go
#     → one frame, a tab strip on top. Super+Alt+J tab with the window behind / pull a tab out,
#     Super+Alt+] / [ next / previous tab, middle-click = close, right-click = pull out.
#   · Kuro Recall: a private timeline of what you had open (on this PC only, 30 days, idle/lock/password
#     managers/incognito never recorded). Search it from the overview ("recall tuesday", or words from a
#     title), Super+Alt+H or the Kuro Recall app opens the timeline; kuro-recall pause|resume|forget.
#   bash ~/bapirlo-os/3100-windows.sh            install
#   bash ~/bapirlo-os/3100-windows.sh restore    take it all out again (your Recall data stays unless you
#                                                 run: kuro-recall forget all)
set -euo pipefail
[ "$(id -u)" -ne 0 ] || { echo "Run WITHOUT sudo."; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/lib/kuro-install.sh"
UUID=bapirlo-windows@bapirlo-os
APPS=${XDG_DATA_HOME:-$HOME/.local/share}/applications
ICONS=${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/scalable/apps

set_enabled() {   # set_enabled on|off
python3 - "$1" "$UUID" <<'PY'
import ast, subprocess, sys
on, uuid = sys.argv[1] == "on", sys.argv[2]
cur = ast.literal_eval(subprocess.check_output(["gsettings", "get", "org.gnome.shell", "enabled-extensions"], text=True).replace("@as ", ""))
new = [e for e in cur if e != uuid] + ([uuid] if on else [])
if new != cur:
    subprocess.check_call(["gsettings", "set", "org.gnome.shell", "enabled-extensions", str(new)])
PY
}

if [ "${1:-}" = restore ]; then
  set_enabled off
  gnome-extensions disable "$UUID" 2>/dev/null || true
  rm -rf "${KURO_EXT_DIR:?}/$UUID"
  rm -f "$APPS/os.bapirlo.Recall.desktop" "$ICONS/kuro-recall.svg"
  update-desktop-database "$APPS" 2>/dev/null || true
  kuro_done
  echo "Removed — log out and back in. Recall data kept in ~/.local/share/bapirlo/recall"
  exit 0
fi

chmod +x "$HERE/bin/kuro-recall" "$HERE/apps/recall/kuro-recall"
kuro_sync_ext "$HERE/round31/$UUID" "$UUID"
kuro_put "$HERE/apps/recall/kuro-recall.svg" "$ICONS/kuro-recall.svg"
kuro_put "$HERE/apps/recall/os.bapirlo.Recall.desktop" "$APPS/os.bapirlo.Recall.desktop"
sed -i "s#@REPO@#$HERE#g" "$APPS/os.bapirlo.Recall.desktop"
gtk-update-icon-cache -q -t "${ICONS%/scalable/apps}" 2>/dev/null || true
update-desktop-database "$APPS" 2>/dev/null || true
mkdir -p "${XDG_DATA_HOME:-$HOME/.local/share}/bapirlo/recall" && chmod 700 "${XDG_DATA_HOME:-$HOME/.local/share}/bapirlo/recall"
set_enabled on
echo "== Kuro Windows installed + enabled (starts after logout)"
kuro_done
echo
echo "Done — log out and back in. Then: drag a window onto another's top edge · Super+Alt+H = Recall"
