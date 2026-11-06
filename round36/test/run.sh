#!/usr/bin/env bash
# Start the test shell fresh. Prints nothing else; use with: T=... drive.sh
T=${T:-/tmp/claude-1000/kuro-r36-test}
[[ -f $T/shell.pid ]] && { kill "$(cat "$T/plug.pid" 2>/dev/null)" 2>/dev/null; kill "$(cat "$T/shell.pid")" 2>/dev/null; sleep 1; }
for p in $(pgrep -x gnome-shell); do grep -qa -- '--headless' /proc/$p/cmdline && grep -qa 'kuro-r36' /proc/$p/cmdline && kill "$p"; done
sleep 1
HERE=$(cd "$(dirname "$0")" && pwd)
setsid nohup bash "$HERE/headless.sh" > /tmp/claude-1000/kuro-r36.out 2>&1 < /dev/null &
echo $! > /tmp/claude-1000/kuro-r36.pid
sleep 2
for i in $(seq 50); do [[ -f $T/env ]] && break; sleep 0.3; done
T=$T timeout 45 bash "$HERE/../../media-widget/test/drive.sh" wait && echo READY
