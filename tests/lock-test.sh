#!/usr/bin/env bash
# bapirlo-lockd against a fake GNOME ScreenSaver on a private bus. Never locks the real session.
# Run from a copy, so it can't find bapirlo-vault next to it and lock the real Vault.
set -uo pipefail
TOP=$(git rev-parse --show-toplevel)
S=$(mktemp -d "${TMPDIR:-/tmp}/kuro-locktest-XXXXXX"); trap 'rm -rf "$S"' EXIT
cp "$TOP/bin/bapirlo-lockd" "$S/lockd"
mkdir "$S/bin"
printf '#!/bin/sh\necho "$*" >> "%s/notified"\n' "$S" > "$S/bin/notify-send"
printf '#!/bin/sh\nexit 1\n' > "$S/bin/dm-tool"
chmod +x "$S/bin/"*
cat > "$S/fake.py" <<'PY'
import sys
from gi.repository import Gio, GLib
mode = sys.argv[1]   # good: Lock works. stuck: Lock is accepted but nothing locks
XML = """<node><interface name="org.gnome.ScreenSaver"><method name="Lock"/>
<method name="GetActive"><arg type="b" direction="out"/></method></interface></node>"""
active = [False]
def call(conn, sender, path, iface, method, params, inv):
    if method == "Lock":
        active[0] = mode == "good"
        inv.return_value(None)
    else:
        inv.return_value(GLib.Variant("(b)", (active[0],)))
def got(conn, name):
    conn.register_object("/org/gnome/ScreenSaver", Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0], call, None, None)
Gio.bus_own_name(Gio.BusType.SESSION, "org.gnome.ScreenSaver", 0, got, None, None)
print("up", flush=True)
GLib.MainLoop().run()
PY
scenario() {  # scenario MODE: runs lockd --lock-now, prints "<exit> <notified?>"
  rm -f "$S/notified"
  mkdir -p "$S/run"; chmod 700 "$S/run"
  XDG_RUNTIME_DIR=$S/run dbus-run-session -- bash -c '
    if [ "$1" != none ]; then python3 "$2/fake.py" "$1" > /dev/null & f=$!; sleep 0.5; fi
    env -u XDG_SESSION_PATH PATH="$2/bin:$PATH" python3 "$2/lockd" --lock-now > "$2/log" 2>&1
    rc=$?; [ -n "${f:-}" ] && kill $f
    exit $rc' _ "$1" "$S"
  echo "$? $([ -s "$S/notified" ] && echo told || echo silent)"
}
fails=0
expect() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: got '$2', wanted '$3'"; sed 's/^/      /' "$S/log"; fails=1; fi; }
expect "GNOME locks: success, no alarm" "$(scenario good)" "0 silent"
expect "GNOME accepts but doesn't lock: failure, and you are told" "$(scenario stuck)" "1 told"
expect "no way to lock at all: failure, and you are told" "$(scenario none)" "1 told"
exit $fails
