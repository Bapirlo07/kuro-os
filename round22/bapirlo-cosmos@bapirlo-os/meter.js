// Kuro Smoothness meter (round 32) — a tiny top-bar chip: a dot (green smooth · amber a few hitches · red
// stuttering) and the live frame rate while something moves. Click it for the last hitches, each with its most
// likely cause: an app opening, an app hogging the CPU, the shell's own JavaScript memory clean-up (the regular
// ~10 s pause that gets longer with every extension loaded), or the GPU/display when frames drop without the
// shell being busy.
// Cost: one timestamp per drawn frame, a 200 ms main-loop probe, the label redrawn at most once a second.
// A CPU look (`ps`, async) only happens right after a hitch.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const PROBE_MS = 200;           // main-loop lateness probe
const STALL_MS = 40;            // main loop this late = the shell froze (≈ 10 frames at 240 Hz)
const DROP_MS = 50;             // a gap this long inside continuous drawing = dropped frames
const MOVING_GAP_MS = 120;      // frames closer than this count as "something is moving"
const KEEP = 40;                // hitches remembered
const GC_PERIOD_S = 10;         // gjs schedules its JS memory clean-up on a 10 s timer
const START_GRACE_US = 30e6;    // the first 30 s after login are always busy

const Chip = GObject.registerClass(
class KuroMeterChip extends PanelMenu.Button {
    _init(meter) {
        super._init(0.5, 'Kuro Smoothness', false);
        this._meter = meter;
        const box = new St.BoxLayout({style_class: 'km-chip', y_align: Clutter.ActorAlign.CENTER});
        this._dot = new St.Widget({style_class: 'km-dot', y_align: Clutter.ActorAlign.CENTER});
        this._label = new St.Label({style_class: 'km-label', text: '', y_align: Clutter.ActorAlign.CENTER, visible: false});
        box.add_child(this._dot);
        box.add_child(this._label);
        this.add_child(box);
        this.menu.box.add_style_class_name('km-menu');
        this.menu.connectObject('open-state-changed', (_m, open) => {
            if (open)
                this._fill();
        }, this);
        this._fill();           // an empty PopupMenu refuses to open, so it is never empty
    }

    show(fps, level) {
        this._label.visible = fps > 0;
        if (fps > 0)
            this._label.text = `${fps}`;
        for (const l of ['good', 'warn', 'bad'])
            this._dot.remove_style_class_name(l);
        this._dot.add_style_class_name(level);
    }

    _fill() {
        this.menu.removeAll();
        const m = this._meter;
        const head = new PopupMenu.PopupBaseMenuItem({reactive: false});
        head.add_child(new St.Label({text: 'SMOOTHNESS', style_class: 'km-head', x_expand: true}));
        this.menu.addMenuItem(head);
        const last = m.recent(60);
        const now = new PopupMenu.PopupMenuItem(
            `${m.fps ? `${m.fps} fps now` : 'Nothing moving right now'} · ` +
            `${last.length ? `${last.length} hitch${last.length === 1 ? '' : 'es'} in the last minute` : 'no hitches in the last minute'}`,
            {reactive: false});
        now.label.add_style_class_name('km-now');
        this.menu.addMenuItem(now);
        const today = new PopupMenu.PopupMenuItem(
            `Today: ${m.count} hitch${m.count === 1 ? '' : 'es'} · worst ${m.worst} ms`, {reactive: false});
        today.label.add_style_class_name('km-dim');
        this.menu.addMenuItem(today);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const list = m.hitches.slice(-8).reverse();
        if (!list.length) {
            const it = new PopupMenu.PopupMenuItem('No hitches yet — all smooth.', {reactive: false});
            it.label.add_style_class_name('km-dim');
            this.menu.addMenuItem(it);
        }
        for (const h of list) {
            const it = new PopupMenu.PopupBaseMenuItem({reactive: false, style_class: 'km-row'});
            const time = new St.Label({text: GLib.DateTime.new_from_unix_local(h.wall).format('%H:%M:%S'), style_class: 'km-time'});
            const ms = new St.Label({text: `${h.ms} ms`, style_class: `km-ms ${h.ms >= 150 ? 'bad' : h.ms >= 70 ? 'warn' : ''}`});
            const why = new St.Label({text: h.why ?? '…', style_class: 'km-why', x_expand: true});
            it.add_child(time);
            it.add_child(ms);
            it.add_child(why);
            this.menu.addMenuItem(it);
        }
        if (m.gcShare() >= 0.5) {
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const tip = new PopupMenu.PopupMenuItem(
                'Most hitches are the shell\'s regular memory clean-up. Fewer extensions = shorter clean-ups.',
                {reactive: false});
            tip.label.add_style_class_name('km-tip');
            tip.label.clutter_text.line_wrap = true;
            this.menu.addMenuItem(tip);
        }
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Hide the meter', () => m.settings.set_boolean('meter', false));
    }
});

export class Meter {
    constructor(settings) {
        this.settings = settings;
        this.hitches = [];
        this.count = 0;
        this.worst = 0;
        this.fps = 0;
        this._day = today();
        settings.connectObject('changed::meter', () => this._sync(), this);
        this._sync();
    }

    _sync() {
        const on = this.settings.get_boolean('meter');
        if (on && !this._chip)
            this._start();
        else if (!on && this._chip)
            this._stop();
    }

    _start() {
        this._chip = new Chip(this);
        Main.panel.addToStatusArea('kuro-smoothness', this._chip, 0, 'right');
        this._startUs = GLib.get_monotonic_time();
        this._frames = [];              // after-update timestamps (µs) of the last ~1.5 s
        this._lastFrame = 0;
        this._gaps = [];
        this._winCreated = {t: 0, app: ''};
        this._afterId = global.stage.connect_after('after-update', () => this._frame());
        global.display.connectObject('window-created', (_d, win) => {
            const app = Shell.WindowTracker.get_default().get_window_app(win)?.get_name() ?? win.get_wm_class() ?? 'An app';
            this._winCreated = {t: GLib.get_monotonic_time(), app};
        }, this);
        this._expect = GLib.get_monotonic_time() + PROBE_MS * 1000;
        this._probe = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PROBE_MS, () => {
            const now = GLib.get_monotonic_time();
            const late = (now - this._expect) / 1000;
            this._expect = now + PROBE_MS * 1000;
            if (late >= STALL_MS)
                this._hitch(now - late * 1000, Math.round(late), 'shell');
            return GLib.SOURCE_CONTINUE;
        });
        this._tick = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 1, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
        this._refresh();
    }

    _stop() {
        for (const id of [this._probe, this._tick])
            if (id)
                GLib.source_remove(id);
        this._probe = this._tick = 0;
        if (this._afterId)
            global.stage.disconnect(this._afterId);
        this._afterId = 0;
        global.display.disconnectObject(this);
        this._chip?.destroy();
        this._chip = null;
    }

    _frame() {
        const now = GLib.get_monotonic_time();
        const gap = this._lastFrame ? (now - this._lastFrame) / 1000 : 0;
        this._lastFrame = now;
        this._frames.push(now);
        if (this._frames.length > 600)
            this._frames.splice(0, this._frames.length - 600);
        // a long gap counts as dropped frames only inside continuous drawing (frames just before it were close)
        if (gap >= DROP_MS && this._movingBefore(now - gap * 1000))
            this._hitch(now - gap * 1000, Math.round(gap), 'frames');
    }

    _movingBefore(t) {
        let n = 0;
        for (let i = this._frames.length - 2; i >= 0 && n < 4; i--) {
            if (t - this._frames[i] > MOVING_GAP_MS * 1000 * (n + 1))
                return false;
            n++;
        }
        return n >= 4;
    }

    _hitch(tUs, ms, kind) {
        if (tUs - this._startUs < START_GRACE_US || Main.layoutManager._startingUp)
            return;
        if (Main.sessionMode.isLocked)
            return;
        // the same freeze seen by both the probe and the frame clock → one hitch, the bigger number
        const prev = this.hitches[this.hitches.length - 1];
        if (prev && Math.abs(prev.t - tUs) < 300000) {
            prev.ms = Math.max(prev.ms, ms);
            this.worst = Math.max(this.worst, prev.ms);
            if (kind === 'shell')
                prev.kind = 'shell';
            this._explain(prev);
            return;
        }
        if (this._day !== today()) {
            this._day = today();
            this.count = 0;
            this.worst = 0;
        }
        const h = {t: tUs, wall: Math.floor(Date.now() / 1000 - (GLib.get_monotonic_time() - tUs) / 1e6), ms, kind, why: null};
        this.hitches.push(h);
        if (this.hitches.length > KEEP)
            this.hitches.shift();
        this.count++;
        this.worst = Math.max(this.worst, ms);
        this._explain(h);
    }

    _explain(h) {
        // 1. a window was just created → that app starting is what took the time
        if (h.t - this._winCreated.t < 1500000 && h.t >= this._winCreated.t - 200000) {
            h.why = `${this._winCreated.app} opening`;
            return;
        }
        // 2. the overview / workspace animations
        if (Main.overview.animationInProgress) {
            h.why = 'Overview animation';
            return;
        }
        // 3. the regular ~10 s rhythm of the shell's JavaScript memory clean-up
        if (h.kind === 'shell') {
            const periodic = this.hitches.some(o => {
                const dt = (h.t - o.t) / 1e6;
                if (o === h || o.kind !== 'shell' || dt < GC_PERIOD_S - 0.6 || dt > 6 * GC_PERIOD_S)
                    return false;
                const r = dt % GC_PERIOD_S;
                return r < 0.6 || r > GC_PERIOD_S - 0.6;
            });
            if (periodic) {
                h.why = 'Shell memory clean-up (JavaScript)';
                h.gc = true;
                return;
            }
        }
        // 4. an app hogging the CPU right now?
        h.why = h.kind === 'shell' ? 'Shell busy (the shell or an extension)' : 'GPU / display (a heavy window or effect)';
        this._topCpu(h);
    }

    _topCpu(h) {
        try {
            const p = Gio.Subprocess.new(['ps', '-eo', 'pcpu=,comm=', '--sort=-pcpu'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            p.communicate_utf8_async(null, null, (_p, res) => {
                try {
                    const [, out] = p.communicate_utf8_finish(res);
                    const top = out.split('\n').map(l => l.trim()).find(l => l && !/ (ps|gnome-shell)$/.test(l));
                    const m = top?.match(/^([\d.]+)\s+(.+)$/);
                    if (m && parseFloat(m[1]) >= 80 && !h.gc)
                        h.why = `${m[2]} using ${Math.round(parseFloat(m[1]))}% CPU`;
                } catch (e) {
                    // keep the generic reason
                }
            });
        } catch (e) {
            // no ps — keep the generic reason
        }
    }

    recent(seconds) {
        const since = GLib.get_monotonic_time() - seconds * 1e6;
        return this.hitches.filter(h => h.t >= since);
    }

    gcShare() {
        const last = this.recent(600);
        return last.length >= 3 ? last.filter(h => h.gc).length / last.length : 0;
    }

    _refresh() {
        const now = GLib.get_monotonic_time();
        const second = this._frames.filter(t => now - t <= 1e6);
        // only call it a frame rate when frames come continuously (an idle screen draws nothing)
        this.fps = second.length >= 10 ? second.length : 0;
        const last = this.recent(60);
        const worst = last.reduce((a, h) => Math.max(a, h.ms), 0);
        const level = !last.length ? 'good' : last.length > 3 || worst >= 150 ? 'bad' : 'warn';
        if (this._shown !== `${this.fps}/${level}`) {
            this._shown = `${this.fps}/${level}`;
            this._chip?.show(this.fps, level);
        }
    }

    destroy() {
        this.settings.disconnectObject(this);
        this._stop();
    }
}

function today() {
    return GLib.DateTime.new_now_local().format('%F');
}
