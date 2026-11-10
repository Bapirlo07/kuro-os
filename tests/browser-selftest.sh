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
# a stand-in wallpaper (the real one is never read) and two Kuro apps for the K hub
python3 - "$T/www/wall.ppm" <<'PY'
import sys
w, h = 480, 270
px = bytearray()
for y in range(h):
    for x in range(w):
        px += bytes((40 + x * 200 // w, 20 + y * 60 // h, 90 + (w - x) * 140 // w))
open(sys.argv[1], "wb").write(b"P6 %d %d 255\n" % (w, h) + px)
open(sys.argv[1].replace("wall.ppm", "wall2.ppm"), "wb").write(b"P6 %d %d 255\n" % (w, h) + bytes(px[::-1]))
PY
mkdir -p "$T/data/applications"
for id in os.bapirlo.TestApp lectern; do
  printf '[Desktop Entry]\nType=Application\nName=%s\nExec=true\nIcon=applications-science\n' \
    "$([ $id = lectern ] && echo Lectern || echo 'Kuro Test App')" > "$T/data/applications/$id.desktop"
done
# stand-ins: Piper (writes a short silent wav), kuro-study (records the card), bapirlo-tidy (files into Lessons/)
mkdir -p "$T/bin" "$T/profile/data/voices"
cat > "$T/bin/piper" <<'PY'
#!/usr/bin/env python3
import sys, wave
text = sys.stdin.read()
out = sys.argv[sys.argv.index("--output_file") + 1]
open(out + ".said", "w").write(text)
with wave.open(out, "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(b"\0\0" * 32000)
PY
cat > "$T/bin/kuro-study" <<'SH'
#!/bin/sh
printf '%s\n' "$@" > "$KURO_TEST_WWW/card.txt"
echo "added to Lectern"
SH
cat > "$T/bin/bapirlo-tidy" <<'SH'
#!/bin/sh
f="$2"; mod="${4:-none}"; d="$(dirname "$f")/Documents/Lessons/$mod"
mkdir -p "$d" && mv "$f" "$d/" && printf '{"ok": true, "to": "%s/%s", "folder": "Documents/Lessons/%s"}\n' "$d" "$(basename "$f")" "$mod"
SH
chmod +x "$T/bin/"*
touch "$T/profile/data/voices/en_GB-alba-medium.onnx" "$T/profile/data/voices/en_GB-alba-medium.onnx.json"
SOCK=kuro-browser-test-$$
cat > "$T/inner" <<IN
export HOME=$T/home XDG_CONFIG_HOME=$T/config XDG_DATA_HOME=$T/data XDG_CACHE_HOME=$T/cache XDG_STATE_HOME=$T/state
export XDG_RUNTIME_DIR=$T/run GSETTINGS_BACKEND=memory PULSE_SERVER=unix:/nonexistent
mutter --headless --wayland --no-x11 --wayland-display $SOCK --virtual-monitor 1600x1000 > $T/mutter.log 2>&1 &
for _ in \$(seq 40); do [ -S $T/run/$SOCK ] && break; sleep 0.25; done
export PYTHONFAULTHANDLER=1 WAYLAND_DISPLAY=$SOCK GDK_BACKEND=wayland KURO_BROWSER_HOME=$T/profile KURO_TEST_WWW=$T/www KURO_BROWSER_WALLPAPER=$T/www/wall.ppm KURO_PIPER=$T/bin/piper KURO_STUDY=$T/bin/kuro-study KURO_TIDY=$T/bin/bapirlo-tidy KURO_BROWSER_AUDIO=fakesink KURO_GSCONNECT=os.bapirlo.TestPhone KURO_MPRIS_NAME=org.mpris.MediaPlayer2.KuroTest KURO_LISTS_DELAY=2
echo -n kuro-test | gnome-keyring-daemon --unlock --components=secrets > /dev/null 2>&1   # a throwaway keyring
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
