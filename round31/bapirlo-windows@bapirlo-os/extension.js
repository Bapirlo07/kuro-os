// Kuro Windows (round 31) — GNOME Shell 50/51.
//   · Window Tabs (tabs.js): windows share one frame as tabs — drag one onto another's top edge, or Super+Alt+J
//   · Kuro Recall (recall.js): a private, local timeline of what you had open; its matches show up in the
//     overview / Kuro Search ("recall tuesday", or any words from a window title); Super+Alt+H opens it
//   · Kuro Spaces (spaces.js, round 33): saved window setups — top-bar chip, Super+Alt+Space, 4-finger ← →
//   · Kuro Switcher (switcher.js, round 34): Super+Tab = live window previews with animation (switcher-* keys)
//   · Kuro Privacy Screen (privacy.js, round 35): Super+Ctrl+P frosted glass (Spotlight / Focus / Hide all),
//     Super+Ctrl+Shift+P next look; sensitive apps / banking tabs are frosted on their own
//   · Touchpad gestures (touch.js, round 33): 4-finger swipes, 3+ finger pinch, 4-finger hold (touch-* keys)
// Off switches: gsettings keys tabs-enabled / recall-enabled / recall-paused, or
//   gnome-extensions disable bapirlo-windows@bapirlo-os
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {WindowTabs} from './tabs.js';
import {Recorder, RecallProvider, openViewer} from './recall.js';
import {Spaces} from './spaces.js';
import {TouchGestures} from './touch.js';
import {KuroSwitcher} from './switcher.js';
import {PrivacyScreen} from './privacy.js';

export default class KuroWindowsExtension extends Extension {
    enable() {
        this._s = this.getSettings();
        this._syncTabs();
        this._s.connectObject('changed::tabs-enabled', () => this._syncTabs(), this);

        this._rec = new Recorder(this._s);
        this._provider = new RecallProvider(this._rec, this._s);
        if (this._provider.appInfo)
            Main.overview.searchController.addProvider(this._provider);
        else
            this._provider = null;
        Main.wm.addKeybinding('recall-open', this._s, Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => openViewer([]));
        // Spaces + touchpad gestures live in the user session only (not on the lock screen)
        this._modeChanged();
        Main.sessionMode.connectObject('updated', () => this._modeChanged(), this);
        globalThis.kuroWindows = {tabs: () => this._tabs, recall: this._rec, spaces: () => this._spaces,
            touch: () => this._touch, privacy: () => this._privacy};
    }

    _modeChanged() {
        const user = !Main.sessionMode.isLocked && Main.sessionMode.currentMode !== 'unlock-dialog';
        if (user && !this._spaces) {
            try {
                this._spaces = new Spaces(this._s);
                Main.wm.addKeybinding('spaces-menu', this._s, Meta.KeyBindingFlags.NONE,
                    Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._spaces?.toggleMenu());
            } catch (e) {
                console.error(`Kuro Windows: spaces failed: ${e.stack ?? e}`);
            }
            try {
                this._switcher = new KuroSwitcher(this._s);
            } catch (e) {
                console.error(`Kuro Windows: switcher failed: ${e.stack ?? e}`);
            }
            try {
                this._privacy = new PrivacyScreen(this._s);
                Main.wm.addKeybinding('privacy-toggle', this._s, Meta.KeyBindingFlags.NONE,
                    Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._privacy?.toggle());
                Main.wm.addKeybinding('privacy-mode-next', this._s, Meta.KeyBindingFlags.NONE,
                    Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._privacy?.nextMode());
            } catch (e) {
                console.error(`Kuro Windows: privacy screen failed: ${e.stack ?? e}`);
            }
            try {
                this._touch = new TouchGestures(this._s, this._spaces);
            } catch (e) {
                console.error(`Kuro Windows: touch gestures failed: ${e.stack ?? e}`);
            }
        } else if (!user && this._spaces) {
            this._dropUserParts();
        }
    }

    _dropUserParts() {
        Main.wm.removeKeybinding('spaces-menu');
        Main.wm.removeKeybinding('privacy-toggle');
        Main.wm.removeKeybinding('privacy-mode-next');
        this._privacy?.destroy();
        this._privacy = null;
        this._switcher?.destroy();
        this._switcher = null;
        this._touch?.destroy();
        this._touch = null;
        this._spaces?.destroy();
        this._spaces = null;
    }

    _syncTabs() {
        const on = this._s.get_boolean('tabs-enabled');
        if (on && !this._tabs) {
            this._tabs = new WindowTabs(this._s);
        } else if (!on && this._tabs) {
            this._tabs.destroy();
            this._tabs = null;
        }
    }

    disable() {
        // unlock-dialog is in session-modes so tab groups survive the lock screen; this runs on logout / off
        delete globalThis.kuroWindows;
        Main.sessionMode.disconnectObject(this);
        if (this._spaces || this._touch)
            this._dropUserParts();
        Main.wm.removeKeybinding('recall-open');
        if (this._provider)
            Main.overview.searchController.removeProvider(this._provider);
        this._provider = null;
        this._rec?.destroy();
        this._rec = null;
        this._s.disconnectObject(this);
        this._tabs?.destroy();
        this._tabs = null;
        this._s = null;
    }
}
