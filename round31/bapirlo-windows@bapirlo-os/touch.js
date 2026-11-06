// Kuro touchpad gestures (round 33). GNOME keeps its 3-finger swipes (workspaces ← →, overview ↑ ↓); Kuro adds:
//   4-finger swipe ← / →      previous / next Kuro Space
//   4-finger swipe ↓ / ↑      show the desktop / bring the windows back
//   3+ finger pinch in        app grid
//   3+ finger spread          show the desktop
//   4-finger hold (rest all four fingers, lift)   Kuro Turbo
// Every gesture is a setting (touch-4-left … touch-hold-4) taking one of:
//   space-prev space-next desktop restore app-grid overview turbo media-play media-next media-prev none
// GNOME's own swipe tracker also reacts to 4 fingers; while this is on, it is told to leave 4+ fingers to us.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';

const SWIPE_MIN = 90;           // unaccelerated touchpad units before a swipe counts
const PINCH_IN = 0.72;
const PINCH_OUT = 1.38;
const HOLD_MIN_US = 120000;     // a hold shorter than this is a stray touch
const HOLD_MAX_US = 1500000;
const TURBO = GLib.build_filenamev([GLib.get_home_dir(), 'bapirlo-os', 'bin', 'kuro-turbo']);

const LABELS = {
    'space-prev': 'Previous Space', 'space-next': 'Next Space', 'desktop': 'Desktop', 'restore': 'Windows back',
    'app-grid': 'Apps', 'overview': 'Overview', 'turbo': null, 'media-play': 'Play / pause',
    'media-next': 'Next song', 'media-prev': 'Previous song',
};
const ICONS = {
    'space-prev': 'go-previous-symbolic', 'space-next': 'go-next-symbolic', 'desktop': 'user-desktop-symbolic',
    'restore': 'window-restore-symbolic', 'app-grid': 'view-app-grid-symbolic', 'overview': 'view-grid-symbolic',
    'media-play': 'media-playback-start-symbolic', 'media-next': 'media-skip-forward-symbolic',
    'media-prev': 'media-skip-backward-symbolic',
};

export class TouchGestures {
    constructor(settings, spaces) {
        this._s = settings;
        this._spaces = spaces;
        this._shown = [];               // windows minimised by "desktop"
        this._swipe = null;
        this._pinch = null;
        this._hold = 0;
        this._patchGnome();
        this._id = global.stage.connect('captured-event::touchpad', (_a, ev) => this._event(ev));
    }

    // GNOME's TouchpadSwipeGesture takes every swipe with >= 3 fingers; make it skip 4+ while we're on.
    _patchGnome() {
        const trackers = [Main.wm._workspaceAnimation?._swipeTracker, Main.overview._swipeTracker,
            Main.overview._overview?._controls?._appDisplay?._swipeTracker].filter(Boolean);
        const gesture = trackers.map(t => t._touchpadGesture).find(Boolean);
        if (!gesture)
            return;
        const proto = Object.getPrototypeOf(gesture);
        if (proto._kuroOrig)
            return;
        const orig = proto._handleEvent;
        proto._kuroOrig = orig;
        proto._handleEvent = function (actor, event) {
            if (globalThis.kuroTouchOn && event.type() === Clutter.EventType.TOUCHPAD_SWIPE &&
                event.get_touchpad_gesture_finger_count() >= 4)
                return Clutter.EVENT_PROPAGATE;
            return orig.call(this, actor, event);
        };
        this._proto = proto;
        globalThis.kuroTouchOn = true;
    }

    _event(ev) {
        if (!this._s.get_boolean('touch-enabled'))
            return Clutter.EVENT_PROPAGATE;
        if (Main.sessionMode.isLocked || Main.modalCount > 0 && !Main.overview.visible)
            return Clutter.EVENT_PROPAGATE;
        const type = ev.type();
        const fingers = ev.get_touchpad_gesture_finger_count?.() ?? 0;
        const phase = ev.get_gesture_phase?.();
        const P = Clutter.TouchpadGesturePhase;

        if (type === Clutter.EventType.TOUCHPAD_SWIPE && fingers >= 4) {
            if (phase === P.BEGIN) {
                this._swipe = {x: 0, y: 0};
            } else if (phase === P.UPDATE && this._swipe) {
                const [dx, dy] = ev.get_gesture_motion_delta_unaccelerated();
                this._swipe.x += dx;
                this._swipe.y += dy;
            } else if (phase === P.END && this._swipe) {
                const {x, y} = this._swipe;
                this._swipe = null;
                if (Math.max(Math.abs(x), Math.abs(y)) >= SWIPE_MIN) {
                    const dir = Math.abs(x) > Math.abs(y) ? (x < 0 ? 'left' : 'right') : (y < 0 ? 'up' : 'down');
                    this._run(this._s.get_string(`touch-4-${dir}`));
                }
            } else {
                this._swipe = null;
            }
            return Clutter.EVENT_STOP;
        }
        if (type === Clutter.EventType.TOUCHPAD_PINCH && fingers >= 3) {
            if (phase === P.BEGIN) {
                this._pinch = 1;
            } else if (phase === P.UPDATE && this._pinch) {
                this._pinch = ev.get_gesture_pinch_scale();
            } else if (phase === P.END && this._pinch) {
                const sc = this._pinch;
                this._pinch = null;
                if (sc <= PINCH_IN)
                    this._run(this._s.get_string('touch-pinch-in'));
                else if (sc >= PINCH_OUT)
                    this._run(this._s.get_string('touch-pinch-out'));
            } else {
                this._pinch = null;
            }
            return Clutter.EVENT_STOP;
        }
        if (type === Clutter.EventType.TOUCHPAD_HOLD && fingers === 4) {
            const now = GLib.get_monotonic_time();
            if (phase === P.BEGIN) {
                this._hold = now;
            } else if (phase === P.END && this._hold) {
                const dt = now - this._hold;
                this._hold = 0;
                if (dt >= HOLD_MIN_US && dt <= HOLD_MAX_US)
                    this._run(this._s.get_string('touch-hold-4'));
            } else {
                this._hold = 0;            // CANCEL: the fingers started moving — it's a swipe
            }
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    run(action) {
        this._run(action);
    }

    _run(action) {
        switch (action) {
        case 'space-prev': this._spaces?.cycle(-1); return;
        case 'space-next': this._spaces?.cycle(1); return;
        case 'desktop': this._desktop(); break;
        case 'restore': this._restore(); break;
        case 'app-grid':
            if (Main.overview.visible)
                Main.overview.hide();
            else
                Main.overview.showApps();
            return;
        case 'overview': Main.overview.toggle(); return;
        case 'turbo': Util.spawn([TURBO, 'toggle']); return;
        case 'media-play': Util.spawn(['playerctl', 'play-pause']); break;
        case 'media-next': Util.spawn(['playerctl', 'next']); break;
        case 'media-prev': Util.spawn(['playerctl', 'previous']); break;
        default: return;
        }
        if (LABELS[action])
            this._osd(LABELS[action], ICONS[action]);
    }

    _osd(text, icon) {
        try {
            Main.osdWindowManager.showAll(Gio.ThemedIcon.new(icon ?? 'input-touchpad-symbolic'), text, null, null);
        } catch (e) {
            // no OSD — the action itself is the feedback
        }
    }

    _desktop() {
        // a second "desktop" with nothing new to hide brings them back (like the dock's show-desktop)
        const ws = global.workspace_manager.get_active_workspace();
        const wins = ws.list_windows().filter(w => !w.minimized && w.get_window_type() === Meta.WindowType.NORMAL &&
            !w.skip_taskbar && !w.is_above());
        if (!wins.length && this._shown.length) {
            this._restore();
            return;
        }
        for (const w of wins)
            w.minimize();
        this._shown = wins;
    }

    _restore() {
        for (const w of this._shown.reverse())
            if (w.get_compositor_private())
                w.unminimize();
        this._shown[0]?.activate?.(global.get_current_time());
        this._shown = [];
    }

    destroy() {
        if (this._id)
            global.stage.disconnect(this._id);
        this._id = 0;
        if (this._proto?._kuroOrig) {
            this._proto._handleEvent = this._proto._kuroOrig;
            delete this._proto._kuroOrig;
        }
        globalThis.kuroTouchOn = false;
    }
}
