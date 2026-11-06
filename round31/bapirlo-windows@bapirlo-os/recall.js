// Kuro Windows · Kuro Recall — a private timeline of what you had open (GNOME Shell 50/51).
//   Records, on THIS PC only, each stretch of time you spend in one window: app + window title, start, end.
//   ~/.local/share/bapirlo/recall/YYYY-MM-DD.jsonl  (folder 700, files 600; kept recall-days days)
//   Never recorded: idle time (3 min without input), the lock screen, apps in recall-exclude (password
//   managers by default), private / incognito windows, the Recall window itself, anything while paused.
//   Search: type in the overview / ArcMenu / Kuro Search — matching windows from your past show up
//   ("Lab 3 report — LibreOffice · yesterday 14:10 · 25 min"); "recall tuesday" opens that day.
//   The timeline window + CLI: ~/bapirlo-os/apps/recall/kuro-recall, ~/bapirlo-os/bin/kuro-recall
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'bapirlo', 'recall']);
const VIEWER = GLib.build_filenamev([GLib.get_home_dir(), 'bapirlo-os', 'apps', 'recall', 'kuro-recall']);
const IDLE_MS = 3 * 60 * 1000;
const MIN_S = 5;                 // shorter stretches (Alt+Tab passing through) are dropped
const SPLIT_S = 5 * 60;          // long stretches are written every 5 min, so a crash loses little
const TITLE_SETTLE_MS = 2500;    // a title must hold this long before it starts a new stretch
const PRIVATE = /\b(incognito|private browsing|inprivate)\b|\(private\)|— private\b/i;
const SELF = new Set(['os.bapirlo.Recall.desktop']);
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const nowS = () => Math.floor(GLib.get_real_time() / 1e6);
const dayOf = s => GLib.DateTime.new_from_unix_local(s).format('%Y-%m-%d');
const hm = s => GLib.DateTime.new_from_unix_local(s).format('%H:%M');

function mins(s) {
    const m = Math.round(s / 60);
    if (m < 1)
        return '<1 min';
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

function niceDay(s) {
    const d = GLib.DateTime.new_from_unix_local(s);
    const today = GLib.DateTime.new_now_local();
    const diff = Math.round((today.add_hours(-today.get_hour()).add_minutes(-today.get_minute()).to_unix() -
        d.add_hours(-d.get_hour()).add_minutes(-d.get_minute()).to_unix()) / 86400);
    if (diff <= 0)
        return 'today';
    if (diff === 1)
        return 'yesterday';
    if (diff < 7)
        return d.format('%A');
    return d.format('%a %e %b').replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------------------------------------------
class Recorder {
    constructor(settings) {
        this._s = settings;
        this._seg = null;          // {s, app, n, t}
        this._win = null;
        this._idle = false;
        this._chain = Promise.resolve();
        this._rows = null;         // search index (loaded on first search)
        GLib.mkdir_with_parents(DIR, 0o700);
        this._prune();

        global.display.connectObject('notify::focus-window', () => this._restart(), this);
        Main.sessionMode.connectObject('updated', () => this._restart(), this);
        this._s.connectObject('changed', (_s, k) => k.startsWith('recall') && this._restart(), this);

        this._mon = global.backend.get_core_idle_monitor();
        this._idleId = this._mon.add_idle_watch(IDLE_MS, () => {
            this._idle = true;
            this._close(nowS() - IDLE_MS / 1000);
            this._activeId = this._mon.add_user_active_watch(() => {
                this._activeId = 0;
                this._idle = false;
                this._restart();
            });
        });
        this._tick = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 60, () => {
            if (this._seg && nowS() - this._seg.s >= SPLIT_S)
                this._restart(true);
            return GLib.SOURCE_CONTINUE;
        });
        // the CLI / window can delete days → drop the search index
        this._dirMon = Gio.File.new_for_path(DIR).monitor_directory(Gio.FileMonitorFlags.NONE, null);
        this._dirMon.connect('changed', (_m, _f, _o, ev) => {
            if (ev === Gio.FileMonitorEvent.DELETED)
                this._rows = null;
        });
        this._restart();
    }

    destroy() {
        this._close(nowS());
        this._watchTitle(null);
        global.display.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        this._s.disconnectObject(this);
        if (this._idleId)
            this._mon.remove_watch(this._idleId);
        if (this._activeId)
            this._mon.remove_watch(this._activeId);
        GLib.source_remove(this._tick);
        this._dirMon.cancel();
    }

    get current() {
        return this._seg;
    }

    _recording() {
        return this._s.get_boolean('recall-enabled') && !this._s.get_boolean('recall-paused') &&
            !this._idle && !Main.sessionMode.isLocked && Main.sessionMode.currentMode !== 'unlock-dialog';
    }

    // what to record for a window, or null if it must not be
    _describe(w) {
        if (!w || w.is_skip_taskbar() || ![Meta.WindowType.NORMAL, Meta.WindowType.DIALOG].includes(w.window_type))
            return null;
        const app = Shell.WindowTracker.get_default().get_window_app(w);
        const id = app?.get_id() ?? `${w.get_wm_class() ?? 'unknown'}`;
        if (SELF.has(id) || this._s.get_strv('recall-exclude').includes(id))
            return null;
        const title = (w.get_title() ?? '').trim();
        if (PRIVATE.test(title))
            return null;
        return {app: id, n: app?.get_name() ?? w.get_wm_class() ?? 'Window', t: title.slice(0, 300)};
    }

    _restart(force = false) {
        const w = global.display.focus_window;
        const d = this._recording() ? this._describe(w) : null;
        if (!force && d && this._seg && d.app === this._seg.app && d.t === this._seg.t)
            return;
        const t = nowS();
        this._close(t);
        this._watchTitle(this._recording() ? w : null);
        if (d)
            this._seg = {s: t, ...d};
    }

    _watchTitle(w) {
        if (this._win === w)
            return;
        this._win?.disconnectObject(this);
        if (this._titleId) {
            GLib.source_remove(this._titleId);
            this._titleId = 0;
        }
        this._win = w;
        w?.connectObject('notify::title', () => {
            if (this._titleId)
                GLib.source_remove(this._titleId);
            this._titleId = GLib.timeout_add(GLib.PRIORITY_LOW, TITLE_SETTLE_MS, () => {
                this._titleId = 0;
                this._restart();
                return GLib.SOURCE_REMOVE;
            });
        }, 'unmanaging', () => this._restart(), this);
    }

    _close(end) {
        const seg = this._seg;
        this._seg = null;
        if (!seg || end - seg.s < MIN_S)
            return;
        // a stretch over midnight goes into both days
        let s = seg.s;
        while (s < end) {
            const d = GLib.DateTime.new_from_unix_local(s);
            const midnight = d.add_days(1).add_hours(-d.get_hour()).add_minutes(-d.get_minute())
                .add_seconds(-d.get_seconds()).to_unix();
            const e = Math.min(end, Math.floor(midnight));
            if (e - s >= 1)
                this._write({s, e, app: seg.app, n: seg.n, t: seg.t});
            s = e;
        }
    }

    _write(row) {
        this._rows?.push(row);
        const path = GLib.build_filenamev([DIR, `${dayOf(row.s)}.jsonl`]);
        const bytes = new GLib.Bytes(new TextEncoder().encode(`${JSON.stringify(row)}\n`));
        this._chain = this._chain.then(() => new Promise(resolve => {
            const f = Gio.File.new_for_path(path);
            f.append_to_async(Gio.FileCreateFlags.PRIVATE, GLib.PRIORITY_LOW, null, (_f, res) => {
                let out;
                try {
                    out = f.append_to_finish(res);
                } catch (e) {
                    console.warn(`Kuro Recall: ${e.message}`);
                    resolve();
                    return;
                }
                out.write_bytes_async(bytes, GLib.PRIORITY_LOW, null, (_o, r) => {
                    try {
                        out.write_bytes_finish(r);
                    } catch (e) {
                        console.warn(`Kuro Recall: ${e.message}`);
                    }
                    out.close_async(GLib.PRIORITY_LOW, null, () => resolve());
                });
            });
        }));
    }

    _prune() {
        const keep = this._s.get_int('recall-days');
        const cutoff = GLib.DateTime.new_now_local().add_days(-keep).format('%Y-%m-%d');
        try {
            const en = Gio.File.new_for_path(DIR).enumerate_children('standard::name', 0, null);
            let info;
            while ((info = en.next_file(null))) {
                const n = info.get_name();
                const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(n);
                if (m && m[1] < cutoff)
                    GLib.unlink(GLib.build_filenamev([DIR, n]));
            }
        } catch (e) {
            console.warn(`Kuro Recall prune: ${e.message}`);
        }
    }

    // every recorded stretch (all kept days), loaded once and then kept up to date in memory
    rows() {
        if (this._rows)
            return this._rows;
        const rows = [];
        try {
            const en = Gio.File.new_for_path(DIR).enumerate_children('standard::name', 0, null);
            let info;
            const dec = new TextDecoder();
            while ((info = en.next_file(null))) {
                if (!info.get_name().endsWith('.jsonl'))
                    continue;
                const [ok, data] = GLib.file_get_contents(GLib.build_filenamev([DIR, info.get_name()]));
                if (!ok)
                    continue;
                for (const line of dec.decode(data).split('\n')) {
                    try {
                        const r = JSON.parse(line);
                        if (r.e > r.s)
                            rows.push(r);
                    } catch {}
                }
            }
        } catch {}
        this._rows = rows;
        return rows;
    }
}

// ---------------------------------------------------------------------------------------------------
// 'recall tuesday', 'yesterday 3pm', 'recall today' → {day start (unix), when (unix|null), label}
function parseWhen(words) {
    const today = GLib.DateTime.new_now_local();
    let d = today.add_hours(-today.get_hour()).add_minutes(-today.get_minute()).add_seconds(-today.get_seconds());
    let found = false, hour = null, minute = 0;
    const rest = [];
    for (const w of words) {
        const wd = WEEKDAYS.findIndex(n => n.startsWith(w) && w.length >= 3);
        let m;
        if (w === 'today') {
            found = true;
        } else if (w === 'yesterday') {
            d = d.add_days(-1);
            found = true;
        } else if (wd >= 0) {
            const back = ((today.get_day_of_week() % 7) - wd + 7) % 7 || 7;
            d = d.add_days(-back);
            found = true;
        } else if ((m = /^(\d{1,2})(?::(\d{2}))?(am|pm)$/.exec(w)) || (m = /^(\d{1,2}):(\d{2})()$/.exec(w))) {
            hour = Number(m[1]) % 24;
            minute = Number(m[2] ?? 0);
            if (m[3] === 'pm' && hour < 12)
                hour += 12;
            if (m[3] === 'am' && hour === 12)
                hour = 0;
            found = true;
        } else if (['morning', 'afternoon', 'evening', 'night', 'lunch'].includes(w)) {
            hour = {morning: 10, lunch: 13, afternoon: 15, evening: 19, night: 22}[w];
            found = true;
        } else if (!['at', 'on', 'last', 'what', 'was', 'i', 'doing', 'did', 'in'].includes(w)) {
            rest.push(w);
        }
    }
    if (!found)
        return {rest};
    const start = d.to_unix();
    return {start, when: hour === null ? null : start + hour * 3600 + minute * 60, rest};
}

export class RecallProvider {
    constructor(recorder, settings) {
        this.id = 'kuro-recall';
        this.isRemoteProvider = false;
        this.canLaunchSearch = false;
        this.appInfo = GioUnix.DesktopAppInfo.new('os.bapirlo.Recall.desktop');
        this._rec = recorder;
        this._s = settings;
        this._results = new Map();
    }

    _search(terms) {
        this._results.clear();
        if (!this._s.get_boolean('recall-search') || !this._s.get_boolean('recall-enabled'))
            return [];
        let words = terms.join(' ').toLowerCase().split(/\s+/).filter(Boolean);
        const explicit = words[0] === 'recall' || words[0] === 'history';
        if (explicit)
            words = words.slice(1);
        const text = words.join(' ');
        if (!explicit && text.length < 3)
            return [];
        const rows = this._rec.rows();

        const when = parseWhen(words);
        if (when.start !== undefined && (explicit || !when.rest.length)) {
            const end = when.start + 86400;
            const day = rows.filter(r => r.s >= when.start && r.s < end);
            const tot = day.reduce((a, r) => a + r.e - r.s, 0);
            if (when.when !== null) {
                let best = null, dist = Infinity;
                for (const r of day) {
                    const dd = r.s <= when.when && when.when <= r.e ? 0 : Math.min(Math.abs(r.s - when.when), Math.abs(r.e - when.when));
                    if (dd < dist) {
                        dist = dd;
                        best = r;
                    }
                }
                if (best)
                    this._results.set(`at:${when.when}`, {name: best.t || best.n,
                        description: `${best.n} · ${niceDay(best.s)} ${hm(best.s)}–${hm(best.e)}${dist ? ' (nearest)' : ''}`,
                        app: best.app, args: ['--at', String(when.when)]});
            }
            this._results.set(`day:${when.start}`, {name: `${niceDay(when.start + 3600)[0].toUpperCase()}${niceDay(when.start + 3600).slice(1)} — open the timeline`,
                description: tot ? `${mins(tot)} active · ${new Set(day.map(r => r.app)).size} apps` : 'nothing recorded',
                icon: 'document-open-recent-symbolic', args: ['--day', dayOf(when.start + 3600)]});
            return [...this._results.keys()];
        }

        const q = (when.rest ?? words).filter(w => w.length > 1);
        if (!q.length)
            return explicit ? this._openAll() : [];
        const cur = this._rec.current;
        const hits = new Map();
        for (const r of rows) {
            if (cur && r.app === cur.app && r.t === cur.t)
                continue;                                    // what's open right now isn't a memory
            const hay = `${r.t} ${r.n}`.toLowerCase();
            if (!q.every(w => hay.includes(w)))
                continue;
            const k = `${r.app}\n${r.t}`;
            const h = hits.get(k) ?? {...r, secs: 0, last: 0};
            h.secs += r.e - r.s;
            h.last = Math.max(h.last, r.e);
            hits.set(k, h);
        }
        const list = [...hits.values()].sort((a, b) => b.last - a.last).slice(0, explicit ? 6 : 3);
        list.forEach((h, i) => this._results.set(`hit${i}:${h.last}`, {name: h.t || h.n,
            description: `${h.n} · ${niceDay(h.last)} ${hm(h.last)} · ${mins(h.secs)}`,
            app: h.app, args: ['--at', String(h.last - 1), '--search', q.join(' ')]}));
        if (explicit && !list.length)
            this._results.set('none', {name: `Nothing in Recall for “${q.join(' ')}”`, description: 'Open the timeline',
                icon: 'document-open-recent-symbolic', args: []});
        return [...this._results.keys()];
    }

    _openAll() {
        this._results.set('open', {name: 'Kuro Recall — your timeline', description: 'What you had open, day by day',
            icon: 'document-open-recent-symbolic', args: []});
        return ['open'];
    }

    getInitialResultSet(terms, _cancellable) {
        try {
            return Promise.resolve(this._search(terms));
        } catch (e) {
            console.warn(`Kuro Recall search: ${e.message}`);
            return Promise.resolve([]);
        }
    }

    getSubsearchResultSet(_previous, terms, cancellable) {
        return this.getInitialResultSet(terms, cancellable);
    }

    getResultMetas(ids, _cancellable) {
        const sys = Shell.AppSystem.get_default();
        return Promise.resolve(ids.filter(id => this._results.has(id)).map(id => {
            const r = this._results.get(id);
            return {id, name: r.name, description: r.description,
                createIcon: size => {
                    const app = r.app && sys.lookup_app(r.app);
                    return app ? app.create_icon_texture(Math.min(size ?? 16, 24))
                        : new St.Icon({icon_name: r.icon ?? 'document-open-recent-symbolic', icon_size: Math.min(size ?? 16, 16)});
                }};
        }));
    }

    filterResults(results, max) {
        return results.slice(0, Math.min(max, 6));
    }

    activateResult(id, _terms) {
        const r = this._results.get(id);
        if (r)
            openViewer(r.args);
    }
}

export function openViewer(args = []) {
    try {
        Gio.Subprocess.new([VIEWER, ...args], Gio.SubprocessFlags.NONE);
    } catch (e) {
        Main.notifyError('Kuro Recall', e.message);
    }
}

export {Recorder};
