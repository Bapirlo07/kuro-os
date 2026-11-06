// gjs -m core-test.js — the layout maths against Mutter's real answer for this laptop plus some typical portable screens
import system from "system";
import * as C from '../bapirlo-displays@bapirlo-os/core.js';
let fails = 0;
const ok = (c, msg) => { print(`${c ? 'ok  ' : 'FAIL'} ${msg}`); if (!c) fails++; };
const m = (id, w, h, rate, scale, scales, p = {}) => [id, w, h, rate, scale, scales, p];
const S = [1, 1.25, 1.5, 2], LAP = [m('L1', 2560, 1600, 240, 1.3333, [1, 1.25, 1.3333, 2], {'is-current': true, 'is-preferred': true}),
    m('L1v', 2560, 1600, 240, 1.3333, [1, 1.25, 1.3333, 2], {'refresh-rate-mode': 'variable'}), m('L2', 1920, 1080, 60, 1, [1, 1.25, 2])];
const POR = [m('P1', 1920, 1080, 144, 1, S, {'is-current': true, 'is-preferred': true}), m('P2', 1920, 1080, 60, 1, S), m('P3', 1280, 720, 60, 1, [1])];
const mons = [[['eDP-1', 'CMN', '0x162f', '0'], LAP, {'is-builtin': true, 'display-name': 'Built-in display'}],
    [['DP-1', 'ASU', 'MB16', '77'], POR, {'is-builtin': false, 'display-name': 'ASUS 16"'}]];
const logs = [[0, 0, 1.3333, 0, true, [['eDP-1']]], [1920, 0, 1, 0, false, [['DP-1']]]];
const st = C.parseState([9, mons, logs, {'layout-mode': 1}]);

ok(C.mainMonitor(st).connector === 'eDP-1', 'laptop panel is main');
ok(C.profileKey(st) === 'ASU:MB16:77', 'profile key is the external only');
const p = C.capture(st, C.newProfile(st));
ok(p.barsOn === 'ASU:MB16:77', 'bars go to a new screen');
ok(p.mons['CMN:0x162f:0'].scale === 1.3333, 'laptop scale kept');

let c = C.buildConfig(st, p);
ok(c.length === 2 && c[1].x === 1920 && c[1].primary && !c[0].primary, 'extend right, primary external');
ok(!C.matches(st, c), 'primary differs from current');
ok(C.matches(C.parseState([9, mons, [[0, 0, 1.3333, 0, false, [['eDP-1']]], [1920, 0, 1, 0, true, [['DP-1']]]], {'layout-mode': 1}]), c), 'matches once applied');

c = C.buildConfig(st, {...p, mons: {...p.mons, 'ASU:MB16:77': {side: 'left'}}});
ok(c[0].x === 1920 && c[1].x === 0, 'left: normalised so nothing is negative');
c = C.buildConfig(st, {...p, mons: {...p.mons, 'ASU:MB16:77': {side: 'above'}}});
ok(c[1].y === 0 && c[0].y === 1080 && c[1].x === 0, 'above: stacked, centred');
c = C.buildConfig(st, {...p, mons: {...p.mons, 'ASU:MB16:77': {transform: 1, side: 'right'}}});
ok(c[1].x === 1920 && c[1].transform === 1, 'portrait keeps side');
const [pw, ph] = C.logicalSize({w: 1920, h: 1080}, 1, 1, 1);
ok(pw === 1080 && ph === 1920, 'portrait logical size swaps');
ok(C.logicalSize({w: 2560, h: 1600}, 1.3333333730697632, 0, 1)[0] === 1920, 'fractional scale rounds to whole pixels');

c = C.buildConfig(st, {...p, mode: 'mirror'});
ok(c.length === 1 && c[0].monitors.length === 2 && c[0].monitors[0].modeId === 'L2' && c[0].monitors[1].modeId === 'P1', 'mirror: common 1080p, best rate');
ok(c[0].scale === 1, 'mirror scale shared');
c = C.buildConfig(st, {...p, mode: 'external'});
ok(c.length === 1 && c[0].monitors[0].connector === 'DP-1' && c[0].primary, 'external only');
c = C.buildConfig(st, {...p, mode: 'main'});
ok(c.length === 1 && c[0].monitors[0].connector === 'eDP-1' && c[0].primary && c[0].scale === 1.3333, 'laptop only keeps scale');
c = C.buildConfig(st, {...p, mode: 'extend'}, true);
ok(c.length === 1 && c[0].monitors[0].connector === 'DP-1', 'lid closed drops the panel whatever the mode');

// nothing common
const odd = C.parseState([1, [mons[0], [['DP-2', 'X', 'Y', '1'], [m('O', 1366, 768, 60, 1, [1], {'is-current': true})], {}]], [], {'layout-mode': 1}]);
let threw = false;
try { C.buildConfig(odd, {mode: 'mirror', barsOn: '', mons: {}}); } catch { threw = true; }
ok(threw && !C.commonMirror(odd), 'no common size: mirror refused, not guessed');

// two externals, physical layout mode, serial-less screen, no builtin
const two = C.parseState([1, [mons[0], mons[1], [['HDMI-1', 'LG', 'E', ''], [m('H', 1920, 1080, 60, 1, [1], {'is-current': true})], {}]], [], {'layout-mode': 1}]);
ok(C.buildConfig(two, {mode: 'extend', barsOn: 'x', mons: {}}).map(r => r.x).join() === '0,1920,3840'.replace('1920', String(Math.round(2560 / 1.3333))), 'three in a row');
ok(C.buildConfig(two, {mode: 'extend', barsOn: 'x', mons: {}}).filter(r => r.primary).length === 1, 'exactly one primary even if barsOn is gone');
const ext2 = C.buildConfig(two, {mode: 'external', barsOn: 'LG:E:', mons: {}});
ok(ext2.length === 2 && ext2[0].x === 0 && ext2[1].x === 1920 && ext2[1].primary, 'externals only anchors on the first');
const phys = C.parseState([1, mons, logs, {'layout-mode': 2}]);
ok(C.buildConfig(phys, C.newProfile(phys))[1].x === 2560, 'physical layout mode ignores scale');
const desk = C.parseState([1, [mons[1], [['DP-0', 'D', 'E', '1'], POR, {}]], [], {'layout-mode': 1}]);
ok(C.mainMonitor(desk).connector === 'DP-0', 'desktop: first connector is main');

// adopt a layout set elsewhere, then it must match itself
const q = C.adopt(st, {mode: 'main', barsOn: '', mons: {}});
ok(q.mode === 'extend' && q.barsOn === 'CMN:0x162f:0' && q.mons['ASU:MB16:77'].side === 'right', 'adopt reads mode, bars, side');
ok(C.matches(st, C.buildConfig(st, q)), 'adopted layout rebuilds identically');
const r = C.refreshChoices(C.parseState([1, mons, logs, {'layout-mode': 1}]).monitors[1]);
ok(r.map(x => x.hz).join() === '144,60' && r[0].current, 'refresh chips, no vrr twins');
ok(C.scaleChoices(st.monitors[1]).join() === '1,1.25,1.5,2', 'text sizes');
print(fails ? `${fails} FAILED` : 'all passed');
system.exit(fails ? 1 : 0);
