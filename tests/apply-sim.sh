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

echo; echo "$pass passed, $bad failed"
[ "$bad" = 0 ]
