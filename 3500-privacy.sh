#!/usr/bin/env bash
# Kuro OS round 35 — Kuro Privacy Screen v2 (in Kuro Windows): frosted glass over your windows.
# Super+Ctrl+P on/off, Super+Ctrl+Shift+P = Spotlight / Focus / Hide all; sensitive apps + banking tabs are
# frosted on their own; top-bar chip; Control Centre tile "Privacy". Super+scroll sizes the spotlight.
#   bash 3500-privacy.sh            install (safe to run again) — works from the next log in
#   bash 3500-privacy.sh restore    back to round 34
set -euo pipefail
OS=$(cd "$(dirname "$0")" && pwd)
. "$OS/lib/kuro-install.sh"
BK=~/theme-backups/LATEST-ROUND35
EXT=$KURO_EXT_DIR/bapirlo-windows@bapirlo-os
CC=$KURO_EXT_DIR/bapirlo-control-centre@bapirlo-os

if [[ ${1:-} == restore ]]; then
  [[ -d $BK/windows ]] || { echo "no backup in $BK"; exit 1; }
  kuro_sync_ext "$BK/windows" bapirlo-windows@bapirlo-os
  rm -f "$EXT/privacy.js" ~/.local/bin/kuro-privacy
  [[ -f $BK/cc.js ]] && kuro_put "$BK/cc.js" "$CC/cc.js"
  echo "round 35 restored — log out and in"
  exit 0
fi

mkdir -p "$BK"
[[ -d $BK/windows ]] || cp -a "$EXT" "$BK/windows"
[[ -f $BK/cc.js ]] || cp -p "$CC/cc.js" "$BK/cc.js"
kuro_put "$OS/control-centre/bapirlo-control-centre@bapirlo-os/cc.js" "$CC/cc.js"
kuro_sync_ext "$OS/round31/bapirlo-windows@bapirlo-os" bapirlo-windows@bapirlo-os
ln -sf "$OS/bin/kuro-privacy" ~/.local/bin/kuro-privacy
kuro_done
echo "round 35 installed — log out and in, then Super+Ctrl+P (or: kuro-privacy)"
