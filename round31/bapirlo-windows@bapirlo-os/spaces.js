// Kuro Spaces (round 33) — save a setup ("Uni", "Work", "Gaming"): which apps are open, where each window sits,
// on which workspace, maximised or not. Opening a Space puts every matching window back in place, starts the
// apps that aren't running and places their windows as they appear, and tucks away (minimises — never closes)
// every window that isn't part of it. Switch back and those windows return.
// Top-bar chip (the Space's name) · Super+Alt+Space opens its menu · 4-finger swipe ← → = previous / next Space.
// Saved in ~/.local/share/bapirlo/spaces.json. Chrome / Files tabs and folders aren't saved — the apps' own
// session restore brings those back.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const FILE = GLib.build_filenamev([GLib.get_user_data_dir(), 'bapirlo', 'spaces.json']);
const PLACE_FOR_S = 40;         // windows of apps we started are placed when they appear, for this long
const SKIP_CLASS = /^(bapirlo-ai|os\.bapirlo\.QuickLook|gnome-shell|Gjs)$/i;

function load() {
    try {
        const [, bytes] = GLib.file_get_contents(FILE);
        const d = JSON.parse(new TextDecoder().decode(bytes));
        return {spaces: d.spaces ?? [], active: d.active ?? null};
    } catch (e) {
        return {spaces: [], active: null};
    }
}

function save(data) {
    try {
        GLib.mkdir_with_parents(GLib.path_get_dirname(FILE), 0o700);
        const f = Gio.File.new_for_path(FILE);
        const bytes = new TextEncoder().encode(JSON.stringify(data, null, 1));
        f.replace_contents_async(bytes, null, false, Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
            null, (_f, res) => {
                try {
                    f.replace_contents_finish(res);
                } catch (e) {
                    console.error(`Kuro Spaces: save failed: ${e.message}`);
                }
            });
    } catch (e) {
        console.error(`Kuro Spaces: save failed: ${e.message}`);
    }
}

function maximized(w) {
    return w.is_maximized ? w.is_maximized() : w.get_maximized?.() === Meta.MaximizeFlags.BOTH;
}

function wantedWindows() {
    return global.get_window_actors().map(a => a.meta_window).filter(w =>
        w && w.get_window_type() === Meta.WindowType.NORMAL && !w.skip_taskbar && !w.is_on_all_workspaces() &&
        !SKIP_CLASS.test(w.get_wm_class() ?? ''));
}

// GNOME 51: maximize()/unmaximize() take no arguments (50 and older want the flags)
function setMax(w, on) {
    if (w.is_maximized)
        on ? w.maximize() : w.unmaximize();
    else
        on ? w.maximize(Meta.MaximizeFlags.BOTH) : w.unmaximize(Meta.MaximizeFlags.BOTH);
}

function appIdOf(w) {
    return Shell.WindowTracker.get_default().get_window_app(w)?.get_id() ?? null;
}

const Chip = GObject.registerClass(
class KuroSpacesChip extends PanelMenu.Button {
    _init(spaces) {
        super._init(0.5, 'Kuro Spaces', false);
        this._spaces = spaces;
        const box = new St.BoxLayout({style_class: 'ksp-chip', y_align: Clutter.ActorAlign.CENTER});
        box.add_child(new St.Icon({icon_name: 'view-grid-symbolic', style_class: 'system-status-icon ksp-icon'}));
        this._label = new St.Label({style_class: 'ksp-label', y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._label);
        this.add_child(box);
        this.menu.box.add_style_class_name('ksp-menu');
        this.menu.connectObject('open-state-changed', (_m, open) => {
            if (open)
                this.fill();
        }, this);
        this.fill();
        this.sync();
    }

    sync() {
        const a = this._spaces.active;
        this._label.text = a ?? '';
        this._label.visible = !!a;
    }

    fill() {
        this.menu.removeAll();
        const s = this._spaces;
        const head = new PopupMenu.PopupBaseMenuItem({reactive: false});
        head.add_child(new St.Label({text: 'SPACES', style_class: 'ksp-head', x_expand: true}));
        this.menu.addMenuItem(head);
        if (!s.list.length) {
            const it = new PopupMenu.PopupMenuItem('Arrange your windows for one job, then save them as a Space.',
                {reactive: false});
            it.label.add_style_class_name('ksp-dim');
            it.label.clutter_text.line_wrap = true;
            this.menu.addMenuItem(it);
        }
        for (const sp of s.list) {
            const it = new PopupMenu.PopupMenuItem(`${sp.name}`);
            const n = new St.Label({text: `${sp.windows.length} window${sp.windows.length === 1 ? '' : 's'}`,
                style_class: 'ksp-count', x_expand: true, x_align: Clutter.ActorAlign.END});
            it.add_child(n);
            if (sp.name === s.active)
                it.setOrnament(PopupMenu.Ornament.DOT);
            else
                it.setOrnament(PopupMenu.Ornament.NONE);
            it.connect('activate', () => s.open(sp.name));
            this.menu.addMenuItem(it);
        }
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // "Save as a new Space": an entry right in the menu
        const row = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'ksp-new'});
        const entry = new St.Entry({hint_text: 'New Space name (e.g. Uni)…', can_focus: true, x_expand: true,
            style_class: 'ksp-entry'});
        const go = new St.Button({label: 'Save', style_class: 'ksp-save button'});
        const doSave = () => {
            const name = entry.get_text().trim();
            if (!name)
                return;
            s.saveAs(name);
            this.menu.close();
        };
        entry.clutter_text.connect('activate', doSave);
        go.connect('clicked', doSave);
        row.add_child(entry);
        row.add_child(go);
        this.menu.addMenuItem(row);
        this._entry = entry;

        if (s.active) {
            this.menu.addAction(`Update “${s.active}” with these windows`, () => s.saveAs(s.active));
            this.menu.addAction(`Leave “${s.active}” (bring every window back)`, () => s.leave());
            this.menu.addAction(`Delete “${s.active}”`, () => s.remove(s.active));
        }
    }

    focusEntry() {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
            this._entry?.grab_key_focus();
            return GLib.SOURCE_REMOVE;
        });
    }
});

export class Spaces {
    constructor(settings) {
        this._s = settings;
        this._data = load();
        this._pending = [];             // [{appId, entry, until}] windows we're waiting for
        this._tucked = [];              // windows minimised by the last open (brought back by "Leave")
        this._chip = new Chip(this);
        Main.panel.addToStatusArea('kuro-spaces', this._chip, 2, 'right');
        global.display.connectObject('window-created', (_d, w) => this._placeNew(w), this);
    }

    get list() {
        return this._data.spaces;
    }

    get active() {
        return this._data.active;
    }

    toggleMenu() {
        this._chip.menu.toggle();
        if (this._chip.menu.isOpen && !this.list.length)
            this._chip.focusEntry();
    }

    _osd(text, icon = 'view-grid-symbolic') {
        try {
            Main.osdWindowManager.showAll(Gio.ThemedIcon.new(icon), text, null, null);
        } catch (e) {
            Main.notify('Kuro Spaces', text);
        }
    }

    capture() {
        const ws = global.workspace_manager;
        // only what's on screen belongs to the setup; minimised windows get tucked away when it opens
        return wantedWindows().filter(w => !w.minimized).map(w => {
            const r = w.get_frame_rect();
            return {
                app: appIdOf(w), cls: w.get_wm_class() ?? '', title: w.get_title() ?? '',
                x: r.x, y: r.y, w: r.width, h: r.height, max: maximized(w), full: w.is_fullscreen(),
                ws: w.get_workspace()?.index() ?? ws.get_active_workspace_index(), mon: w.get_monitor(),
                min: w.minimized,
            };
        }).filter(e => e.app);
    }

    saveAs(name) {
        const windows = this.capture();
        const i = this.list.findIndex(sp => sp.name === name);
        const sp = {name, windows, saved: Date.now()};
        if (i >= 0)
            this.list[i] = sp;
        else
            this.list.push(sp);
        this._data.active = name;
        save(this._data);
        this._chip.sync();
        this._osd(`Saved “${name}” · ${windows.length} window${windows.length === 1 ? '' : 's'}`, 'document-save-symbolic');
    }

    remove(name) {
        this._data.spaces = this.list.filter(sp => sp.name !== name);
        if (this._data.active === name)
            this._data.active = null;
        save(this._data);
        this._chip.sync();
    }

    leave() {
        for (const w of this._tucked)
            if (w.get_compositor_private())
                w.unminimize();
        this._tucked = [];
        this._data.active = null;
        save(this._data);
        this._chip.sync();
    }

    cycle(dir) {
        if (!this.list.length) {
            this._osd('No Spaces yet — Super+Alt+Space to save one');
            return;
        }
        const i = this.list.findIndex(sp => sp.name === this.active);
        const next = this.list[((i < 0 ? (dir > 0 ? -1 : 0) : i) + dir + this.list.length) % this.list.length];
        this.open(next.name);
    }

    open(name) {
        const sp = this.list.find(s => s.name === name);
        if (!sp)
            return;
        const wm = global.workspace_manager;
        const used = new Set();
        const live = wantedWindows();
        const placed = [];
        const missing = [];
        // 1. match saved windows to running ones: same app, best title match first
        for (const e of sp.windows) {
            const cands = live.filter(w => !used.has(w) && appIdOf(w) === e.app);
            const win = cands.find(w => w.get_title() === e.title) ?? cands[0];
            if (win) {
                used.add(win);
                placed.push([win, e]);
            } else {
                missing.push(e);
            }
        }
        // 2. tuck away everything else (minimise, never close)
        this._tucked = [];
        for (const w of live)
            if (!used.has(w) && !w.minimized) {
                w.minimize();
                this._tucked.push(w);
            }
        // 3. put the matched windows in place
        for (const [w, e] of placed)
            this._place(w, e);
        // 4. start what isn't running; its windows are placed as they appear
        const byApp = {};
        for (const e of missing)
            (byApp[e.app] ??= []).push(e);
        for (const [appId, entries] of Object.entries(byApp)) {
            const app = Shell.AppSystem.get_default().lookup_app(appId);
            if (!app)
                continue;
            const until = GLib.get_monotonic_time() + PLACE_FOR_S * 1e6;
            for (const e of entries)
                this._pending.push({appId, entry: e, until});
            const ws = Math.min(entries[0].ws, wm.get_n_workspaces() - 1);
            try {
                if (app.get_n_windows() > 0 && app.can_open_new_window())
                    for (let k = 0; k < entries.length; k++)
                        app.open_new_window(ws);
                else
                    app.launch(0, ws, Shell.AppLaunchGpu.APP_PREF);
            } catch (err) {
                console.error(`Kuro Spaces: couldn't start ${appId}: ${err.message}`);
            }
        }
        this._data.active = name;
        save(this._data);
        this._chip.sync();
        const first = sp.windows.find(e => !e.min);
        if (first && first.ws < wm.get_n_workspaces())
            wm.get_workspace_by_index(first.ws)?.activate(global.get_current_time());
        this._osd(`${name}${missing.length ? ` · starting ${Object.keys(byApp).length} app${Object.keys(byApp).length === 1 ? '' : 's'}` : ''}`);
    }

    _place(w, e) {
        const wm = global.workspace_manager;
        while (e.ws >= wm.get_n_workspaces() && wm.get_n_workspaces() < 12)
            wm.append_new_workspace(false, global.get_current_time());
        const ws = wm.get_workspace_by_index(Math.min(e.ws, wm.get_n_workspaces() - 1));
        if (w.minimized && !e.min)
            w.unminimize();
        if (ws && w.get_workspace() !== ws)
            w.change_workspace(ws);
        if (e.mon >= 0 && e.mon < global.display.get_n_monitors() && w.get_monitor() !== e.mon)
            w.move_to_monitor(e.mon);
        if (w.is_fullscreen() && !e.full)
            w.unmake_fullscreen();
        if (e.max) {
            if (!maximized(w))
                setMax(w, true);
        } else {
            if (maximized(w))
                setMax(w, false);
            if (w.allows_move() && w.allows_resize())
                w.move_resize_frame(true, e.x, e.y, e.w, e.h);
        }
        if (e.full && !w.is_fullscreen())
            w.make_fullscreen();
        if (e.min && !w.minimized)
            w.minimize();
    }

    _placeNew(w) {
        const now = GLib.get_monotonic_time();
        this._pending = this._pending.filter(p => p.until > now);
        if (!this._pending.length)
            return;
        // the app id is only known once the window is tracked — look on its first frame
        const actor = w.get_compositor_private();
        const go = () => {
            const appId = appIdOf(w);
            const i = this._pending.findIndex(p => p.appId === appId);
            if (i < 0)
                return;
            const [p] = this._pending.splice(i, 1);
            this._place(w, p.entry);
        };
        if (actor)
            actor.connectObject('first-frame', () => {
                actor.disconnectObject(this);
                go();
            }, this);
        else
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                go();
                return GLib.SOURCE_REMOVE;
            });
    }

    destroy() {
        global.display.disconnectObject(this);
        for (const a of global.get_window_actors())
            a.disconnectObject(this);
        this._chip?.destroy();
        this._chip = null;
    }
}
