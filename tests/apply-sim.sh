#!/usr/bin/env bash
# Prove bapirlo-apply's safety paths without touching anything real: a cloned repo in a fake HOME, with stand-ins for
# sudo, journalctl, gnome-extensions, gsettings and pgrep. Takes a few minutes (each apply runs the real checks).
#   bash tests/apply-sim.sh
set -uo pipefail
SRC=$(git rev-parse --show-toplevel)
S=$(mktemp -d "${TMPDIR:-/tmp}/kuro-applysim-XXXXXX"); trap 'rm -rf "$S"' EXIT
export BAPIRLO_DEV=${BAPIRLO_DEV:-$HOME/.local/share/bapirlo-dev}
REAL=$PATH
mkdir -p "$S/home" "$S/bin"; H=$S/home
EXT=$H/.local/share/gnome-shell/extensions
git clone -q "$SRC" "$H/bapirlo-os" --branch "$(git branch --show-current)"
R=$H/bapirlo-os
export GIT_AUTHOR_NAME=sim GIT_AUTHOR_EMAIL=sim@example.invalid GIT_COMMITTER_NAME=sim GIT_COMMITTER_EMAIL=sim@example.invalid
git -C "$R" checkout -q -B main
U=bapirlo-displays@bapirlo-os
mkdir -p "$EXT"; cp -rL "$R/round36/$U" "$EXT/$U"
cat > "$S/bin/sudo" <<'X'
#!/bin/bash
echo "$*" >> "$SIM/sudo.log"; [ "${SIM_SUDO_FAIL:-}" != 1 ]
X
cat > "$S/bin/journalctl" <<'X'
#!/bin/bash
case "$*" in *show-cursor*) echo "-- cursor: c1";; *) cat "$SIM/journal" 2>/dev/null;; esac
X
cat > "$S/bin/gnome-extensions" <<'X'
#!/bin/bash
case $1 in
  info) echo "State: ACTIVE";;
  disable) if [ "${SIM_SIGNALS:-}" = 1 ]; then kill -INT $PPID; kill -INT $PPID; kill -TERM $PPID; sleep 0.3; fi;;
  enable) [ "${SIM_BOOM:-}" = 1 ] && echo "JS ERROR: TypeError: boom in $2" >> "$SIM/journal";;
esac; exit 0
X
cat > "$S/bin/gsettings" <<X
#!/bin/bash
[ "\$1" = get ] && { echo "['$U']"; exit 0; }
exec /usr/bin/gsettings "\$@"
X
cat > "$S/bin/pgrep" <<'X'
#!/bin/bash
for a in "$@"; do last=$a; done
if [ "$last" = gnome-shell ]; then echo "$(cat "$SIM/shellpid") /usr/bin/gnome-shell --mode=user"; exit 0; fi
[ "$last" = "${SIM_BUSY:-none}" ] && exit 0
exit 1
X
cat > "$S/bin/ps" <<'X'
#!/bin/bash
echo 60
X
chmod +x "$S"/bin/*
export SIM=$S PATH=$S/bin:$REAL HOME=$H
echo 1000 > "$S/shellpid"; : > "$S/sudo.log"
pass=0 bad=0
ok() { if [ "$1" = 0 ]; then echo "ok    $2"; pass=$((pass+1)); else echo "FAIL  $2"; bad=$((bad+1)); tail -8 "$S/out" 2>/dev/null | sed 's/^/        /'; fi; }
is() { [ "$@" ]; }
A="$R/bin/bapirlo-apply"
run() { printf '%s\n' "$1" | script -qec "$A $1" /dev/null > "$S/out" 2>&1; }
head_() { git -C "$R" rev-parse main; }
mk() {  # mk BRANCH FILE TEXT : one commit on a new branch
  git -C "$R" checkout -q -b "$1" main; printf '\n%s\n' "$3" >> "$R/$2"; git -C "$R" add -A; git -C "$R" commit -q -m "$1"; git -C "$R" checkout -q main
}
CSS=round36/$U/stylesheet.css JS=round36/$U/ui.js

echo "1. CSS change, clean log"
mk good-css "$CSS" '.sim-good { color: red; }'
pre=$(head_); run good-css; rc=$?
ok "$rc" "exit 0"; is "$(head_)" != "$pre"; ok $? "main moved"
grep -q sim-good "$EXT/$U/stylesheet.css"; ok $? "extension installed"
grep -q timeshift "$S/sudo.log"; ok $? "snapshot taken"
is ! -f "$H/.local/state/bapirlo/apply/pending.json"; ok $? "nothing left pending"

echo "2. New error in the log rolls everything back"
mk bad-js "$JS" '// sim-bad'
pre=$(head_); SIM_BOOM=1 run bad-js; rc=$?
is "$rc" != 0; ok $? "exit non-zero"; is "$(head_)" = "$pre"; ok $? "main is back"
grep -q sim-bad "$EXT/$U/ui.js"; is $? != 0; ok $? "extension restored"
is -z "$(git -C "$R" status --porcelain)"; ok $? "tree clean"
: > "$S/journal"

echo "3. Package manager running: refuses"
mk busy "$CSS" '.sim-busy {}'
pre=$(head_); before=$(wc -l < "$S/sudo.log"); SIM_BUSY=paru run busy; rc=$?
is "$rc" != 0; ok $? "refused"; is "$(head_)" = "$pre"; ok $? "main untouched"; is "$(wc -l < "$S/sudo.log")" = "$before"; ok $? "no snapshot attempted"

echo "4. Snapshot fails: nothing changes"
SIM_SUDO_FAIL=1 run busy; rc=$?
is "$rc" != 0; ok $? "refused"; is "$(head_)" = "$pre"; ok $? "main untouched"

echo "5. A failing check blocks it"
git -C "$R" checkout -q -b broken main; echo 'if then fi (' > "$R/bin/sim-broken.sh"; git -C "$R" add -A; git -C "$R" commit -q -m broken; git -C "$R" checkout -q main
run broken; rc=$?
is "$rc" != 0; ok $? "refused"; is "$(head_)" = "$pre"; ok $? "main untouched"

echo "6. Wrong confirmation: nothing changes"
printf 'nope\n' | script -qec "$A busy" /dev/null > "$S/out" 2>&1; rc=$?
is "$rc" != 0; ok $? "refused"; is "$(head_)" = "$pre"; ok $? "main untouched"

echo "7. Only one at a time"
python3 - "$H/.local/state/bapirlo/apply/lock" "$A" <<'PY'
import fcntl, subprocess, sys
f = open(sys.argv[1], "w"); fcntl.flock(f, fcntl.LOCK_EX)
r = subprocess.run([sys.argv[2], "--verify"], capture_output=True, text=True)
sys.exit(0 if r.returncode and "another" in r.stderr else 1)
PY
ok $? "second one refused"

echo "8. JS change: stays pending until the next login, then verifies"
mk good-js "$JS" '// sim-good-js'
run good-js; rc=$?
ok "$rc" "applied"; is -f "$H/.local/state/bapirlo/apply/pending.json"; ok $? "pending"
mk blocked "$CSS" '.sim-b {}'; run blocked; is $? != 0; ok $? "next apply refused while pending"
"$A" --verify > "$S/out" 2>&1; is $? != 0; ok $? "verify refuses in the same shell"
echo 2000 > "$S/shellpid"; "$A" --verify > "$S/out" 2>&1; ok $? "verify passes after login"
is ! -f "$H/.local/state/bapirlo/apply/pending.json"; ok $? "cleared"

echo "9. Crash at login rolls back"
mk bad-login "$JS" '// sim-bad-login'
pre=$(head_); run bad-login; ok $? "applied"
grep -q sim-bad-login "$EXT/$U/ui.js"; ok $? "installed"
echo 3000 > "$S/shellpid"; echo "JS ERROR: TypeError: x is undefined at login" > "$S/journal"
"$A" --verify > "$S/out" 2>&1; is $? != 0; ok $? "verify fails"
is "$(head_)" = "$pre"; ok $? "main is back"
grep -q sim-bad-login "$EXT/$U/ui.js"; is $? != 0; ok $? "extension restored"
is -n "$(git -C "$R" for-each-ref refs/bapirlo/rolled-back)"; ok $? "rolled-back commit kept under refs/bapirlo"

echo "11. The log says what happened, and never makes the repo look dirty"
L=$R/logs/apply.log
is -s "$L"; ok $? "there is a log"
is -z "$(git -C "$R" status --porcelain)"; ok $? "the log doesn't dirty the repo"
grep -q '=== start: .*bapirlo-apply' "$L"; ok $? "runs are recorded with their command"
grep -q 'STOPPED: not confirmed' "$L"; ok $? "a wrong confirmation says why"
grep -q 'STOPPED: check failed' "$L"; ok $? "a failed check says why"
grep -q '  | \[FAIL\]' "$L"; ok $? "the check's own output is kept"
grep -q 'STOPPED: no snapshot' "$L"; ok $? "a failed snapshot says why"
grep -q 'ROLLING BACK' "$L"; ok $? "a rollback is recorded"
grep -q 'main moved ' "$L"; ok $? "the merge is recorded"
grep -q '=== end: exit' "$L"; ok $? "runs record how they ended"
"$A" --no-such-flag > /dev/null 2>&1; grep -q 'STOPPED: bad command' "$L"; ok $? "a mistyped command says why"
mk secret "$CSS" '.sim-secret {}'
printf 'hunter2-not-the-name\n' | script -qec "$A secret" /dev/null > "$S/out" 2>&1
grep -q 'hunter2' "$L"; is $? != 0; ok $? "what you type at the prompt isn't logged"

echo "12. Killed at the prompt: on record, nothing changed"
pre=$(head_)
mk killed "$CSS" '.sim-killed {}'
(sleep 240 | script -qec "$A killed" /dev/null > "$S/out" 2>&1) &
for _ in $(seq 480); do grep -q 'asking you to confirm killed' "$L" && break; sleep 0.25; done
P=$(grep 'asking you to confirm killed' "$L" | tail -1 | sed 's/.*\[\([0-9]*\)\].*/\1/')
kill -TERM "$P"; sleep 1
grep -q "\[$P\] STOPPED: stopped by SIGTERM" "$L"; ok $? "the kill is recorded"
grep -q "\[$P\] === end: exit 1" "$L"; ok $? "and the end of the run"
is "$(head_)" = "$pre"; ok $? "main untouched"

echo "13. A log that can't be written blocks a new apply, not a rollback"
mk nolog "$CSS" '.sim-nolog {}'
mv "$R/logs" "$S/logs-saved"; : > "$R/logs"
pre=$(head_); run nolog; is $? != 0; ok $? "apply refused"
grep -q "can't write" "$S/out"; ok $? "and it says why"
is "$(head_)" = "$pre"; ok $? "main untouched"
"$A" --verify > "$S/out" 2>&1; ok $? "verify still runs"
rm -f "$R/logs"; mv "$S/logs-saved" "$R/logs"

echo "14. Ctrl+C twice and a kill during the rollback: it finishes anyway, and says so (Codex finding 22)"
mk sig-login "$JS" '// sim-sig-login'
pre=$(head_); run sig-login; ok $? "applied"
echo 4000 > "$S/shellpid"; echo "JS ERROR: TypeError: y is undefined at login" > "$S/journal"
SIM_SIGNALS=1 "$A" --verify > "$S/out" 2>&1; is $? != 0; ok $? "verify fails"
is "$(head_)" = "$pre"; ok $? "main is back"
grep -q sim-sig-login "$EXT/$U/ui.js"; is $? != 0; ok $? "extension restored despite the signals"
is ! -f "$H/.local/state/bapirlo/apply/pending.json"; ok $? "nothing left pending"
V=$(grep 'checking this login for sig-login' "$L" | tail -1 | sed 's/.*\[\([0-9]*\)\].*/\1/')
grep -q "\[$V\] Ctrl+C during the rollback: ignored" "$L"; ok $? "the Ctrl+C is logged as ignored"
grep -q "\[$V\] SIGTERM during the rollback: ignored" "$L"; ok $? "the kill is logged as ignored"
grep -q "\[$V\] main is back at" "$L"; ok $? "the rollback logs that it finished"
grep -q "\[$V\] STOPPED: stopped by" "$L"; is $? != 0; ok $? "and nothing stopped it"
: > "$S/journal"

echo "15. A rollback step that fails keeps it pending; --rollback finishes it"
[ -f "$H/.local/state/bapirlo/apply/pending.json" ] && "$A" --rollback > /dev/null 2>&1     # independent of 14
mk part-login "$JS" '// sim-part-login'
pre=$(head_); run part-login; ok $? "applied"
chmod a-w "$EXT/$U"
echo 5000 > "$S/shellpid"; echo "JS ERROR: TypeError: z is undefined at login" > "$S/journal"
"$A" --verify > "$S/out" 2>&1; is $? != 0; ok $? "verify fails"
is "$(head_)" = "$pre"; ok $? "main is back"
is -f "$H/.local/state/bapirlo/apply/pending.json"; ok $? "still pending: the extensions couldn't be restored"
grep -q 'rollback not finished' "$S/out"; ok $? "and it says to run --rollback"
chmod u+w "$EXT/$U"; : > "$S/journal"
"$A" --rollback > "$S/out" 2>&1; ok $? "--rollback finishes it"
grep -q sim-part-login "$EXT/$U/ui.js"; is $? != 0; ok $? "extension restored"
is ! -f "$H/.local/state/bapirlo/apply/pending.json"; ok $? "nothing left pending"
is "$(head_)" = "$pre"; ok $? "main still back"

echo; echo "$pass passed, $bad failed"
[ "$bad" = 0 ]
