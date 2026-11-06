// Kuro Displays — talks to Mutter, remembers each set of screens, reacts to plug, unplug and the lid.
// Applies with Mutter's TEMPORARY method: PERSISTENT would raise GNOME's "Keep these settings?" dialog on every bar
// move. So monitors.xml stays untouched (turning this extension off gives back GNOME's own layout) and the choices
// live in our state file, re-applied when a known set of screens appears.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as C from './core.js';

const BUS = 'org.gnome.Mutter.DisplayConfig';
const PATH = '/org/gnome/Mutter/DisplayConfig';
const STATE_FILE = GLib.build_filenamev([GLib.get_user_state_dir(), 'bapirlo', 'displays.json']);
const METHOD_TEMPORARY = 1;
const SETTLE_MS = 350;      // plugging in fires a burst of change signals
const OWN_CHANGE_MS = 2500; // a change this soon after our apply is ours, not someone else's

export class Manager {
    constructor({settings, onChange, onPlugged, onError}) {
        this._settings = settings;
        this._onChange = onChange;
        this._onPlugged = onPlugged;
        this._onError = onError;
        this.state = null;
        this.lid = false;
        this._lastSet = null;
        this._lastLid = false;
        this._appliedAt = 0;
        this._gen = 0;
        this._load();
    }

    start() {
        const bus = Gio.DBus.session;
        this._sub = bus.signal_subscribe(BUS, BUS, 'MonitorsChanged', PATH, null, 0, () => this._queue());
        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.DO_NOT_AUTO_START, null,
            'org.freedesktop.UPower', '/org/freedesktop/UPower', 'org.freedesktop.UPower', null, (_o, res) => {
                try {
                    this._upower = Gio.DBusProxy.new_for_bus_finish(res);
                } catch {
                    return;     // no UPower: a desktop, nothing to close
                }
                if (this._stopped) {
                    this._upower = null;
                    return;
                }
                this._upowerId = this._upower.connect('g-properties-changed', () => {
                    if (this._readLid() !== this._lastLid)
                        this._queue();
                });
                this._queue();
            });
        this._queue();
    }

    stop() {
        this._stopped = true;
        Gio.DBus.session.signal_unsubscribe(this._sub);
        if (this._upowerId)
            this._upower.disconnect(this._upowerId);
        this._upower = null;
        if (this._settle)
            GLib.source_remove(this._settle);
        this._settle = 0;
    }

    _readLid() {
        return this._upower?.get_cached_property('LidIsClosed')?.unpack() ?? false;
    }

    _queue() {
        if (this._settle)
            GLib.source_remove(this._settle);
        this._settle = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            this._settle = 0;
            this._sync().catch(e => logError(e, 'kuro-displays'));
            return GLib.SOURCE_REMOVE;
        });
    }

    _load() {
        try {
            const [, bytes] = GLib.file_get_contents(STATE_FILE);
            this._profiles = JSON.parse(new TextDecoder().decode(bytes)).profiles ?? {};
        } catch {
            this._profiles = {};
        }
    }

    _save() {
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(STATE_FILE), 0o700);
            GLib.file_set_contents(`${STATE_FILE}.new`, JSON.stringify({profiles: this._profiles}, null, 1));
            GLib.rename(`${STATE_FILE}.new`, STATE_FILE);
        } catch (e) {
            logError(e, 'kuro-displays: save');
        }
    }

    _fetch() {
        return new Promise((resolve, reject) => {
            Gio.DBus.session.call(BUS, PATH, BUS, 'GetCurrentState', null, null, 0, 5000, null, (bus, res) => {
                try {
                    resolve(C.parseState(bus.call_finish(res).recursiveUnpack()));
                } catch (e) {
                    reject(e);
                }
            });
        });
    }

    async _apply(config, state) {
        const logical = config.map(l => [l.x, l.y, l.scale, l.transform, l.primary,
            l.monitors.map(m => [m.connector, m.modeId, {}])]);
        const args = new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})', [state.serial, METHOD_TEMPORARY, logical,
            {'layout-mode': new GLib.Variant('u', state.layoutMode)}]);
        this._appliedAt = GLib.get_monotonic_time() / 1000;
        await new Promise((resolve, reject) => {
            Gio.DBus.session.call(BUS, PATH, BUS, 'ApplyMonitorsConfig', args, null, 0, 15000, null, (bus, res) => {
                try {
                    bus.call_finish(res);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
        });
    }

    get hasExternal() {
        return !!this.state && C.externals(this.state).length > 0;
    }

    get profile() {
        return this.state ? this._profiles[C.profileKey(this.state)] ?? null : null;
    }

    async _sync() {
        const gen = ++this._gen;
        const state = await this._fetch();
        if (gen !== this._gen || this._stopped)
            return;
        this.state = state;
        this.lid = this._readLid();

        const set = C.profileKey(state);
        const firstLook = this._lastSet === null;
        const setChanged = set !== this._lastSet;
        const lidChanged = this.lid !== this._lastLid;
        this._lastSet = set;
        this._lastLid = this.lid;

        if (set === '') {       // laptop alone: GNOME's own layout, nothing of ours to apply
            this._onChange(state);
            return;
        }

        let isNew = false;
        let profile = this._profiles[set];
        if (!profile) {
            isNew = true;
            profile = C.newProfile(state, this._settings.get_boolean('bars-to-new-screen'));
            C.capture(state, profile);
            this._profiles[set] = profile;
            this._save();
        }

        if (setChanged || lidChanged) {
            await this._reach(state, profile);
            if (setChanged && !firstLook)
                this._onPlugged(state, isNew);
            else if (isNew)     // already plugged in at login, but never seen
                this._onPlugged(state, true);
        } else if (!this.lid && !this._ownRecent()) {
            this._notice(state, profile);
        }
        this._onChange(this.state);
    }

    _ownRecent() {
        return GLib.get_monotonic_time() / 1000 - this._appliedAt < OWN_CHANGE_MS;
    }

    // a layout we didn't set (GNOME Settings, say): take it as the new choice rather than fight it
    _notice(state, profile) {
        let want;
        try {
            want = C.buildConfig(state, profile, this.lid);
        } catch {
            want = null;
        }
        if (want && C.matches(state, want))
            return;
        C.adopt(state, profile);
        this._save();
    }

    async _reach(state, profile) {
        let config;
        try {
            config = C.buildConfig(state, profile, this.lid);
        } catch (e) {
            this._onError(e.message);
            return;
        }
        if (C.matches(state, config))
            return;
        try {
            await this._apply(config, state);
        } catch (e) {
            logError(e, 'kuro-displays: apply');
            this._onError(cleanError(e));
        }
    }

    // change the current profile and show it; a throw leaves everything as it was
    async change(edit) {
        const state = await this._fetch();
        this.state = state;
        const key = C.profileKey(state);
        if (key === '')
            throw new Error('No external screen is connected');
        const profile = this._profiles[key] ??= C.newProfile(state, this._settings.get_boolean('bars-to-new-screen'));
        const before = JSON.stringify(profile);
        if (profile.mode !== 'mirror' && !this.lid)
            C.capture(state, profile);
        edit(profile);
        try {
            const config = C.buildConfig(state, profile, this.lid);
            if (!C.matches(state, config)) {
                await this._apply(config, state);
                this.state = await this._fetch();
            }
        } catch (e) {
            this._profiles[key] = JSON.parse(before);
            throw new Error(cleanError(e));
        }
        this._save();
        this._onChange(this.state);
        return before;
    }

    // back to an earlier JSON.stringify(profile), for the "Keep this?" countdown
    async restoreProfile(json) {
        await this.change(p => {
            const old = JSON.parse(json);
            for (const k of Object.keys(p))
                delete p[k];
            Object.assign(p, old);
        });
    }

    // Save a tweak that doesn't touch Mutter (dimming)
    tweak(key, fields) {
        const profile = this.profile;
        if (!profile)
            return;
        Object.assign((profile.mons ??= {})[key] ??= {}, fields);
        this._save();
    }
}

function cleanError(e) {
    return String(e.message ?? e).replace(/^GDBus\.Error:[^ ]* ?/, '');
}
