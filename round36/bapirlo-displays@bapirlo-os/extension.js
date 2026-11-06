// Kuro Displays — the easy way to run a portable or external monitor (GNOME Shell 50/51).
// Plug it in: the top bar and dock move to it and the toast offers options. Super+P (also the laptop's display key)
// replaces GNOME's switcher with the picker. Super+Shift+B sends the bars to the screen the pointer is on.
// Every set of screens is remembered in ~/.local/state/bapirlo/displays.json. CLI: kuro-displays.
// Off switch: gnome-extensions disable bapirlo-displays@bapirlo-os (gives back GNOME's own switcher and layout).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import * as C from './core.js';
import {Manager} from './manager.js';
import {Picker, Toast, shortName} from './ui.js';

const IFACE = `<node><interface name="os.bapirlo.Displays">
  <method name="Open"/>
  <method name="Status"><arg type="s" direction="out"/></method>
  <method name="Run"><arg type="s" direction="in" name="command"/><arg type="s" direction="in" name="value"/></method>
</interface></node>`;
const KEEP_SECONDS = 15;
const MODE_WORD = {main: 'one screen', extend: 'Extend', mirror: 'Mirror', external: 'external only'};

export default class KuroDisplaysExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this.manager = new Manager({
            settings: this._settings,
            onChange: () => this._changed(),
            onPlugged: (state, isNew) => this._plugged(state, isNew),
            onError: msg => this._toast.show(`Couldn't set up the screen: ${msg}`),
        });
        this._toast = new Toast();
        this._picker = new Picker(this);
        this._dims = new Map();
        this._noUnredirect = false;

        this._chip = new PanelMenu.Button(0.5, 'Kuro Displays', true);
        this._chip.add_child(new St.Icon({icon_name: 'video-display-symbolic', style_class: 'system-status-icon'}));
        this._chip.connect('button-press-event', () => {
            this._picker.toggle();
            return Clutter.EVENT_STOP;
        });
        this._chip.visible = false;
        Main.panel.addToStatusArea('kuro-displays', this._chip, 0, 'right');

        // Super+P and the laptop's display key are GNOME's 'switch-monitor' binding
        Main.wm.setCustomKeybindingHandler('switch-monitor',
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._picker.toggle());
        Main.wm.addKeybinding('bars-here', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._barsHere());

        Main.layoutManager.connectObject('monitors-changed', () => this._syncDims(), this);

        this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE, this._dbusImpl());
        this._dbus.export(Gio.DBus.session, '/os/bapirlo/Displays');

        this.manager.start();
    }

    disable() {
        this._dbus.unexport();
        this._dbus = null;
        this.manager.stop();
        this.manager = null;
        Main.layoutManager.disconnectObject(this);
        Main.wm.removeKeybinding('bars-here');
        Main.wm.setCustomKeybindingHandler('switch-monitor',
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, Main.wm._startSwitcher.bind(Main.wm));
        this._picker.close();
        this._picker = null;
        this._toast.hide();
        this._toast = null;
        for (const a of this._dims.values())
            a.destroy();
        this._dims.clear();
        this._setUnredirect(false);
        this._chip.destroy();
        this._chip = null;
        this._settings = null;
    }

    _changed() {
        const has = this.manager.hasExternal;
        this._chip.visible = has;
        this._syncDims();
        this._picker.render();
    }

    _plugged(state, isNew) {
        const exts = C.externals(state);
        if (!exts.length) {
            this._toast.show('Screen unplugged. Bars are back on the laptop.', {seconds: 3});
            return;
        }
        const profile = this.manager.profile;
        const name = shortName(exts[0]);
        const barsMon = state.monitors.find(m => m.key === profile?.barsOn);
        const where = barsMon ? `bars on ${shortName(barsMon)}` : '';
        const text = isNew
            ? `${name} connected: ${where}`
            : `${name}: ${MODE_WORD[profile?.mode] ?? ''}, ${where}`;
        this._toast.show(text, {buttons: [['Options', () => this._picker.open()]], seconds: 8});
    }

    // ---- actions (from the picker, the keys, the CLI). All throw-free: failures land in a toast.
    async setMode(mode) {
        const risky = mode === 'external';
        await this._do(p => {
            p.mode = mode;
        }, risky);
    }

    async setBars(key) {
        await this._do(p => {
            p.barsOn = key;
        }, false);
    }

    async setOption(key, fields, risky = false) {
        const external = this.manager.profile?.mode === 'external';
        await this._do(p => {
            Object.assign((p.mons ??= {})[key] ??= {}, fields);
        }, risky || external);
    }

    setDim(key, value) {
        this.manager.tweak(key, {dim: value});
        this._syncDims();
    }

    // risky = could leave nothing readable on any screen, so it undoes itself unless kept
    async _do(edit, risky) {
        try {
            const before = await this.manager.change(edit);
            if (risky) {
                this._picker.close();
                this._toast.show('', {
                    seconds: KEEP_SECONDS,
                    tick: left => `Can you see this? Going back in ${left} s`,
                    buttons: [['Keep', () => {}], ['Undo', () => this._undo(before)]],
                    onExpire: () => this._undo(before),
                });
            }
        } catch (e) {
            this._toast.show(`That didn't work: ${e.message}`);
        }
    }

    async _undo(json) {
        try {
            await this.manager.restoreProfile(json);
        } catch (e) {
            logError(e, 'kuro-displays: undo');
        }
    }

    _monitorAtPointer() {
        const state = this.manager.state;
        const lm = Main.layoutManager.monitors[global.display.get_current_monitor()];
        if (!state || !lm)
            return null;
        const l = state.logicals.find(o => o.x === lm.x && o.y === lm.y);
        return l ? state.monitors.find(m => l.connectors.includes(m.connector)) : null;
    }

    async _barsHere() {
        if (!this.manager.hasExternal)
            return;
        const mon = this._monitorAtPointer();
        if (!mon)
            return;
        await this.setBars(mon.key);
        this._toast.show(`Bars on ${shortName(mon)}`, {seconds: 2});
    }

    // Software dimming: portable screens rarely answer brightness commands and their buttons are fiddly
    _syncDims() {
        const state = this.manager?.state;
        const profile = this.manager?.profile;
        const want = new Map();
        for (const mon of state && profile ? C.externals(state) : []) {
            const dim = profile.mons?.[mon.key]?.dim ?? 0;
            const l = state.logicals.find(o => o.connectors.length === 1 && o.connectors[0] === mon.connector);
            const lm = l && Main.layoutManager.monitors.find(m => m.x === l.x && m.y === l.y);
            if (lm && dim > 0.005)
                want.set(mon.key, {lm, dim});
        }
        for (const [key, actor] of this._dims) {
            if (!want.has(key)) {
                actor.destroy();
                this._dims.delete(key);
            }
        }
        for (const [key, {lm, dim}] of want) {
            let a = this._dims.get(key);
            if (!a) {
                a = new St.Widget({style: 'background-color: black;', reactive: false});
                Main.uiGroup.add_child(a);
                this._dims.set(key, a);
            }
            a.set_position(lm.x, lm.y);
            a.set_size(lm.width, lm.height);
            a.opacity = Math.round(dim * 255);
            Main.uiGroup.set_child_above_sibling(a, null);
        }
        // a fullscreen game going straight to the screen would skip the overlay
        this._setUnredirect(this._dims.size > 0);
    }

    _setUnredirect(off) {
        if (off === this._noUnredirect)
            return;
        this._noUnredirect = off;
        if (off)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
    }

    _dbusImpl() {
        return {
            Open: () => this._picker.open(),
            Status: () => this._status(),
            RunAsync: async ([command, value], inv) => {
                try {
                    await this._run(command, value);
                    inv.return_value(null);
                } catch (e) {
                    inv.return_dbus_error('os.bapirlo.Displays.Error', e.message);
                }
            },
        };
    }

    _status() {
        const m = this.manager;
        const s = m.state;
        const prim = s?.logicals.find(l => l.primary);
        return JSON.stringify({
            external: m.hasExternal,
            mode: s ? C.effectiveMode(s, m.profile ?? {mode: 'extend'}, m.lid) : null,
            lidClosed: m.lid,
            barsOn: s?.monitors.find(o => prim?.connectors.includes(o.connector))?.name ?? null,
            screens: (s?.monitors ?? []).map(o => {
                const l = s.logicals.find(x => x.connectors.includes(o.connector));
                const md = o.modes.find(x => x.current);
                return {
                    name: shortName(o), connector: o.connector, on: !!l,
                    mode: md && `${md.w}x${md.h}@${Math.round(md.rate)}`,
                    x: l?.x, y: l?.y, scale: l?.scale, transform: l?.transform,
                };
            }),
        });
    }

    async _run(command, value) {
        const m = this.manager;
        if (!m.hasExternal)
            throw new Error('No external screen is connected');
        const ext = C.externals(m.state)[0];
        const main = C.mainMonitor(m.state);
        switch (command) {
        case 'mode':
            if (!['main', 'extend', 'mirror', 'external'].includes(value))
                throw new Error(`unknown mode ${value}`);
            return this.setMode(value);
        case 'bars':
            if (value === 'here')
                return this._barsHere();
            return this.setBars(value === 'laptop' || value === 'main' ? main.key : ext.key);
        case 'side':
            if (!C.SIDES.includes(value))
                throw new Error('side: left, right, above or below');
            return this.setOption(ext.key, {side: value});
        case 'rotate': {
            const t = {0: 0, 90: 1, 180: 2, 270: 3}[value];
            if (t === undefined)
                throw new Error('rotate: 0, 90, 180 or 270');
            return this.setOption(ext.key, {transform: t});
        }
        case 'scale':
            return this.setOption(ext.key, {scale: Number(value) / 100});
        case 'dim':
            return this.setDim(ext.key, Math.min(Math.max(Number(value) / 100, 0), 0.85));
        }
        throw new Error(`unknown command ${command}`);
    }
}
