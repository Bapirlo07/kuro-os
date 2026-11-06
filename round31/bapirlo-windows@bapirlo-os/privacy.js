// Kuro Privacy Screen v2 (round 35) — frosted glass over your windows so the person next to you can't read them.
//   Super+Ctrl+P          on / off
//   Super+Ctrl+Shift+P    next look: Spotlight → Focus → Hide all
//   Super+scroll          spotlight taller / shorter   (Super+Shift+scroll: wider / narrower)
//   Spotlight  every window is frosted except a soft, rounded clear patch that glides after the pointer
//   Focus      the window you're using stays clear, every other window is frosted
//   Hide all   everything frosted (quick cover; Super+Ctrl+P again brings it back)
//   Auto       sensitive windows (password managers, banking tabs — privacy-auto-apps / -titles) get the
//              spotlight on their own, even when the privacy screen is off. Nothing else is touched.
// While it's on, notification banners wait quietly in the list. A top-bar chip shows it's on (click = menu).
// How: one small GLSL effect per window actor (frost = 20-tap spiral blur with grain, desaturate, dim, tint),
// placed in stage coordinates so the patch lines up across windows. Desktop, dock, panel are left alone.
// Windows with nothing to hide carry no effect at all, so off = zero cost.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const SUPER = Clutter.ModifierType.MOD4_MASK | Clutter.ModifierType.SUPER_MASK;
const SHIFT = Clutter.ModifierType.SHIFT_MASK;
const SKIP = new Set([Meta.WindowType.DESKTOP, Meta.WindowType.DOCK]);
const POPUPS = new Set([Meta.WindowType.DROPDOWN_MENU, Meta.WindowType.POPUP_MENU, Meta.WindowType.TOOLTIP,
    Meta.WindowType.COMBO, Meta.WindowType.MENU, Meta.WindowType.NOTIFICATION, Meta.WindowType.UTILITY]);
const MODES = ['spotlight', 'focus', 'full'];
const MODE_NAMES = {spotlight: 'Spotlight', focus: 'Focus', full: 'Hide all'};
const MODE_ICONS = {spotlight: 'find-location-symbolic', focus: 'focus-windows-symbolic', full: 'view-conceal-symbolic'};

const DECL = `
uniform float u_bx, u_by, u_bw, u_bh;   // this window's paint box (stage px)
uniform float u_px, u_py, u_rw, u_rh;   // spotlight centre + half size (stage px)
uniform float u_rad, u_feather;
uniform float u_mix;                    // 0 = clear … 1 = fully frosted
uniform float u_spot;                   // 1 = cut the spotlight out of the frost
float kp_box(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}`;
const CODE = `
vec2 uv = cogl_tex_coord_in[0].xy;
vec2 sp = vec2(u_bx, u_by) + uv * vec2(u_bw, u_bh);
float d = kp_box(sp - vec2(u_px, u_py), vec2(u_rw, u_rh), u_rad);
float m = u_mix * mix(1.0, smoothstep(-0.25 * u_feather, u_feather, d), u_spot);
if (m > 0.003) {
    vec2 px = 1.0 / vec2(u_bw, u_bh);
    float jit = fract(sin(dot(floor(sp), vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
    vec4 acc = vec4(0.0);
    for (int i = 0; i < 20; i++) {
        float fi = float(i);
        float a = fi * 2.3999632 + jit;
        float r = sqrt((fi + 0.5) / 20.0) * (6.0 + 20.0 * m);
        acc += texture2D(cogl_sampler0, uv + vec2(cos(a), sin(a)) * r * px);
    }
    acc /= 20.0;
    float l = dot(acc.rgb, vec3(0.299, 0.587, 0.114));
    vec3 frost = mix(acc.rgb, vec3(l), 0.5) * 0.58 + vec3(0.050, 0.036, 0.046) * acc.a;
    frost += (jit / 6.2831853 - 0.5) * 0.018 * acc.a;          // a little grain = glass, not mush
    cogl_color_out = mix(cogl_color_out, vec4(frost, acc.a) * cogl_color_in, m);
}`;

const Frost = GObject.registerClass(class KuroPrivacyFrost extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECL, CODE);
    }

    set(name, x) {
        this._u ??= {};
        if (this._u[name] === x)
            return;
        this._u[name] = x;
        const v = new GObject.Value();
        v.init(GObject.TYPE_FLOAT);
        v.set_float(x);
        this.set_uniform_value(name, v);
    }
});

function appOf(w) {
    return Shell.WindowTracker.get_default().get_window_app(w);
}

function osd(icon, label) {
    const gicon = new Gio.ThemedIcon({name: icon});
    const o = Main.osdWindowManager;
    if (o.showAll)
        o.showAll(gicon, label, null, null);
    else
        o.show(-1, gicon, label, null, null);
}

const Chip = GObject.registerClass(
class KuroPrivacyChip extends PanelMenu.Button {
    _init(ps) {
        super._init(0.5, 'Kuro Privacy Screen', false);
        this._ps = ps;
        const box = new St.BoxLayout({style_class: 'kps-chip', y_align: Clutter.ActorAlign.CENTER});
        this._icon = new St.Icon({icon_name: 'view-conceal-symbolic', style_class: 'system-status-icon kps-icon'});
        this._label = new St.Label({style_class: 'kps-label', y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._icon);
        box.add_child(this._label);
        this.add_child(box);
        this.menu.box.add_style_class_name('kps-menu');
        this.menu.connectObject('open-state-changed', (_m, open) => open && this.fill(), this);
        this.fill();
    }

    sync() {
        const ps = this._ps;
        this.visible = ps.on || ps.autoActive;
        this._label.text = ps.on ? MODE_NAMES[ps.mode] : 'Auto';
        this._icon.icon_name = ps.on ? MODE_ICONS[ps.mode] : 'view-conceal-symbolic';
        this.remove_style_class_name('kps-auto');
        if (!ps.on)
            this.add_style_class_name('kps-auto');
    }

    fill() {
        const ps = this._ps, s = ps.settings;
        this.menu.removeAll();
        const head = new PopupMenu.PopupBaseMenuItem({reactive: false});
        head.add_child(new St.Label({text: 'PRIVACY SCREEN', style_class: 'kps-head', x_expand: true}));
        this.menu.addMenuItem(head);
        const sw = new PopupMenu.PopupSwitchMenuItem('Privacy screen', ps.on);
        sw.connect('toggled', (_i, v) => s.set_boolean('privacy-on', v));
        this.menu.addMenuItem(sw);
        for (const m of MODES) {
            const it = new PopupMenu.PopupImageMenuItem(MODE_NAMES[m], MODE_ICONS[m]);
            it.setOrnament(ps.on && ps.mode === m ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE);
            it.connect('activate', () => {
                s.set_string('privacy-mode', m);
                s.set_boolean('privacy-on', true);
            });
            this.menu.addMenuItem(it);
        }
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const auto = new PopupMenu.PopupSwitchMenuItem('Auto for sensitive windows', s.get_boolean('privacy-auto'));
        auto.connect('toggled', (_i, v) => s.set_boolean('privacy-auto', v));
        this.menu.addMenuItem(auto);
        const f = global.display.focus_window;
        const app = f && !SKIP.has(f.window_type) ? appOf(f) : null;
        if (app?.get_id()) {
            const id = app.get_id();
            const list = s.get_strv('privacy-auto-apps');
            const has = list.includes(id);
            this.menu.addAction(has ? `Stop treating ${app.get_name()} as sensitive`
                : `Always protect ${app.get_name()}`, () =>
                s.set_strv('privacy-auto-apps', has ? list.filter(x => x !== id) : [...list, id]));
        }
        const tip = new PopupMenu.PopupMenuItem('Super+Ctrl+P on/off · Super+Ctrl+Shift+P next look\n' +
            'Super+scroll taller/shorter · Super+Shift+scroll wider', {reactive: false});
        tip.label.add_style_class_name('kps-dim');
        this.menu.addMenuItem(tip);
    }
});

export class PrivacyScreen {
    constructor(settings) {
        this.settings = this._s = settings;
        this._fx = new Map();               // window actor → Frost
        this._spot = null;                  // gliding spotlight centre [x, y]
        this._timer = 0;
        this._titleWatch = new Map();
        this.autoActive = false;
        if (this._s.get_boolean('privacy-on'))
            this._s.set_boolean('privacy-on', false);       // never come back on by surprise after log in
        this.on = false;
        this.mode = this._mode();

        this._chip = new Chip(this);
        Main.panel.addToStatusArea('kuro-privacy', this._chip, 1, 'right');

        this._s.connectObject(
            'changed::privacy-on', () => this._toggled(),
            'changed::privacy-mode', () => {
                this.mode = this._mode();
                if (this.on)
                    osd(MODE_ICONS[this.mode], `Privacy screen · ${MODE_NAMES[this.mode]}`);
                this._refresh();
            },
            'changed::privacy-auto', () => this._refresh(),
            'changed::privacy-auto-apps', () => this._refresh(),
            'changed::privacy-auto-titles', () => this._refresh(),
            'changed::privacy-width', () => this._kick(),
            'changed::privacy-height', () => this._kick(), this);
        global.display.connectObject(
            'notify::focus-window', () => this._refresh(),
            'window-created', () => this._later(),
            'restacked', () => this._kick(), this);
        global.window_manager.connectObject('switch-workspace', () => this._kick(), this);
        Main.overview.connectObject('showing', () => this._kick(), 'hidden', () => this._kick(), this);
        global.backend.get_cursor_tracker().connectObject('position-invalidated', () => this._kick(), this);
        global.stage.connectObject('captured-event', (_a, ev) => this._onEvent(ev), this);
        this._refresh();
    }

    _mode() {
        const m = this._s.get_string('privacy-mode');
        return MODES.includes(m) ? m : 'spotlight';
    }

    toggle() {
        this._s.set_boolean('privacy-on', !this.on);
    }

    nextMode() {
        if (!this.on) {
            this._s.set_boolean('privacy-on', true);
            return;
        }
        this._s.set_string('privacy-mode', MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]);
    }

    get active() {
        return this.on;
    }

    _toggled() {
        const on = this._s.get_boolean('privacy-on');
        if (on === this.on)
            return;
        this.on = on;
        if (on) {
            this._bannerWas = Main.messageTray._bannerBlocked ?? false;   // 51: setter only
            Main.messageTray.bannerBlocked = true;
            osd(MODE_ICONS[this.mode], `Privacy screen · ${MODE_NAMES[this.mode]}`);
        } else {
            Main.messageTray.bannerBlocked = this._bannerWas ?? false;
            osd('view-reveal-symbolic', 'Privacy screen off');
        }
        this._refresh();
    }

    _later() {
        // new windows: their actor shows up a moment later
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sensitive(w) {
        if (!this._s.get_boolean('privacy-auto'))
            return false;
        const id = appOf(w)?.get_id();
        if (id && this._s.get_strv('privacy-auto-apps').includes(id))
            return true;
        const title = (w.get_title() ?? '').toLowerCase();
        return this._s.get_strv('privacy-auto-titles').some(t => t && title.includes(t.toLowerCase()));
    }

    // what each window should look like now: {mix, spot}
    _want(w, focus) {
        if (this.on) {
            if (this.mode === 'full')
                return {mix: 1, spot: 0};
            if (this.mode === 'focus') {
                const mine = focus && (w === focus || focus.is_ancestor_of_transient?.(w) ||
                    (POPUPS.has(w.window_type) && w.get_pid() === focus.get_pid()));
                return {mix: mine ? 0 : 1, spot: 0};
            }
            return {mix: 1, spot: 1};
        }
        return this._sensitive(w) ? {mix: 1, spot: 1} : {mix: 0, spot: 1};
    }

    _refresh() {
        const focus = global.display.focus_window;
        const seen = new Set();
        let auto = false;
        for (const a of global.get_window_actors()) {
            const w = a.meta_window;
            if (!w || SKIP.has(w.window_type))
                continue;
            this._watchTitle(w);
            const want = this._want(w, focus);
            if (!this.on && want.mix)
                auto = true;
            let fx = this._fx.get(a);
            if (!fx && want.mix) {
                fx = new Frost();
                fx._mix = 0;
                fx._spotNow = want.spot;
                a.add_effect_with_name('kuro-privacy', fx);
                this._fx.set(a, fx);
                a.connectObject('notify::allocation', () => this._kick(),
                    'destroy', () => this._fx.delete(a), this);
            }
            if (fx) {
                fx._target = want.mix;
                fx._spotTarget = want.spot;
                seen.add(a);
            }
        }
        for (const [a, fx] of this._fx) {
            if (!seen.has(a))
                fx._target = 0;
        }
        this.autoActive = auto;
        this._chip?.sync();
        this._kick();
    }

    _watchTitle(w) {
        if (this._titleWatch.has(w))
            return;
        this._titleWatch.set(w, w.connect('notify::title', () => {
            if (this._s.get_boolean('privacy-auto'))
                this._refresh();
        }));
        w.connectObject('unmanaged', () => {
            const id = this._titleWatch.get(w);
            if (id)
                w.disconnect(id);
            this._titleWatch.delete(w);
        }, this);
    }

    _kick() {
        if (this._timer || !this._fx.size)
            return;
        this._last = GLib.get_monotonic_time();
        if (this._tick() === GLib.SOURCE_CONTINUE)
            this._timer = GLib.timeout_add(GLib.PRIORITY_HIGH, 16, () => this._tick());
    }

    _tick() {
        const now = GLib.get_monotonic_time();
        const dt = Math.min(0.05, (now - (this._last ?? now)) / 1e6);
        this._last = now;
        const [x, y] = global.get_pointer();
        if (!this._spot)
            this._spot = [x, y];
        const k = 1 - Math.exp(-dt * 16);              // glide: ~95 % of the way in 190 ms
        this._spot[0] += (x - this._spot[0]) * k;
        this._spot[1] += (y - this._spot[1]) * k;
        let moving = Math.abs(x - this._spot[0]) > 0.5 || Math.abs(y - this._spot[1]) > 0.5;
        if (!moving)
            this._spot = [x, y];

        const rw = this._s.get_int('privacy-width') / 2, rh = this._s.get_int('privacy-height') / 2;
        const fk = 1 - Math.exp(-dt * 12);              // fade in / out ~250 ms
        const overview = Main.overview.visible;
        for (const [a, fx] of [...this._fx]) {
            const goal = fx._target;
            fx._mix += (goal - fx._mix) * fk;
            if (Math.abs(goal - fx._mix) < 0.004)
                fx._mix = goal;
            else
                moving = true;
            const spotGoal = overview ? 0 : fx._spotTarget;     // clones in the overview: frost them whole
            fx._spotNow += (spotGoal - fx._spotNow) * fk;
            if (Math.abs(spotGoal - fx._spotNow) < 0.004)
                fx._spotNow = spotGoal;
            else
                moving = true;
            if (fx._mix === 0 && goal === 0) {
                a.disconnectObject(this);
                a.remove_effect(fx);
                this._fx.delete(a);
                continue;
            }
            const [ok, box] = a.get_paint_box();
            if (!ok)
                continue;
            fx.set('u_bx', box.x1);
            fx.set('u_by', box.y1);
            fx.set('u_bw', Math.max(1, box.x2 - box.x1));
            fx.set('u_bh', Math.max(1, box.y2 - box.y1));
            fx.set('u_px', this._spot[0]);
            fx.set('u_py', this._spot[1]);
            fx.set('u_rw', rw);
            fx.set('u_rh', rh);
            fx.set('u_rad', Math.min(rw, rh, 44));
            fx.set('u_feather', 46);
            fx.set('u_mix', fx._mix);
            fx.set('u_spot', fx._spotNow);
        }
        if (!moving || !this._fx.size) {
            this._timer = 0;
            return GLib.SOURCE_REMOVE;
        }
        return GLib.SOURCE_CONTINUE;
    }

    _spotShowing() {
        for (const fx of this._fx.values()) {
            if (fx._target && fx._spotTarget)
                return true;
        }
        return false;
    }

    _onEvent(ev) {
        if (ev.type() !== Clutter.EventType.SCROLL || !(ev.get_state() & SUPER) || !this._spotShowing())
            return Clutter.EVENT_PROPAGATE;
        if (ev.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
            return Clutter.EVENT_STOP;          // a wheel click also sends an emulated smooth copy
        let dir = 0;
        const d = ev.get_scroll_direction();
        if (d === Clutter.ScrollDirection.UP)
            dir = 1;
        else if (d === Clutter.ScrollDirection.DOWN)
            dir = -1;
        else if (d === Clutter.ScrollDirection.SMOOTH) {
            const [, dy] = ev.get_scroll_delta();
            this._acc = (this._acc ?? 0) + dy;
            if (Math.abs(this._acc) < 1)
                return Clutter.EVENT_STOP;
            dir = this._acc < 0 ? 1 : -1;
            this._acc = 0;
        }
        if (dir) {
            const wide = ev.get_state() & SHIFT;
            const key = wide ? 'privacy-width' : 'privacy-height';
            const [lo, hi, step] = wide ? [200, 4000, 60] : [60, 3000, 30];
            this._s.set_int(key, Math.max(lo, Math.min(hi, this._s.get_int(key) + dir * step)));
        }
        return Clutter.EVENT_STOP;
    }

    destroy() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._s.disconnectObject(this);
        global.display.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        global.backend.get_cursor_tracker().disconnectObject(this);
        global.stage.disconnectObject(this);
        for (const [w, id] of this._titleWatch) {
            w.disconnect(id);
            w.disconnectObject(this);
        }
        this._titleWatch.clear();
        for (const [a, fx] of this._fx) {
            a.disconnectObject(this);
            a.remove_effect(fx);
        }
        this._fx.clear();
        if (this.on)
            Main.messageTray.bannerBlocked = this._bannerWas ?? false;
        this.on = false;
        this._chip?.destroy();
        this._chip = null;
    }
}
