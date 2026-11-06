#!/usr/bin/env bash
# Media widget + Dynamic Island in a sealed GNOME Shell with a fake player: one backend, player crashes, nothing playing.
#   bash tests/media-shell-test.sh
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1
A=bapirlo-media@bapirlo-os B=bapirlo-island@bapirlo-os
T=$(tools/test-ext "$A" --with "$B" --headless --seconds 3 --keep 2>&1 | sed -n 's/^T=//p')
[ -n "$T" ] || { echo "FAIL shell did not start"; exit 1; }
BUS=$(sed 's/^[^=]*=//' "$T/env")
PL=
trap '[ -n "$PL" ] && kill -9 "$PL" 2>/dev/null; tools/test-ext --stop "$T"' EXIT
ev() { DBUS_SESSION_BUS_ADDRESS=$BUS gdbus call --session -t 60 -d org.bapirlo.Test -o /org/bapirlo/Test -m org.bapirlo.Test.Eval "$1"; }
player() { DBUS_SESSION_BUS_ADDRESS=$BUS setsid python3 media-widget/test/fake-player.py kurotest > "$T/player.log" 2>&1 < /dev/null & PL=$!; }
PRE="const GLib=(await import('gi://GLib')).default;const sleep=ms=>new Promise(r=>GLib.timeout_add(0,ms,()=>r()));const media=Main.extensionManager.lookup('$A').stateObj;const isl=Main.extensionManager.lookup('$B').stateObj;const shared=globalThis[Symbol.for('kuro.mpris.shared')];const res=[];const ok=(c,m)=>res.push((c?'ok   ':'FAIL ')+m);const view=()=>media._button?._view;"
say() { python3 -c 'import sys,json,ast
t=sys.stdin.read().strip()
try:
    for l in json.loads(ast.literal_eval(t)[0]): print(l)
except Exception: print("FAIL "+t[:900])'; }
{
ev "$PRE ok(media._manager===isl._players,'media widget and island share one backend'); ok(shared?.users===2,'two users'); ok(media._manager.active===null,'nothing playing: no active player'); ok(!view()._timerId,'nothing playing: no timer'); return res" | say
player; sleep 2
ev "$PRE const m=media._manager; const p=m.active; ok(!!p&&p.playing,'player appears: '+(p?.title??'none')); ok(m.players.length===1,'one player, one entry'); ok([...m._players.values()].length===1,'one proxy set'); ok(isl._trackPlayer===p,'island follows it'); const t0=p.title; p.next(); await sleep(500); ok(p.title!==t0,'skip: '+p.title); const raw=p._player; const bad={get Metadata(){return {'xesam:title':{deepUnpack(){throw new Error('odd')}},'mpris:length':{deepUnpack(){return 5}}}}}; p._player=bad; let threw=false; try{p._readMetadata()}catch{threw=true} p._player=raw; ok(!threw,'an odd metadata field is skipped'); p._readMetadata(); media._button.menu.open(false); await sleep(300); ok(view()._live!==undefined,'panel opened'); media._button.menu.close(false); await sleep(100); return res" | say
kill -9 "$PL"; PL=; sleep 1
ev "$PRE const m=media._manager; ok(m.active===null,'player killed mid-song: gone at once'); ok(isl._trackPlayer===null,'island let go'); ok(view()._player===null,'view let go'); ok(!view()._timerId,'no timer left'); media._button.menu.open(false); await sleep(200); ok(media._button._empty.visible,'panel shows Nothing playing'); media._button.menu.close(false); await sleep(100); return res" | say
player; sleep 2
ev "$PRE const m=media._manager; ok(m.active?.playing===true,'same player restarted: back'); await Main.extensionManager.disableExtension('$A'); await sleep(200); const s=globalThis[Symbol.for('kuro.mpris.shared')]; ok(s?.users===1,'widget off: backend stays for the island'); ok(isl._players.active?.playing===true,'island still has the player'); await Main.extensionManager.disableExtension('$B'); await sleep(200); ok(globalThis[Symbol.for('kuro.mpris.shared')]===undefined,'both off: backend stopped'); await Main.extensionManager.enableExtension('$B'); await Main.extensionManager.enableExtension('$A'); await sleep(1000); const media2=Main.extensionManager.lookup('$A').stateObj, isl2=Main.extensionManager.lookup('$B').stateObj; ok(media2._manager===isl2._players&&media2._manager.active?.playing===true,'both on again: one backend, player found'); return res" | say
} | tee "$T/result"
E=$(grep -E "JS ERROR|TypeError|ReferenceError" "$T/shell.log" | grep -E "mpris|bapirlo-media|bapirlo-island|art\.js|view\.js|panel\.js" | sort -u | head -8)
if [ -n "$E" ]; then echo "FAIL log errors:"; echo "$E" | cut -c1-200; exit 1; fi
! grep -q FAIL "$T/result"
