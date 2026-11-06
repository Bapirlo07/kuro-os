// Kuro Switcher (round 34, rebuilt in 34c) — Super+Tab shows your windows as live previews.
// One calm glass panel, equal-sized cards (preview + app icon + title), and a single crimson ring that glides
// to the selected window. Tab / → next · Shift+Tab / ← previous · W or F4 closes the selected window ·
// let go of Super to switch. Built on GNOME's own SwitcherPopup, so it behaves exactly like the stock switcher.
//
// Speed rules (34c): nothing animates per card while you tab — only the ring moves (a pure transform, no
// relayout, no offscreen pass). Cards always paint at full opacity (a translucent card holding a live window
// clone forces an offscreen render every frame), no CSS transitions (St renders both states offscreen), and
// no scroll-fade shader on the row.
// Setting: switcher-enabled (Super+Tab), switcher-alt-tab (also take Alt+Tab).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as AltTab from 'resource:///org/gnome/shell/ui/altTab.js';
import * as SwitcherPopup from 'resource:///org/gnome/shell/ui/switcherPopup.js';

const SHOW_DELAY_MS = 90;      // stock waits 150 ms; still long enough that a quick tap never flashes the panel
const OPEN_MS = 170;
const RING_MS = 150;
const EXIT_MS = 120;
const CLOSE_MS = 150;
const THUMB_MIN = 120, THUMB_MAX = 280, THUMB_RATIO = 0.625;
const ICON = 18;

const WindowList = GObject.registerClass(
class KuroWindowList extends SwitcherPopup.SwitcherList {
    _init(windows) {
        super._init(false);
        this.add_style_class_name('kws-list');
        // the edge-fade shader re-renders the whole row offscreen every frame — the previews are sized to fit,
        // so it is not needed
        this._scrollView.remove_style_class_name('hfade');

        this.windows = windows;
        this.cards = [];
        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const mon = Main.layoutManager.primaryMonitor;
        const n = Math.max(windows.length, 1);
        // panel padding + per-card padding/spacing ≈ 44 + 28 px per card
        const fit = (mon.width - 112 * sf - 44 * sf) / n - 28 * sf;   // 56 px screen margin each side
        const tw = Math.round(Math.max(THUMB_MIN * sf, Math.min(THUMB_MAX * sf, fit)));
        const th = Math.round(tw * THUMB_RATIO);
        const tracker = Shell.WindowTracker.get_default();

        for (const w of windows) {
            const app = tracker.get_window_app(w);
            const card = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'kws-card'});

            const thumb = new St.Widget({style_class: 'kws-thumb', width: tw, height: th,
                layout_manager: new Clutter.BinLayout()});
            const actor = w.get_compositor_private();
            if (actor) {
                // crop to the visible frame: the actor also holds the client's invisible shadow margins
                const frame = w.get_frame_rect(), buf = w.get_buffer_rect();
                const [aw, ah] = actor.get_size();
                const fw = Math.max(frame.width, 1), fh = Math.max(frame.height, 1);
                const s = Math.min(tw / fw, th / fh, 1);
                const crop = new St.Widget({clip_to_allocation: true,
                    width: Math.round(fw * s), height: Math.round(fh * s),
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
                    x_expand: true, y_expand: true, opacity: w.minimized ? 110 : 255});
                crop.add_child(new Clutter.Clone({source: actor,
                    x: Math.round((buf.x - frame.x) * s), y: Math.round((buf.y - frame.y) * s),
                    width: Math.round(aw * s), height: Math.round(ah * s)}));
                thumb.add_child(crop);
            }
            if (!actor || w.minimized) {
                // minimised (or not yet drawn) windows show their app icon on the dimmed preview
                const big = app ? app.create_icon_texture(56)
                    : new St.Icon({icon_name: 'application-x-executable', icon_size: 56});
                thumb.add_child(new St.Bin({child: big, x_expand: true, y_expand: true,
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            }
            card.add_child(thumb);

            const row = new St.BoxLayout({style_class: 'kws-caption', x_align: Clutter.ActorAlign.START});
            row.add_child(app ? app.create_icon_texture(ICON)
                : new St.Icon({icon_name: 'application-x-executable', icon_size: ICON}));
            const title = new St.Label({text: w.get_title() || app?.get_name() || '', style_class: 'kws-title',
                y_align: Clutter.ActorAlign.CENTER});
            title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            title.set_width(Math.max(40, tw - (ICON + 10) * sf));
            row.add_child(title);
            card.add_child(row);

            card.window = w;
            this.addItem(card, title);
            this.cards.push(card);
        }

        // the selection ring: one actor behind the row that glides between cards
        this._ring = new St.Widget({style_class: 'kws-ring'});
        this.insert_child_below(this._ring, this._scrollView);
        this._ringPlaced = false;
        this._scrollView.hadjustment.connectObject('notify::value', () => this._moveRing(false), this);
    }

    // where the highlighted item box sits, in this actor's coordinates
    _ringTarget() {
        const box = this._items[this._highlighted];
        if (!box || !box.has_allocation())
            return null;
        const sv = this._scrollView;
        return [sv.x + this._list.x + box.x - sv.hadjustment.value, sv.y + this._list.y + box.y,
            box.width, box.height];
    }

    _moveRing(animate) {
        const t = this._ringTarget();
        if (!t) {
            this._ring.hide();
            return;
        }
        this._ring.show();
        if (this._ring.width !== t[2] || this._ring.height !== t[3])
            this._ring.queue_relayout();
        if (!animate || !this._ringPlaced) {
            this._ring.remove_all_transitions();
            this._ring.translation_x = t[0];
            this._ring.translation_y = t[1];
            this._ringPlaced = true;
            return;
        }
        this._ring.ease({translation_x: t[0], translation_y: t[1], duration: RING_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        const item = this._items[this._highlighted] ?? this._items[0];
        const [w, h] = item?.has_allocation() ? [item.width, item.height] : [0, 0];
        this._ring.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: w, y2: h}));
        // first layout, or the row changed under the ring (a window was closed): put it back on its card
        const t = this._ringTarget();
        if (t && (!this._ringPlaced || this._ringStale)) {
            this._ringStale = false;
            const placed = this._ringPlaced;
            if (!placed) {
                this._ring.translation_x = t[0];
                this._ring.translation_y = t[1];
                this._ringPlaced = true;
                this._ring.show();
            } else {
                global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                    this._moveRing(true);
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
    }

    removeItem(index) {
        this._ringStale = true;
        super.removeItem(index);
    }

    highlight(index, justOutline) {
        super.highlight(index, justOutline);
        this._moveRing(true);
    }
});

export const KuroSwitcherPopup = GObject.registerClass(
class KuroSwitcherPopup extends SwitcherPopup.SwitcherPopup {
    _init() {
        super._init();
        this.add_style_class_name('kws-popup');   // keeps the panel 56 px off the screen edges
        this._settings = new Gio.Settings({schema_id: 'org.gnome.shell.window-switcher'});
        const windows = AltTab.WindowSwitcherPopup.prototype._getWindowList.call(this);
        this._switcherList = new WindowList(windows);
        this._items = this._switcherList.cards;
    }

    show(backward, binding, mask) {
        const ok = super.show(backward, binding, mask);
        // swap the stock 150 ms wait for a shorter one
        if (ok && this._initialDelayTimeoutId) {
            GLib.source_remove(this._initialDelayTimeoutId);
            this._initialDelayTimeoutId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, SHOW_DELAY_MS,
                () => this._showImmediately());
        }
        return ok;
    }

    _keyPressHandler(keysym, action) {
        const A = Meta.KeyBindingAction;
        if (action === A.SWITCH_APPLICATIONS || action === A.SWITCH_WINDOWS || action === A.SWITCH_GROUP)
            this._select(this._next());
        else if (action === A.SWITCH_APPLICATIONS_BACKWARD || action === A.SWITCH_WINDOWS_BACKWARD ||
                 action === A.SWITCH_GROUP_BACKWARD)
            this._select(this._previous());
        else if (keysym === Clutter.KEY_Left)
            this._select(this._previous());
        else if (keysym === Clutter.KEY_Right)
            this._select(this._next());
        else if (keysym === Clutter.KEY_w || keysym === Clutter.KEY_W || keysym === Clutter.KEY_F4)
            this._closeSelected();
        else
            return Clutter.EVENT_PROPAGATE;
        return Clutter.EVENT_STOP;
    }

    _closeSelected() {
        const card = this._items[this._selectedIndex];
        if (!card || card._closing)
            return;
        card._closing = true;
        card.window.delete(global.get_current_time());
        // the card shrinks away, then the row closes the gap and the ring settles on the next window
        card.set_pivot_point(0.5, 0.5);
        card.ease({opacity: 0, scale_x: 0.88, scale_y: 0.88, duration: CLOSE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                const j = this._items.indexOf(card);
                if (j < 0 || this._leaving)
                    return;
                // drop it from our list first: removeItem() emits item-removed and the stock handler
                // re-selects (or fades out when empty) using this._items
                this._items.splice(j, 1);
                this._switcherList.cards = this._items;
                this._switcherList.removeItem(j);
            }});
    }

    _showImmediately() {
        if (this._initialDelayTimeoutId === 0)
            return;
        this._dim = new St.Widget({style_class: 'kws-dim', reactive: false, opacity: 0,
            x: 0, y: 0, width: global.stage.width, height: global.stage.height});
        Main.uiGroup.insert_child_below(this._dim, this);
        this._dim.ease({opacity: 255, duration: OPEN_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        super._showImmediately();
        // one short, quiet rise of the whole panel — no per-card work
        const list = this._switcherList;
        list.set_pivot_point(0.5, 0.5);
        list.opacity = 0;
        list.scale_x = list.scale_y = 0.965;
        list.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: OPEN_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
    }

    fadeAndDestroy() {
        this._popModal();
        if (this._leaving)
            return;
        if (this.opacity === 0) {
            this.destroy();
            return;
        }
        this._leaving = true;
        const list = this._switcherList;
        list.ease({scale_x: 0.98, scale_y: 0.98, duration: EXIT_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this.ease({opacity: 0, duration: EXIT_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this.destroy()});
    }

    _finish() {
        let card = this._items[this._selectedIndex];
        if (card?._closing)
            card = null;
        if (card)
            Main.activateWindow(card.window);
        super._finish();
    }

    _onDestroy() {
        if (this._dim) {
            const dim = this._dim;
            this._dim = null;
            dim.ease({opacity: 0, duration: EXIT_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => dim.destroy()});
        }
        super._onDestroy();
    }
});

const BINDINGS = {
    'switcher-enabled': ['switch-applications', 'switch-applications-backward'],
    'switcher-alt-tab': ['switch-windows', 'switch-windows-backward'],
};

export class KuroSwitcher {
    constructor(settings) {
        this._s = settings;
        this._taken = new Set();
        this._s.connectObject('changed::switcher-enabled', () => this._sync(),
            'changed::switcher-alt-tab', () => this._sync(), this);
        this._sync();
    }

    // GNOME 51 handler signature: (display, window, event, binding) — take the last arg so older shells work too
    _start(...args) {
        const binding = args[args.length - 1];
        if (Main.wm._workspaceSwitcherPopup)
            Main.wm._workspaceSwitcherPopup.destroy();
        const popup = new KuroSwitcherPopup();
        if (!popup._items.length || !popup.show(binding.is_reversed(), binding.get_name(), binding.get_mask()))
            popup.fadeAndDestroy();
    }

    _sync() {
        const mode = Shell.ActionMode.NORMAL;
        for (const [key, names] of Object.entries(BINDINGS)) {
            const want = this._s.get_boolean(key);
            for (const n of names) {
                if (want && !this._taken.has(n)) {
                    Main.wm.setCustomKeybindingHandler(n, mode, this._start.bind(this));
                    this._taken.add(n);
                } else if (!want && this._taken.has(n)) {
                    Main.wm.setCustomKeybindingHandler(n, mode, Main.wm._startSwitcher.bind(Main.wm));
                    this._taken.delete(n);
                }
            }
        }
    }

    destroy() {
        this._s.disconnectObject(this);
        for (const n of this._taken)
            Main.wm.setCustomKeybindingHandler(n, Shell.ActionMode.NORMAL, Main.wm._startSwitcher.bind(Main.wm));
        this._taken.clear();
    }
}
