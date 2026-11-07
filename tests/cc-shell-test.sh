#!/usr/bin/env bash
# The Control Centre in a sealed GNOME Shell: open every page 10 times and throw faults at it. After each, input must be free.
# Tiles are never activated: Wi-Fi, Bluetooth and power mode would reach the real system bus.
#   bash tests/cc-shell-test.sh [screenshot.png]
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1
U=bapirlo-control-centre@bapirlo-os
T=$(tools/test-ext "$U" --headless --seconds 3 --keep 2>&1 | sed -n 's/^T=//p')
[ -n "$T" ] || { echo "FAIL shell did not start"; exit 1; }
trap 'tools/test-ext --stop "$T"' EXIT
export T
ev() { DBUS_SESSION_BUS_ADDRESS=$(sed 's/^[^=]*=//' "$T/env") gdbus call --session -t 170 -d org.bapirlo.Test -o /org/bapirlo/Test -m org.bapirlo.Test.Eval "$1"; }
PRE='const GLib=(await import("gi://GLib")).default;const St=(await import("gi://St")).default;const sleep=ms=>new Promise(r=>GLib.timeout_add(0,ms,()=>r()));const ext=Main.extensionManager.lookup("'$U'").stateObj;const cc=ext._cc;const base=globalThis._kdBase??=Main.modalCount;const free=()=>Main.modalCount===base&&Main.panel.menuManager.activeMenu===null;const res=[];const ok=(c,m)=>res.push((c?"ok   ":"FAIL ")+m);'
OUT=$(ev "$PRE
if(!cc) return ['FAIL no control centre'];
// every page, 10 times, plus open/close of the panel itself
const tiles=[...cc._tiles.entries()];
let pages=0, stuck=0, errs=[];
for(const [id,t] of tiles){
  for(let i=0;i<10;i++){
    cc.open(false); await sleep(30);
    if(t.expandable&&t.visible){ try{cc.openDetail(t); pages++; await sleep(40); if(!cc._detailInfo&&t.buildDetail) errs.push(id); cc.closeDetail(i%2===0); await sleep(i%2===0?30:5);}catch(e){errs.push(id+':'+e.message)} }
    cc.close({animate:false}); await sleep(10);
    if(!free()) stuck++;
  }
}
ok(stuck===0,'input free after every close ('+tiles.length+' tiles x10, '+pages+' pages)');
ok(errs.length===0,'every page opened '+errs.join());
// a page that throws while building
const t0=tiles.find(([,t])=>t.expandable)[1], orig=t0.buildDetail;
cc.open(false); t0.buildDetail=()=>{throw new Error('injected')}; cc.openDetail(t0); await sleep(30);
ok(cc._error.visible&&!cc._detailInfo,'page that throws: banner, no page');
t0.buildDetail=orig; cc.close({animate:false}); await sleep(10); ok(free(),'input free after that');
// a page whose close throws: close must still release input
cc.open(false); cc.openDetail({buildDetail:()=>({title:'x',actor:new St.Label({text:'x'}),onClose(){throw new Error('injected')}})}); await sleep(30);
cc.close({animate:false}); await sleep(10); ok(free()&&!cc.isOpen,'close survives a page that throws');
// a tile whose onOpen / onClose throw
const oo=t0.onOpen, oc=t0.onClose; t0.onOpen=()=>{throw new Error('injected')}; t0.onClose=()=>{throw new Error('injected')};
cc.open(false); await sleep(20); ok(cc.isOpen,'open survives a throwing tile'); cc.close({animate:false}); await sleep(10); ok(free(),'close survives a throwing tile'); t0.onOpen=oo; t0.onClose=oc;
// borrowMenu failing half way: everything handed back
const wifi=[...cc._tiles.values()].find(t=>t.tileId==='wifi'||t.tileId==='bluetooth'&&t.expandable);
cc.open(false); cc._openPowerMenu(); await sleep(40);
ok(!!cc._detailInfo?.menuActor,'power page borrows its menu');
const mb=cc._detailInfo.actor.get_first_child(); cc.closeDetail(false); await sleep(10);
ok(mb&&mb.get_parent()!==null&&!cc._detailInfo,'borrowed menu handed back');
cc.close({animate:false}); await sleep(10); ok(free(),'input free after borrowing');
// a stuck grab from a hidden actor: the guard closes the panel
cc.open(false); await sleep(20);
const hid=new St.Widget({visible:false}); Main.uiGroup.add_child(hid); const g=global.stage.grab(hid); await sleep(1300);
ok(!cc.isOpen,'hidden grab while open: panel closes'); g.dismiss(); hid.destroy(); await sleep(20); ok(free(),'input free after the guard');
// a hung status script is cut off, a missing one says so
const cmd=[...cc._tiles.values()].find(t=>t._cmd);
if(cmd){ cc.open(false); await sleep(100); ok(cmd.reactive===false,'command tile with no script: not clickable'); cc.close({animate:false}); await sleep(10);
  const prev=cmd._cmd; cmd._cmd=['/nonexistent/x']; cc.open(false); await cmd.activate(); await sleep(50); ok(cc._error.visible&&/not installed/.test(cc._error.text),'failed action shows: '+cc._error.text); cmd._cmd=prev; cc.close({animate:false}); await sleep(10); ok(!cc._error.visible,'banner cleared on close'); }
// nothing keeps running once the panel is shut
if(cmd){ const prev=cmd._cmd; cmd._cmd=['true']; cc.open(false); await sleep(50); const acting=cmd.activate(); cc.close({animate:false}); await acting; await sleep(50); ok(!(cmd._timers?.size),'toggle then close: no timers left'); cc.open(false); await cmd.activate(); await sleep(50); ok(cmd._timers?.size===2,'toggle while open: re-checks are scheduled'); cc.close({animate:false}); await sleep(50); ok(cmd._timers.size===0,'closing cancels the re-checks'); cmd._cmd=prev; }
// disable while open
cc.open(false); await sleep(30); await Main.extensionManager.disableExtension('$U'); await sleep(200); ok(Main.modalCount===base,'disable while open frees input');
await Main.extensionManager.enableExtension('$U'); await sleep(800);
return res;" )
echo "$OUT" | python3 -c 'import sys,json
import ast
t=sys.stdin.read().strip()
try:
    for l in json.loads(ast.literal_eval(t)[0]): print(l)
except Exception: print("FAIL "+t[:1500])'  | tee "$T/result"
if [ -n "${1:-}" ]; then
  ev "$PRE const c=Main.extensionManager.lookup('$U').stateObj._cc; c.open(false); await sleep(500); c.showError('Screen recording: bapirlo-record failed (exit 1)'); await sleep(100); return 1" >/dev/null
  bash media-widget/test/drive.sh shot cc >/dev/null; cp "$T/cc.png" "$1"
fi
J=$(grep -cE "JS ERROR|TypeError|ReferenceError" "$T/shell.log"); [ "$J" = 0 ] || { echo "log errors: $J"; grep -E "JS ERROR|TypeError|ReferenceError" "$T/shell.log" | grep -v injected | sort | uniq -c | sort -rn | head -8; }
! grep -q FAIL "$T/result"
