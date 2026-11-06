#!/usr/bin/env bash
# Kuro OS round 36 — Kuro Displays: the easy way to run a portable or external monitor.
# Plug it in and the top bar + dock move to it. Super+P = picker (Extend, Mirror, one screen, bars, side, rotate,
# text size, refresh, dim). Super+Shift+B = bars to the screen the pointer is on. Each screen is remembered.
#   bash 3600-displays.sh            install (safe to run again) — works from the next log in
#   bash 3600-displays.sh restore    back to round 35
set -euo pipefail
OS=$(cd "$(dirname "$0")" && pwd)
. "$OS/lib/kuro-install.sh"
BK=~/theme-backups/LATEST-ROUND36
UUID=bapirlo-displays@bapirlo-os
CC=$KURO_EXT_DIR/bapirlo-control-centre@bapirlo-os
DESK=$KURO_EXT_DIR/bapirlo-desk@bapirlo-os
CC_TILES=org.gnome.shell.extensions.bapirlo-control-centre

set_list() {  # set_list on|off SCHEMA_ARGS... KEY ITEM : add or drop one item of a string list
  python3 - "$@" <<'PY'
import ast, subprocess, sys
on, item, key, *schema = sys.argv[1] == "on", sys.argv[2], sys.argv[3], *sys.argv[4:]
base = ["gsettings"] + (["--schemadir", schema[0]] if len(schema) > 1 else [])
sid = schema[-1]
cur = ast.literal_eval(subprocess.check_output(base + ["get", sid, key], text=True).replace("@as ", ""))
new = [e for e in cur if e != item] + ([item] if on else [])
if on and item in cur:
    new = cur
if new != cur:
    subprocess.check_call(base + ["set", sid, key, str(new)])
PY
}

if [[ ${1:-} == restore ]]; then
  [[ -f $BK/cc.js ]] || { echo "no backup in $BK"; exit 1; }
  gnome-extensions disable "$UUID" 2>/dev/null || true
  set_list off "$UUID" enabled-extensions org.gnome.shell
  set_list off displays tiles "$CC/schemas" "$CC_TILES"
  kuro_put "$BK/cc.js" "$CC/cc.js"
  kuro_put "$BK/widgets.js" "$DESK/widgets.js"
  rm -rf "${KURO_EXT_DIR:?}/$UUID" ~/.local/bin/kuro-displays
  echo "round 35 restored — log out and in (your saved screens stay in ~/.local/state/bapirlo/displays.json)"
  exit 0
fi

mkdir -p "$BK"
[[ -f $BK/cc.js ]] || cp -p "$CC/cc.js" "$BK/cc.js"
[[ -f $BK/widgets.js ]] || cp -p "$DESK/widgets.js" "$BK/widgets.js"
kuro_sync_ext "$OS/round36/$UUID" "$UUID"
kuro_put "$OS/control-centre/bapirlo-control-centre@bapirlo-os/cc.js" "$CC/cc.js"
kuro_put "$OS/desk/bapirlo-desk@bapirlo-os/widgets.js" "$DESK/widgets.js"
ln -sf "$OS/bin/kuro-displays" ~/.local/bin/kuro-displays
set_list on "$UUID" enabled-extensions org.gnome.shell
set_list on displays tiles "$CC/schemas" "$CC_TILES"
kuro_done
echo "round 36 installed — log out and in, then Super+P"
