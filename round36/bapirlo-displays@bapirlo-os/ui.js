// Kuro Displays — the picker (Super+P) and the small toast. Everything re-renders from the manager's state.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import * as C from './core.js';

const MAP_W = 392, MAP_H = 128;
const ROTATIONS = [[0, 'Normal'], [1, 'Portrait'], [3, 'Portrait ⟲'], [2, 'Flipped']];
const SIDE_LABEL = {left: '← Left', above: '↑ Above', below: '↓ Below', right: 'Right →'};
const MAX_DIM = 0.85;

export const shortName = mon => (mon.builtin ? 'Laptop' : mon.name);

function button(label, {on = false, sensitive = true, cls = '', onClick}) {
    const b = new St.Button({
        style_class: `kd-chip ${cls}${on ? ' kd-on' : ''}`, label, can_focus: sensitive,
        reactive: sensitive, x_expand: true,
    });
    b.get_child()?.clutter_text?.set_ellipsize?.(3);
    if (!sensitive)
        b.add_style_class_name('kd-off');
    if (onClick)
        b.connect('clicked', onClick);
    return b;
}

export class Picker {
    constructor(ext) {
        this._ext = ext;
        this._mgr = ext.manager;
        this._focusId = null;
    }

    get isOpen() {
        return !!this._catcher;
    }

    toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        if (this.isOpen)
            return;
        // a popup (Control Centre) holds its own grab; let it go first
        Main.panel.menuManager.activeMenu?.close();
        this._catcher = new St.Widget({
            reactive: true, can_focus: true, style_class: 'kd-catcher',
            layout_manager: new Clutter.FixedLayout(),
            width: global.stage.width, height: global.stage.height,
        });
        this._card = new St.BoxLayout({
            style_class: 'kd-card', orientation: Clutter.Orientation.VERTICAL, reactive: true, opacity: 0,
        });
        this._catcher.add_child(this._card);
        Main.uiGroup.add_child(this._catcher);
        this._grab = Main.pushModal(this._catcher, {actionMode: Shell.ActionMode.POPUP});
        this._catcher.connect('button-press-event', (a, ev) => {
            if (global.stage.get_event_actor(ev) === a)
                this.close();
            return Clutter.EVENT_PROPAGATE;
        });
        this._catcher.connect('key-press-event', (_a, ev) => this._key(ev));
        this.render();
        this._card.ease({opacity: 255, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    close() {
        if (!this._catcher)
            return;
        Main.popModal(this._grab);
        this._grab = null;
        this._catcher.destroy();
        this._catcher = this._card = null;
    }

    _key(ev) {
        const sym = ev.get_key_symbol();
        if (sym === Clutter.KEY_Escape || ((ev.get_state() & Clutter.ModifierType.MOD4_MASK) && (sym === Clutter.KEY_p || sym === Clutter.KEY_P))) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        const nth = {[Clutter.KEY_1]: 'main', [Clutter.KEY_2]: 'extend', [Clutter.KEY_3]: 'mirror', [Clutter.KEY_4]: 'external'}[sym];
        if (nth && this._mgr.hasExternal) {
            this._ext.setMode(nth);
            return Clutter.EVENT_STOP;
        }
        const dir = {
            [Clutter.KEY_Left]: St.DirectionType.LEFT, [Clutter.KEY_Right]: St.DirectionType.RIGHT,
            [Clutter.KEY_Up]: St.DirectionType.UP, [Clutter.KEY_Down]: St.DirectionType.DOWN,
            [Clutter.KEY_Tab]: St.DirectionType.TAB_FORWARD,
        }[sym];
        if (dir !== undefined) {
            this._card.navigate_focus(global.stage.key_focus, dir, true);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    render() {
        if (!this._card)
            return;
        const focus = global.stage.key_focus;
        if (focus?._kdId)
            this._focusId = focus._kdId;
        this._catcher.set_size(global.stage.width, global.stage.height);
        this._card.destroy_all_children();
        this._focusable = new Map();

        const state = this._mgr.state;
        const head = new St.BoxLayout({style_class: 'kd-head'});
        head.add_child(new St.Icon({icon_name: 'video-display-symbolic', style_class: 'kd-head-icon'}));
        head.add_child(new St.Label({text: 'Displays', style_class: 'kd-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        head.add_child(new St.Label({text: 'Super+P', style_class: 'kd-hint', y_align: Clutter.ActorAlign.CENTER}));
        this._card.add_child(head);

        if (!state || !this._mgr.hasExternal)
            this._renderEmpty();
        else
            this._renderScreens(state);

        const foot = new St.BoxLayout({style_class: 'kd-foot'});
        const settings = button('All display settings…', {cls: 'kd-link', onClick: () => {
            this.close();
            Shell.AppSystem.get_default().lookup_app('gnome-display-panel.desktop')?.activate() ??
                GLib.spawn_command_line_async('gnome-control-center display');
        }});
        foot.add_child(settings);
        this._card.add_child(foot);

        this._place();
        const mode = state && this._mgr.hasExternal ? C.effectiveMode(state, this._mgr.profile, this._mgr.lid) : null;
        const again = this._focusable.get(this._focusId) ?? this._focusable.get(`mode-${mode}`) ??
            this._focusable.values().next().value;
        (again ?? this._catcher).grab_key_focus();
    }

    _renderEmpty() {
        const msg = new St.BoxLayout({style_class: 'kd-empty', orientation: Clutter.Orientation.VERTICAL});
        msg.add_child(new St.Label({text: 'No external screen found', style_class: 'kd-empty-title'}));
        for (const t of ['Plug it in and this opens up by itself: the top bar and dock move to it.',
            'No picture? Portable screens often need a second cable for power, and many USB-C charging cables carry no video.']) {
            const l = new St.Label({text: t, style_class: 'kd-empty-text'});
            l.clutter_text.line_wrap = true;
            msg.add_child(l);
        }
        this._card.add_child(msg);
    }

    _renderScreens(state) {
        const profile = this._mgr.profile;
        const main = C.mainMonitor(state);
        const exts = C.externals(state);
        this._sel = exts.find(m => m.key === this._sel?.key) ?? exts[0];
        const sel = this._sel;
        const mode = C.effectiveMode(state, profile, this._mgr.lid);
        const saved = profile?.mons?.[sel.key] ?? {};
        const logical = state.logicals.find(l => l.connectors.includes(sel.connector));
        const prim = state.logicals.find(l => l.primary);

        this._card.add_child(this._map(state, prim));

        const modes = new St.BoxLayout({style_class: 'kd-modes'});
        const canMirror = !!C.commonMirror(state);
        const lidShut = this._mgr.lid && main.builtin;
        const defs = [
            ['main', `1  ${shortName(main)} only`, !lidShut, 'on', 'off'],
            ['extend', '2  Extend', !lidShut, 'on', 'on'],
            ['mirror', '3  Mirror', canMirror && !lidShut, 'on', 'same'],
            ['external', exts.length > 1 ? '4  Externals only' : '4  External only', true, 'off', 'on'],
        ];
        for (const [id, text, ok, a, b] of defs) {
            const btn = new St.Button({
                style_class: `kd-mode${mode === id ? ' kd-on' : ''}${ok ? '' : ' kd-off'}`,
                can_focus: ok, reactive: ok, x_expand: true,
            });
            const col = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'kd-mode-box', x_expand: true});
            const pic = new St.BoxLayout({style_class: 'kd-pic', x_align: Clutter.ActorAlign.CENTER});
            pic.add_child(new St.Widget({style_class: `kd-pic-a kd-pic-${a}`}));
            pic.add_child(new St.Widget({style_class: `kd-pic-b kd-pic-${b}`}));
            col.add_child(pic);
            col.add_child(new St.Label({text: text.slice(3), style_class: 'kd-mode-label', x_align: Clutter.ActorAlign.CENTER}));
            btn.set_child(col);
            btn.connect('clicked', () => this._ext.setMode(id));
            this._track(btn, `mode-${id}`);
            modes.add_child(btn);
        }
        this._card.add_child(modes);

        if (mode === 'extend' || (mode === 'external' && exts.length > 1)) {
            const lit = state.monitors.filter(m => state.logicals.some(l => l.connectors.includes(m.connector)));
            this._row('Bars on', lit.map(m => this._track(button(shortName(m), {
                on: !!prim?.connectors.includes(m.connector),
                onClick: () => this._ext.setBars(m.key),
            }), `bars-${m.key}`)));
        }

        if (exts.length > 1) {
            this._row('Screen', exts.map(m => this._track(button(shortName(m), {
                on: m === sel, onClick: () => {
                    this._sel = m;
                    this.render();
                },
            }), `sel-${m.key}`)));
        }

        if (mode === 'extend') {
            const side = saved.side ?? 'right';
            this._row('Sits', C.SIDES.map(s => this._track(button(SIDE_LABEL[s], {
                on: side === s, onClick: () => this._ext.setOption(sel.key, {side: s}),
            }), `side-${s}`)));
        }

        if (logical) {
            const multi = logical.connectors.length > 1;
            if (!multi) {
                this._row('Rotate', ROTATIONS.map(([t, text]) => this._track(button(text, {
                    on: logical.transform === t, onClick: () => this._ext.setOption(sel.key, {transform: t}),
                }), `rot-${t}`)));
                const scales = C.scaleChoices(sel);
                if (scales.length > 1) {
                    this._row('Text size', scales.map(s => this._track(button(`${Math.round(s * 100)}%`, {
                        on: Math.abs(logical.scale - s) < 0.01, onClick: () => this._ext.setOption(sel.key, {scale: s}),
                    }), `scale-${s}`)));
                }
                const rates = C.refreshChoices(sel);
                if (rates.length > 1) {
                    this._row('Refresh', rates.slice(0, 5).map(r => this._track(button(`${r.hz} Hz`, {
                        on: r.current, onClick: () => this._ext.setOption(sel.key, {modeId: r.id}, true),
                    }), `hz-${r.hz}`)));
                }
            }
            const row = new St.BoxLayout({style_class: 'kd-row'});
            row.add_child(new St.Label({text: 'Dim', style_class: 'kd-row-label', y_align: Clutter.ActorAlign.CENTER}));
            const slider = new Slider(Math.min((saved.dim ?? 0) / MAX_DIM, 1));
            slider.x_expand = true;
            slider.add_style_class_name('kd-slider');
            slider.connect('notify::value', () => this._ext.setDim(sel.key, slider.value * MAX_DIM));
            this._track(slider, 'dim');
            row.add_child(slider);
            this._card.add_child(row);
        }
    }

    _track(actor, id) {
        actor._kdId = id;
        if (actor.can_focus !== false)
            this._focusable.set(id, actor);
        return actor;
    }

    _row(label, actors) {
        const row = new St.BoxLayout({style_class: 'kd-row'});
        row.add_child(new St.Label({text: label, style_class: 'kd-row-label', y_align: Clutter.ActorAlign.CENTER}));
        const chips = new St.BoxLayout({style_class: 'kd-chips', x_expand: true});
        actors.forEach(a => chips.add_child(a));
        row.add_child(chips);
        this._card.add_child(row);
    }

    // the screens drawn to scale; the red strips are the bars, click a screen to send them there
    _map(state, prim) {
        const rects = state.logicals.map(l => {
            const mons = state.monitors.filter(m => l.connectors.includes(m.connector));
            const md = mons[0].modes.find(m => m.current) ?? mons[0].modes[0];
            const [w, h] = C.logicalSize(md, l.scale, l.transform, state.layoutMode);
            return {l, mons, x: l.x, y: l.y, w, h};
        });
        const box = new St.Widget({
            style_class: 'kd-map', width: MAP_W, height: MAP_H, layout_manager: new Clutter.FixedLayout(),
            x_align: Clutter.ActorAlign.CENTER,
        });
        const minX = Math.min(...rects.map(r => r.x)), minY = Math.min(...rects.map(r => r.y));
        const maxX = Math.max(...rects.map(r => r.x + r.w)), maxY = Math.max(...rects.map(r => r.y + r.h));
        const k = Math.min((MAP_W - 16) / (maxX - minX), (MAP_H - 16) / (maxY - minY));
        const ox = (MAP_W - (maxX - minX) * k) / 2, oy = (MAP_H - (maxY - minY) * k) / 2;
        const canMove = rects.length > 1;
        for (const r of rects) {
            const isPrim = r.l === prim;
            const tile = new St.Button({
                style_class: `kd-screen${isPrim ? ' kd-screen-bars' : ''}`,
                can_focus: canMove && !isPrim, reactive: canMove && !isPrim,
            });
            const w = Math.max(24, Math.round(r.w * k) - 3), h = Math.max(20, Math.round(r.h * k) - 3);
            tile.set_position(Math.round(ox + (r.x - minX) * k) + 1, Math.round(oy + (r.y - minY) * k) + 1);
            tile.set_size(w, h);
            const inner = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: w, height: h});
            const name = r.mons.map(shortName).join(' + ');
            const label = new St.Label({text: name, style_class: 'kd-screen-name'});
            label.clutter_text.ellipsize = 3;
            const room = w - 8;
            const [, natW] = label.get_preferred_width(-1);
            const [, natH] = label.get_preferred_height(-1);
            label.set_width(Math.min(natW, room));
            label.set_position(Math.round((w - Math.min(natW, room)) / 2), Math.round((h - natH) / 2));
            inner.add_child(label);
            if (isPrim) {
                const top = new St.Widget({style_class: 'kd-bar-top', width: w - 2, height: 5});
                top.set_position(1, 1);
                const dockW = Math.round(w / 2);
                const dock = new St.Widget({style_class: 'kd-bar-dock', width: dockW, height: 5});
                dock.set_position(Math.round((w - dockW) / 2), h - 8);
                inner.add_child(top);
                inner.add_child(dock);
            }
            tile.set_child(inner);
            if (canMove && !isPrim) {
                tile.connect('clicked', () => this._ext.setBars(r.mons[0].key));
                this._track(tile, `map-${r.mons[0].key}`);
            }
            box.add_child(tile);
        }
        const wrap = new St.Bin({style_class: 'kd-map-wrap', child: box, x_expand: true});
        return wrap;
    }

    _place() {
        const m = Main.layoutManager.monitors[global.display.get_current_monitor()] ?? Main.layoutManager.primaryMonitor;
        if (!m)
            return;
        const [, natH] = this._card.get_preferred_height(-1);
        const [, natW] = this._card.get_preferred_width(-1);
        this._card.set_position(Math.round(m.x + (m.width - natW) / 2), Math.round(m.y + Math.max(8, (m.height - natH) / 2)));
    }
}

// non-modal, bottom middle of the bars' screen. Optional buttons; goes away after `seconds`.
export class Toast {
    constructor() {
        this._box = null;
    }

    show(text, {buttons = [], seconds = 6, onExpire = null, tick = null} = {}) {
        this.hide();
        const box = this._box = new St.BoxLayout({style_class: 'kd-toast', reactive: true, track_hover: true});
        const label = new St.Label({
            text: tick ? tick(seconds) : text, style_class: 'kd-toast-text', y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(label);
        for (const [title, cb] of buttons) {
            const b = new St.Button({label: title, style_class: 'kd-toast-btn', can_focus: true});
            b.connect('clicked', () => {
                this._expire = null;
                this.hide();
                cb();
            });
            box.add_child(b);
        }
        Main.uiGroup.add_child(box);
        this._place();
        Main.layoutManager.connectObject('monitors-changed', () => this._place(), this);
        this._expire = onExpire;
        let left = seconds;
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if (!tick && box.hover)     // reading it: wait
                return GLib.SOURCE_CONTINUE;
            left--;
            if (tick && left > 0)
                label.text = tick(left);
            if (left > 0)
                return GLib.SOURCE_CONTINUE;
            this._timer = 0;
            const cb = this._expire;
            this._expire = null;
            this.hide();
            cb?.();
            return GLib.SOURCE_REMOVE;
        });
    }

    _place() {
        const box = this._box;
        const m = Main.layoutManager.primaryMonitor;
        if (!box || !m)
            return;
        const [, w] = box.get_preferred_width(-1);
        const [, h] = box.get_preferred_height(-1);
        box.set_position(Math.round(m.x + (m.width - w) / 2), Math.round(m.y + m.height - h - 96));
    }

    hide() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._expire = null;
        Main.layoutManager.disconnectObject(this);
        this._box?.destroy();
        this._box = null;
    }
}
