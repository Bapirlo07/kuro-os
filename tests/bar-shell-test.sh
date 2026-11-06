#!/usr/bin/env bash
# The top bar in a sealed GNOME Shell: feed it extreme values and live media events, and measure what moves.
#   bash tests/bar-shell-test.sh [screenshot.png]
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1
A=bapirlo-bar@bapirlo-os
T=$(tools/test-ext "$A" --with bapirlo-media@bapirlo-os --with bapirlo-island@bapirlo-os --with Vitals@CoreCoding.com --headless --seconds 5 --keep 2>&1 | sed -n 's/^T=//p')
[ -n "$T" ] || { echo "FAIL shell did not start"; exit 1; }
BUS=$(sed 's/^[^=]*=//' "$T/env"); PL=
trap '[ -n "$PL" ] && kill -9 "$PL" 2>/dev/null; tools/test-ext --stop "$T"' EXIT
ev() { DBUS_SESSION_BUS_ADDRESS=$BUS gdbus call --session -t 60 -d org.bapirlo.Test -o /org/bapirlo/Test -m org.bapirlo.Test.Eval "$1"; }
PRE='const GLib=(await import("gi://GLib")).default;const St=(await import("gi://St")).default;const sleep=ms=>new Promise(r=>GLib.timeout_add(0,ms,()=>r()));const p=Main.panel;const res=[];const ok=(c,m)=>res.push((c?"ok   ":"FAIL ")+m);
const walk=(a,o=[])=>{for(const c of a.get_children()){if(c.visible)o.push(c);walk(c,o);}return o;};
const snap=()=>{const m=new Map();for(const c of [p._leftBox,p._centerBox,p._rightBox,...walk(p)]){if(c.visible&&c.mapped&&!(c instanceof St.Label)&&c.constructor.name!=="Clutter_Text"){const[x]=c.get_transformed_position();m.set(c,[Math.round(x),Math.round(c.width)]);}}return m;};
const name=a=>a.style_class||a.constructor.name;
const diff=(a,b,skip=/$^/)=>{const out=[];for(const[k,[x,w]] of a){const n=b.get(k);if(n&&(n[0]!==x||n[1]!==w)&&!skip.test(name(k)))out.push(name(k)+":"+(n[0]-x)+","+(n[1]-w));}return[...new Set(out)].slice(0,5);};
const m=globalThis[Symbol.for("kuro.mpris.shared")]?.manager;'
say() { python3 -c 'import sys,json,ast
t=sys.stdin.read().strip()
try:
    for l in json.loads(ast.literal_eval(t)[0]): print(l)
except Exception: print("FAIL "+t[:900])'; }
{
ev "$PRE Main.overview.hide(); await sleep(900);
const clock=p.statusArea.dateMenu._clockDisplay; const was=clock.text;
const trial=async(what,l,vals)=>{l.text=vals[0];await sleep(100);const a=snap();const r=[];for(const v of vals.slice(1)){l.text=v;await sleep(100);r.push(...diff(a,snap()));}ok(!r.length,what+(r.length?': '+r.slice(0,4).join(' '):''));};
await trial('clock: any digits',clock,['6 Nov 11:11','6 Nov 00:00','6 Nov 23:48']);
await trial('clock: day gains a digit',clock,['6 Nov 11:11','26 Nov 11:11']);
await trial('clock: month changes',clock,['1 Nov 11:11','28 May 00:00','28 Mar 00:00','1 Jul 00:00']);
clock.text=was;
const v=walk(p).filter(a=>/vitals-panel-label/.test(a.style_class??''));
if(v[0]){const t=v[0].text;await trial('vitals: 9% to 100%',v[0],['9%','100%']);await trial('vitals: temperature',v[0],['9 °C','100 °C']);v[0].text=t;}else ok(false,'vitals label found');
return res" | say
DBUS_SESSION_BUS_ADDRESS=$BUS setsid python3 media-widget/test/fake-player.py kurotest > "$T/pl.log" 2>&1 < /dev/null & PL=$!; sleep 2
# Vitals' live readings would change width during this phase (sealed Vitals also shows network speed); its extremes
# were measured above. Here only media and island events should move anything.
ev "$PRE await Main.extensionManager.disableExtension('Vitals@CoreCoding.com'); await sleep(400); const a=snap(); const q=globalThis[Symbol.for('kuro.mpris.shared')].manager.active; ok(!!q,'song playing'); q.next(); await sleep(500); ok(!diff(a,snap(),/bmb-title/).length,'skip: nothing moves '+diff(a,snap(),/bmb-title/).join(' '));
q.next(); await sleep(500); ok(!diff(a,snap(),/bmb-title/).length,'skip to a long title: nothing moves '+diff(a,snap(),/bmb-title/).join(' '));
let restyled=0; const btn=p.statusArea['bapirlo-media']; const id=btn.connect('notify::style-class',()=>restyled++);
const caps=walk(p).filter(c=>/bapirlo-capsule/.test(c.style_class??'')); const first=caps.flatMap(c=>c.get_children()); const ids=first.map(c=>[c,c.connect('notify::style-class',()=>restyled++)]);
q.playPause(); await sleep(400); const pa=restyled; q.playPause(); await sleep(400); ok(!diff(a,snap(),/bmb-title/).length,'pause and play: nothing moves '+diff(a,snap(),/bmb-title/).join(' '));
const ext=Main.extensionManager.lookup('$A').stateObj; ext._layout._syncCapsules(); await sleep(100); const before=restyled; for(let i=0;i<20;i++) ext._layout._syncCapsules(); await sleep(50); ok(restyled===before,'capsule sync restyles nothing that did not change');
btn.disconnect(id); ids.forEach(([c,i])=>c.disconnect(i));
const c0=snap(); Main.osdWindowManager.showAll(null,'x',0.5,1); await sleep(500); ok(!diff(c0,snap()).length,'island pops up: nothing moves'); return res" | say
ev "$PRE const r=walk(p).filter(a=>a.mapped); globalThis._c=snap(); return 1" >/dev/null
kill -9 "$PL"; PL=; sleep 1
ev "$PRE const clip=p.statusArea['bapirlo-media']._clip; ok(clip.visible===false,'player crash: title window closes'); ok(clip.opacity===255&&!clip.natural_width_set,'and leaves no fixed size behind');
const moved=[]; for(const[k,[x]] of _c){const n=snap().get(k); if(n&&n[0]!==x&&!/bmb|capsule-status|St_BoxLayout|St_Bin/.test(name(k))&&!k.get_parent()?.style_class?.includes?.('capsule-status')) moved.push(name(k));} ok(!moved.length,'player crash: the rest of the bar stays put '+moved.slice(0,4).join(' '));
await Main.extensionManager.disableExtension('$A'); await sleep(200); const clk=p.statusArea.dateMenu._clockDisplay; ok(!clk.get_style(),'bar off: clock back to normal'); await Main.extensionManager.enableExtension('$A'); await sleep(600); ok(/min-width/.test(clk.get_style()??''),'bar on again: clock steady'); return res" | say
} | tee "$T/result"
if [ -n "${1:-}" ]; then ev "$PRE Main.overview.hide(); await sleep(900); return 1" >/dev/null; T=$T bash media-widget/test/drive.sh shot bar >/dev/null; cp "$T/bar.png" "$1"; fi
E=$(grep -E "JS ERROR|TypeError|ReferenceError" "$T/shell.log" | grep -E "bapirlo-bar|bapirlo-media|steadyclock|layout\.js|panel\.js" | sort -u | head -6)
if [ -n "$E" ]; then echo "FAIL log errors:"; echo "$E" | cut -c1-200; exit 1; fi
! grep -q FAIL "$T/result"
