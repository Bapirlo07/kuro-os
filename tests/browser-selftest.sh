#!/usr/bin/env bash
# Kuro Browser end-to-end self-test in a sealed headless compositor: own D-Bus, HOME, XDG folders and profile,
# so it can't touch the real session or your browser data. Needs internet for the blocking/HTTPS checks.
#   tests/browser-selftest.sh [OUTDIR]     screenshots + results.json land in OUTDIR (default: a temp folder)
set -uo pipefail
TOP=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/kuro-browser-test-XXXXXX")
OUT=${1:-$T/out}
mkdir -p "$T"/{home,config,data,cache,state,run,www} "$OUT"; chmod 700 "$T/run"
trap '[ -n "${PID:-}" ] && pkill -TERM -s "$PID" 2>/dev/null; sleep 0.5; rm -rf "$T"' EXIT
if command -v ffmpeg >/dev/null; then
  ffmpeg -loglevel error -f lavfi -i testsrc=size=320x180:rate=15 -t 3 -c:v libvpx -b:v 200k "$T/www/clip.webm" || true
fi
SOCK=kuro-browser-test-$$
cat > "$T/inner" <<IN
export HOME=$T/home XDG_CONFIG_HOME=$T/config XDG_DATA_HOME=$T/data XDG_CACHE_HOME=$T/cache XDG_STATE_HOME=$T/state
export XDG_RUNTIME_DIR=$T/run GSETTINGS_BACKEND=memory PULSE_SERVER=unix:/nonexistent
mutter --headless --wayland --no-x11 --wayland-display $SOCK --virtual-monitor 1600x1000 > $T/mutter.log 2>&1 &
for _ in \$(seq 40); do [ -S $T/run/$SOCK ] && break; sleep 0.25; done
export PYTHONFAULTHANDLER=1 WAYLAND_DISPLAY=$SOCK GDK_BACKEND=wayland KURO_BROWSER_HOME=$T/profile KURO_TEST_WWW=$T/www
"$TOP/apps/browser/kuro-browser" --selftest "$OUT"
IN
setsid dbus-run-session -- bash "$T/inner" > "$T/run.log" 2>&1 &
PID=$!
wait "$PID"; RC=$?
cp "$T/run.log" "$OUT/run.log"
grep -E "^(✓|✘)" "$T/run.log"
grep -E "Traceback|Error|CRITICAL" "$T/run.log" | grep -vE "^(✓|✘)" | head -15
echo "screenshots: $OUT"
exit $RC
