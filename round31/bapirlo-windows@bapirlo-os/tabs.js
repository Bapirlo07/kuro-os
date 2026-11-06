// Kuro Windows · Window Tabs — any windows can share one frame as tabs (GNOME Shell 50/51).
//   · drag a window by its title bar onto the TOP EDGE of another window, wait for the red frame
//     ("Drop to make tabs"), let go → both live in one frame with a tab strip on top
//   · Super+Alt+J: tab the focused window with the window behind it — or, if it's a tab, pull it out
//   · Super+Alt+] / Super+Alt+[ : next / previous tab        click a tab = show it
//   · middle-click a tab or its × = close that window        right-click a tab = pull it out
//   · move / resize the shown window and the whole group follows; Alt+Tab or the dock to a hidden tab
//     shows it in the frame
// Hidden tabs are minimised (no animation), so they cost nothing and can never peek out from behind.
// Turning the extension off (or the tabs-enabled key) gives every window back, side by side.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const H = 34;            // tab strip height (px)
const BAND = 56;         // how far down from a window's top edge counts as "its title bar" for a drop
const DWELL = 320;       // ms the pointer must rest there before the drop is armed
const TAB_MAX = 260;

const MOVE_OPS = new Set([Meta.GrabOp.MOVING, Meta.GrabOp.MOVING_UNCONSTRAINED]);

// (a maximised window reports allows_move/resize = false, but it can still be un-maximised into a frame)
export const tabbable = w => !!w && w.window_type === Meta.WindowType.NORMAL && !w.is_skip_taskbar() &&
    (w.is_maximized() || (w.allows_move() && w.allows_resize())) && !w.is_on_all_workspaces() &&
    !w.get_transient_for() && !w.is_fullscreen();
const appOf = w => Shell.WindowTracker.get_default().get_window_app(w);
const now = () => global.get_current_time() || global.display.get_current_time_roundtrip();
const rectOf = f => ({x: f.x, y: f.y, w: f.width, h: f.height});
const inside = (r, x, y) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

function quiet(w, fn) {             // minimise / unminimise without the effect
    const a = w.get_compositor_private();
    if (a)
        Main.wm.skipNextEffect(a);
    fn();
}

class Group {
    constructor(mgr, first) {
        this.mgr = mgr;
        this.wins = [];
        this.active = null;
        this.labels = new Map();
        const wa = first.get_work_area_current_monitor();
        this.maxed = first.is_maximized();
        if (this.maxed) {
            first.unmaximize();
            this.rect = rectOf(wa);
            this.shrunk = true;
        } else {
            const f = first.get_frame_rect();
            this.shrunk = f.y - H < wa.y;          // no room above → the window gives up the strip's height
            this.rect = this.shrunk ? rectOf(f) : {x: f.x, y: f.y - H, w: f.width, h: f.height + H};
        }
        this.inset = false;                        // true: windows fill the whole rect, tabs float as a pill
        this.strip = new St.BoxLayout({style_class: 'kw-strip', reactive: true, visible: false});
        global.window_group.add_child(this.strip);
    }

    // the window part of the frame (below the strip)
    winRect() {
        if (this.inset)
            return {...this.rect};
        return {x: this.rect.x, y: this.rect.y + H, w: this.rect.w, h: Math.max(80, this.rect.h - H)};
    }

    add(w) {
        if (this.wins.includes(w))
            return;
        this.wins.push(w);
        this.mgr._of.set(w, this);
        w.connectObject(
            'unmanaging', () => this.remove(w, true),
            'notify::title', () => this._title(w),
            'position-changed', () => this._moved(w),
            'size-changed', () => this._moved(w),
            'notify::minimized', () => this.mgr._busy || w !== this.active || this.layout(),
            'workspace-changed', () => this._workspace(w), this);
        this.build();
    }

    show(w) {
        if (!this.wins.includes(w))
            return;
        const prev = this.active;
        this.mgr._busy++;
        try {
            this.active = w;
            const r = this.winRect();
            const big = prev && prev !== w && prev.is_maximized();    // the shown tab was maximised by hand
            if (big) {
                if (!w.is_maximized())
                    w.maximize();
            } else {
                if (w.is_maximized())
                    w.unmaximize();
                w.move_resize_frame(false, r.x, r.y, r.w, r.h);
            }
            if (w.minimized)
                quiet(w, () => w.unminimize());
            const ws = prev?.get_workspace();
            if (ws && w.get_workspace() !== ws)
                w.change_workspace(ws);
            w.activate(now());
            for (const o of this.wins)
                if (o !== w && !o.minimized)
                    quiet(o, () => o.minimize());
        } finally {
            this.mgr._busy--;
        }
        this.build();
    }

    step(d) {
        const i = this.wins.indexOf(this.active);
        this.show(this.wins[(i + d + this.wins.length) % this.wins.length]);
    }

    // a window leaves: closed (closing) or pulled out
    remove(w, closing) {
        const i = this.wins.indexOf(w);
        if (i < 0)
            return;
        w.disconnectObject(this);
        this.wins.splice(i, 1);
        this.labels.delete(w);
        this.mgr._of.delete(w);
        const wasActive = w === this.active;
        if (!closing)
            this._putBack(w, 1);
        if (this.wins.length <= 1) {
            this.dissolve(wasActive && closing);
            return;
        }
        if (wasActive) {
            this.active = null;
            this.show(this.wins[Math.min(i, this.wins.length - 1)]);
        } else {
            this.build();
        }
    }

    // a window goes back to being on its own, a little offset from the frame (n-th one: further)
    _putBack(w, n) {
        this.mgr._busy++;
        try {
            const r = this.winRect();
            const wa = w.get_work_area_current_monitor();
            const off = 36 * n;
            const x = Math.min(r.x + off, wa.x + wa.width - 200), y = Math.min(r.y + off, wa.y + wa.height - 120);
            w.move_resize_frame(false, x, y, Math.min(r.w, wa.x + wa.width - x), Math.min(r.h, wa.y + wa.height - y));
            if (w.minimized)
                quiet(w, () => w.unminimize());
        } finally {
            this.mgr._busy--;
        }
    }

    // everyone back on their own; the shown window keeps the frame (whole, incl. the strip's space)
    dissolve(focusLast = false) {
        this.mgr._groups.delete(this);
        const keep = this.active && this.wins.includes(this.active) ? this.active : this.wins[0];
        let n = 1;
        for (const w of [...this.wins]) {
            w.disconnectObject(this);
            this.mgr._of.delete(w);
            if (w !== keep)
                this._putBack(w, n++);
        }
        if (keep) {
            this.mgr._busy++;
            try {
                if (keep.minimized)
                    quiet(keep, () => keep.unminimize());
                if (keep.is_maximized()) {
                    // already as big as it gets
                } else if (this.maxed) {
                    keep.maximize();
                } else if (this.shrunk) {
                    const r = this.rect;
                    keep.move_resize_frame(false, r.x, r.y, r.w, r.h);
                }
                if (focusLast)
                    keep.activate(now());
            } finally {
                this.mgr._busy--;
            }
        }
        this.wins = [];
        this.strip.destroy();
        this.strip = null;
    }

    _moved(w) {
        if (this.mgr._busy || w !== this.active || w.minimized)
            return;
        if (!w.is_maximized() && !w.is_fullscreen()) {
            const f = w.get_frame_rect();
            const mine = this.winRect();
            if (f.x === mine.x && f.y === mine.y && f.width === mine.w && f.height === mine.h) {
                this.layout();                     // just where we put it (our own move landing late)
                return;
            }
            const wa = w.get_work_area_current_monitor();
            this.inset = f.y - H < wa.y;           // pushed to the top: tabs float inside (pill), not under the bar
            this.rect = this.inset ? rectOf(f) : {x: f.x, y: f.y - H, w: f.width, h: f.height + H};
            this.shrunk = false;                   // moved / resized by hand: that's its new home
            this.maxed = false;
        }
        this.layout();
    }

    _workspace(w) {
        if (this.mgr._busy || w !== this.active)
            return;
        const ws = w.get_workspace();
        if (!ws)
            return;
        this.mgr._busy++;
        try {
            for (const o of this.wins)
                if (o !== w && o.get_workspace() !== ws)
                    o.change_workspace(ws);
        } finally {
            this.mgr._busy--;
        }
        this.layout();
    }

    _title(w) {
        const l = this.labels.get(w);
        if (l)
            l.text = w.get_title() || appOf(w)?.get_name() || 'Window';
    }

    build() {
        if (!this.strip)
            return;
        this.strip.destroy_all_children();
        this.labels.clear();
        for (const w of this.wins) {
            const app = appOf(w);
            const tab = new St.Button({style_class: `kw-tab${w === this.active ? ' kw-active' : ''}`,
                button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE,
                can_focus: false, x_expand: true});
            const box = new St.BoxLayout({style_class: 'kw-tab-box', x_expand: true});
            box.add_child(app?.create_icon_texture(16) ??
                new St.Icon({icon_name: 'application-x-executable-symbolic', icon_size: 16}));
            const label = new St.Label({text: w.get_title() || app?.get_name() || 'Window', x_expand: true,
                y_align: Clutter.ActorAlign.CENTER, style_class: 'kw-tab-label'});
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            box.add_child(label);
            const close = new St.Button({style_class: 'kw-close', can_focus: false, y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 12})});
            close.connect('clicked', () => w.delete(now()));
            box.add_child(close);
            tab.set_child(box);
            tab.connect('clicked', (_b, button) => {
                if (button === Clutter.BUTTON_MIDDLE)
                    w.delete(now());
                else if (button === Clutter.BUTTON_SECONDARY)
                    this.remove(w, false);
                else
                    this.show(w);
            });
            this.labels.set(w, label);
            this.strip.add_child(tab);
        }
        this.layout();
    }

    layout() {
        const a = this.active;
        if (!this.strip || !a)
            return;
        const onWs = a.located_on_workspace(global.workspace_manager.get_active_workspace());
        const vis = this.mgr._shown && !a.minimized && !a.is_fullscreen() && onWs;
        this.strip.visible = vis;
        if (!vis)
            return;
        const n = this.wins.length;
        let x, y, width;
        const f = a.get_frame_rect();
        const wa = a.get_work_area_current_monitor();
        if (a.is_maximized() || f.y - H < wa.y) {
            // maximised / pushed to the top by hand: a compact pill over the middle of its title bar
            width = Math.min(f.width * 0.55, n * 210);
            x = f.x + (f.width - width) / 2;
            y = f.y + 2;
            this.strip.add_style_class_name('kw-pill');
        } else {
            x = f.x;
            y = f.y - H;
            width = f.width;
            this.strip.remove_style_class_name('kw-pill');
        }
        this.strip.set_position(Math.round(x), Math.round(y));
        this.strip.set_size(Math.round(width), H);
        const tabW = Math.min(TAB_MAX, Math.floor((width - 8 - 4 * (n - 1)) / n));
        for (const c of this.strip.get_children()) {
            c.x_expand = false;
            c.set_width(tabW);
        }
        this.restack();
    }

    restack() {
        const actor = this.active?.get_compositor_private();
        if (this.strip && actor && actor.get_parent() === global.window_group)
            global.window_group.set_child_above_sibling(this.strip, actor);
    }
}

export class WindowTabs {
    constructor(settings) {
        this._s = settings;
        this._groups = new Set();
        this._of = new Map();          // window → its group
        this._busy = 0;
        this._shown = !Main.overview.visible;
        this._drag = null;
        this._drop = new St.Widget({style_class: 'kw-drop', visible: false, layout_manager: new Clutter.BinLayout()});
        this._drop.add_child(new St.Label({text: 'Drop to make tabs', style_class: 'kw-drop-label',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.START}));
        Main.layoutManager.uiGroup.add_child(this._drop);

        global.display.connectObject(
            'grab-op-begin', (_d, w, op) => this._grabBegin(w, op),
            'grab-op-end', (_d, w) => this._grabEnd(w),
            'notify::focus-window', () => this._focus(),
            'restacked', () => this._groups.forEach(g => g.restack()),
            'in-fullscreen-changed', () => this._layoutAll(), this);
        global.workspace_manager.connectObject('active-workspace-changed', () => this._layoutAll(), this);
        Main.overview.connectObject(
            'showing', () => this._setShown(false),
            'hidden', () => this._setShown(true), this);
        Main.sessionMode.connectObject('updated', () => this._setShown(!Main.sessionMode.isLocked && !Main.overview.visible), this);

        const f = Meta.KeyBindingFlags.NONE, m = Shell.ActionMode.NORMAL;
        Main.wm.addKeybinding('tabs-join', settings, f, m, () => this.joinFocused());
        Main.wm.addKeybinding('tabs-next', settings, f, m, () => this._of.get(global.display.focus_window)?.step(1));
        Main.wm.addKeybinding('tabs-prev', settings, f, m, () => this._of.get(global.display.focus_window)?.step(-1));
    }

    destroy() {
        for (const k of ['tabs-join', 'tabs-next', 'tabs-prev'])
            Main.wm.removeKeybinding(k);
        this._stopDrag();
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        for (const g of [...this._groups])
            g.dissolve(false);
        this._drop.destroy();
    }

    groupOf(w) {
        return this._of.get(w) ?? null;
    }

    // put w into target's group (making one if needed); w becomes the shown tab
    join(target, w) {
        if (target === w || !tabbable(target) || !tabbable(w))
            return false;
        if (this._of.get(w) === this._of.get(target) && this._of.get(w))
            return false;
        this._of.get(w)?.remove(w, false);
        let g = this._of.get(target);
        if (!g) {
            g = new Group(this, target);
            this._groups.add(g);
            g.add(target);
            g.active = target;
        }
        g.add(w);
        g.show(w);
        return true;
    }

    joinFocused() {
        const w = global.display.focus_window;
        if (!w)
            return;
        const g = this._of.get(w);
        if (g) {
            g.remove(w, false);
            w.activate(now());
            return;
        }
        const target = this._behind(w);
        if (!target || !this.join(target, w))
            Main.osdWindowManager.showAll(Gio.ThemedIcon.new('view-paged-symbolic'), 'No window behind it to tab with', null, null);
    }

    // the window under w that overlaps it most (same workspace + monitor)
    _behind(w) {
        const f = w.get_frame_rect();
        const ws = w.get_workspace();
        let best = null, area = 0;
        for (const o of global.display.sort_windows_by_stacking(ws.list_windows()).reverse()) {
            if (o === w || o.minimized || !tabbable(o) || o.get_monitor() !== w.get_monitor())
                continue;
            const r = o.get_frame_rect();
            const ix = Math.max(0, Math.min(f.x + f.width, r.x + r.width) - Math.max(f.x, r.x));
            const iy = Math.max(0, Math.min(f.y + f.height, r.y + r.height) - Math.max(f.y, r.y));
            if (ix * iy > area) {
                area = ix * iy;
                best = o;
            }
        }
        return best ?? global.display.sort_windows_by_stacking(ws.list_windows()).reverse()
            .find(o => o !== w && !o.minimized && tabbable(o) && o.get_monitor() === w.get_monitor()) ?? null;
    }

    _focus() {
        const w = global.display.focus_window;
        const g = w && this._of.get(w);
        if (g && !this._busy && g.active !== w)
            g.show(w);
    }

    _setShown(v) {
        this._shown = v;
        this._layoutAll();
    }

    _layoutAll() {
        this._groups.forEach(g => g.layout());
    }

    // ---- drag a window onto another one's top edge -------------------------------------------------
    _grabBegin(w, op) {
        if (!this._s.get_boolean('tabs-drag') || !MOVE_OPS.has(op) || !tabbable(w) || this._of.has(w))
            return;
        this._stopDrag();
        this._drag = {w, target: null, since: 0, armed: false};
        this._drag.id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _grabEnd(w) {
        const d = this._drag;
        this._stopDrag();
        if (d && d.w === w && d.armed && d.target)
            this.join(d.target, w);
    }

    _stopDrag() {
        if (this._drag?.id)
            GLib.source_remove(this._drag.id);
        this._drag = null;
        this._drop.hide();
    }

    // the window (or tab group) whose top band is under the pointer, ignoring the dragged one
    _targetAt(x, y, dragged) {
        const ws = global.workspace_manager.get_active_workspace();
        for (const o of global.display.sort_windows_by_stacking(ws.list_windows()).reverse()) {
            if (o === dragged || o.minimized || !o.showing_on_its_workspace())
                continue;
            const g = this._of.get(o);
            if (g && g.active !== o)
                continue;
            const f = rectOf(o.get_frame_rect());
            const full = g ? {...f, y: f.y - H, h: f.h + H} : f;
            if (!inside(full, x, y))
                continue;                  // not under the pointer
            if (!tabbable(o) && !g)
                return null;               // covered by something that can't take tabs
            return y < full.y + (g ? H : 0) + BAND ? {win: o, rect: full} : null;
        }
        return null;
    }

    _tick() {
        const d = this._drag;
        if (!d)
            return;
        const [x, y] = global.get_pointer();
        const t = this._targetAt(x, y, d.w);
        const ms = GLib.get_monotonic_time() / 1000;
        if (t?.win !== d.target) {
            d.target = t?.win ?? null;
            d.since = ms;
            d.armed = false;
            this._drop.hide();
        } else if (t && !d.armed && ms - d.since >= DWELL) {
            d.armed = true;
            this._drop.set_position(t.rect.x, t.rect.y);
            this._drop.set_size(t.rect.w, t.rect.h);
            this._drop.show();
            Main.layoutManager.uiGroup.set_child_above_sibling(this._drop, null);
        }
    }
}
