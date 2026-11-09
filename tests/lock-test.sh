#!/usr/bin/env bash
# bapirlo-lockd against a fake GNOME ScreenSaver on a private bus. Never locks the real session.
# Run from a copy, so it can't find bapirlo-vault next to it and lock the real Vault.
set -uo pipefail
TOP=$(git rev-parse --show-toplevel)
S=$(mktemp -d "${TMPDIR:-/tmp}/kuro-locktest-XXXXXX"); trap 'rm -rf "$S"' EXIT
# "GNOME Shell's binary" here is a copy of the Python interpreter at a path only this test uses. lockd's copy trusts that
# path instead of /usr/bin/gnome-shell; lockd-strict also keeps the real check that it runs as GNOME Shell's service.
mkdir "$S/shell"; cp -L "$(command -v python3)" "$S/shell/gnome-shell"
cp "$TOP/bin/bapirlo-lockd" "$S/lockd-strict"
sed -i "s|^SHELL_EXE = .*|SHELL_EXE = \"$S/shell/gnome-shell\"|; s|^CHECK_LOGIN_SESSION = True|CHECK_LOGIN_SESSION = False|" "$S/lockd-strict"
sed "s|^SHELL_UNIT = .*|SHELL_UNIT = re.compile(r\".\")|" "$S/lockd-strict" > "$S/lockd"
grep -q "^SHELL_EXE = \"$S/shell" "$S/lockd" && grep -q '^SHELL_UNIT = re.compile(r".")' "$S/lockd" || { echo "FAIL  the test couldn't point lockd at its stand-in binary"; exit 1; }
mkdir "$S/bin"
printf '#!/bin/sh\necho "$*" >> "%s/notified"\n' "$S" > "$S/bin/notify-send"
# dm-tool says "done" without locking anything: it must not count (GDM has no dm-tool lock)
printf '#!/bin/sh\necho "$*" >> "%s/dmtool"\nexit 0\n' "$S" > "$S/bin/dm-tool"
chmod +x "$S/bin/"*
cat > "$S/fake.py" <<'PY'
import sys
from gi.repository import Gio, GLib
mode, calls = sys.argv[1], sys.argv[2]
if mode != "impostor":      # every fake but one calls itself gnome-shell: the name must make no difference
    import ctypes
    ctypes.CDLL(None).prctl(15, b"gnome-shell", 0, 0, 0)     # PR_SET_NAME
# impostor: some other program owns GNOME Shell's name and says the screen is locked
# namefake: the same, but it also names itself gnome-shell, argv[0] and /proc/PID/comm (Codex finding 24)
# forwarder: only org.gnome.ScreenSaver answers (GNOME's forwarding service, or a stand-in), saying locked
# good: Lock works. stuck: Lock is accepted but nothing locks. hang: Lock is never answered and nothing locks.
# locked: already locked, and Lock is never answered. slow: Lock is never answered, the screen locks after 6 s.
# busy: the shell answers nothing for 3 s, then the screen is locked.
XML = """<node><interface name="org.gnome.ScreenSaver"><method name="Lock"/>
<method name="GetActive"><arg type="b" direction="out"/></method></interface></node>"""
active = [mode in ("locked", "impostor", "namefake", "forwarder")]
kept = []
def later(seconds, fn):
    GLib.timeout_add(int(seconds * 1000), lambda: (fn(), False)[1])
def call(conn, sender, path, iface, method, params, inv):
    if method == "Lock":
        open(calls, "a").write("Lock\n")
        if mode == "good":
            active[0] = True
        if mode == "slow":
            later(6, lambda: active.__setitem__(0, True))
        if mode == "busy":
            active[0] = True
            frozen[0] = True
            later(3, lambda: frozen.__setitem__(0, False))
        if mode in ("good", "stuck"):
            inv.return_value(None)
        else:
            kept.append(inv)
    elif frozen[0]:
        later(2.5, lambda: inv.return_value(GLib.Variant("(b)", (active[0],))))
    else:
        inv.return_value(GLib.Variant("(b)", (active[0],)))
frozen = [False]
def got(conn, name):
    conn.register_object("/org/gnome/ScreenSaver", Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0], call, None, None)
Gio.bus_own_name(Gio.BusType.SESSION, "org.gnome.ScreenSaver" if mode == "forwarder" else "org.gnome.Shell.ScreenShield",
                 0, got, None, None)
print("up", flush=True)
GLib.MainLoop().run()
PY
scenario() {  # scenario MODE [LOCKD]: runs lockd --lock-now, prints "<exit> <notified?>"; Lock calls in $S/calls, seconds in $S/took
  rm -f "$S/notified" "$S/calls" "$S/dmtool"
  local t0=$SECONDS
  mkdir -p "$S/run"; chmod 700 "$S/run"
  XDG_RUNTIME_DIR=$S/run dbus-run-session -- bash -c '
    case $1 in
      none) ;;
      impostor|namefake) (exec -a gnome-shell python3 "$2/fake.py" "$1" "$2/calls" > /dev/null) & f=$! ;;   # not the trusted binary
      *) PYTHONHOME=/usr "$2/shell/gnome-shell" "$2/fake.py" "$1" "$2/calls" > /dev/null & f=$! ;;
    esac
    [ -n "${f:-}" ] && sleep 0.5
    XDG_SESSION_PATH=/org/freedesktop/DisplayManager/Session0 PATH="$2/bin:$PATH" python3 "$2/$3" --lock-now > "$2/log" 2>&1
    rc=$?; [ -n "${f:-}" ] && kill $f
    exit $rc' _ "$1" "$S" "${2:-lockd}"
  local rc=$?
  echo $((SECONDS - t0)) > "$S/took"
  echo "$rc $([ -s "$S/notified" ] && echo told || echo silent)"
}
fails=0
expect() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: got '$2', wanted '$3'"; sed 's/^/      /' "$S/log"; fails=1; fi; }
expect "GNOME locks: success, no alarm" "$(scenario good)" "0 silent"
expect "GNOME accepts but doesn't lock: failure, and you are told" "$(scenario stuck)" "1 told"
expect "no way to lock at all: failure, and you are told" "$(scenario none)" "1 told"
expect "GNOME never answers and doesn't lock: failure, and you are told" "$(scenario hang)" "1 told"
# what the real test on 2026-11-07 hit: two false alarms, and suspend held up 5 s
expect "already locked, Lock never answered: success, no alarm" "$(scenario locked)" "0 silent"
expect "already locked: doesn't ask again" "$([ -e "$S/calls" ] && echo asked || echo no)" "no"
expect "already locked: returns at once" "$([ "$(cat "$S/took")" -le 2 ] && echo fast || echo "slow: $(cat "$S/took") s")" "fast"
# a lock screen that takes longer than a D-Bus call may wait
expect "locks after 6 s, Lock never answered: success, no alarm" "$(scenario slow)" "0 silent"
expect "a shell too busy to answer for 3 s: success, no alarm" "$(scenario busy)" "0 silent"
# Codex finding 21: only GNOME's own state counts, never a reply or an exit code
expect "dm-tool says done but GNOME didn't lock: failure, and you are told" "$(scenario stuck)" "1 told"
expect "dm-tool is never asked" "$([ -e "$S/dmtool" ] && echo asked || echo no)" "no"
expect "nothing to lock with, dm-tool says done: failure, and you are told" "$(scenario none)" "1 told"
expect "a stand-in says the screen is locked: not trusted, you are told" "$(scenario impostor)" "1 told"
expect "a LightDM session path in the environment changes nothing" "$(scenario good)" "0 silent"
expect "only the forwarding name says locked: not trusted, you are told" "$(scenario forwarder)" "1 told"
# Codex finding 24: a name is not an identity
expect "a stand-in named gnome-shell (comm and argv[0]) says locked: not trusted, you are told" "$(scenario namefake)" "1 told"
expect "  and the log says which program it really is" "$(grep -q "its program is $(readlink -f "$(command -v python3)")" "$S/log" && echo said || echo silent)" "said"
expect "GNOME Shell's binary outside your GNOME Shell service: not trusted, you are told" "$(scenario good lockd-strict)" "1 told"
exit $fails
