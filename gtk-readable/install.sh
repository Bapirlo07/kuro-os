#!/usr/bin/env bash
# Kuro OS — keep GTK 4 apps (Files, Settings, …) readable when the system is in light mode.
#   bash gtk-readable/install.sh           install (no sudo; open apps pick it up when reopened)
#   bash gtk-readable/install.sh restore   take it out again
# Adds kuro-readable.css as the last import of ~/.config/gtk-4.0/gtk.css and of Theme Studio's saved
# "original" gtk.css, and keeps Theme Studio's record of gtk.css in step so it doesn't mistake this
# edit for a new original. studio/studio.py writes the same import line whenever a look is applied.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
GTK4=~/.config/gtk-4.0
GCSS=$GTK4/gtk.css
ORIG=~/.local/share/bapirlo/theme-studio/originals/$(printf %s "${HOME#/}" | tr / %)%.config%gtk-4.0%gtk.css
ACTIVE=~/.local/state/bapirlo/studio/active.json
LINE="@import url(\"$HOME/.config/gtk-4.0/kuro-readable.css\");"
BK=~/theme-backups/$(date +%Y%m%d-%H%M%S)-gtk-readable

if [[ ${1:-} == restore ]]; then
  for f in "$GCSS" "$ORIG"; do [[ -f $f ]] && sed -i '\#kuro-readable.css#d' "$f"; done
  rm -f "$GTK4/kuro-readable.css"
else
  mkdir -p "$BK"
  for f in "$GCSS" "$ORIG" "$ACTIVE"; do [[ -f $f ]] && cp -a "$f" "$BK/"; done
  echo "backup: $BK"
  # always regenerate from the installed libadwaita, so a libadwaita update can't leave it stale
  python3 "$HERE/generate.py" "$GTK4/kuro-readable.css" || cp "$HERE/kuro-readable.css" "$GTK4/kuro-readable.css"
  for f in "$GCSS" "$ORIG"; do
    [[ -f $f ]] || continue
    grep -qF 'kuro-readable.css' "$f" || printf '%s\n' "$LINE" >> "$f"
  done
fi

# Theme Studio remembers the hash of the gtk.css it wrote; move it to the edited file
if [[ -f $ACTIVE ]]; then
  python3 - "$ACTIVE" "$GCSS" <<'EOF'
import hashlib, json, sys
a, g = sys.argv[1], sys.argv[2]
s = json.load(open(a))
if g in s.get("written", {}):
    s["written"][g] = hashlib.sha1(open(g, "rb").read()).hexdigest()
    json.dump(s, open(a, "w"), indent=1)
EOF
fi
echo "done — close and reopen Files (or any GTK 4 app) to see it"
