// Kuro Bar: the clock keeps one width. Its digits are already even, but "6 Nov" -> "26 Nov" or a wider month would
// move it and everything around it, so it reserves room for the widest date its current format can show.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const months = () => Array.from({length: 12}, (_, i) => GLib.DateTime.new_local(2026, i + 1, 15, 0, 0, 0).format('%b'));

export class SteadyClock {
    constructor() {
        this._label = Main.panel.statusArea.dateMenu?._clockDisplay ?? null;
        if (!this._label)
            return;
        this._shape = null;
        this._measuring = false;
        this._px = 0;
        this._label.clutter_text.x_align = Clutter.ActorAlign.CENTER;   // centred in the reserved room
        this._label.connectObject(
            'notify::text', () => this._measure(false),
            'style-changed', () => this._measure(true), this);
        this._measure(true);
    }

    _measure(force) {
        if (this._measuring)
            return;
        const label = this._label;
        const text = label.text;
        const shape = text.replace(/\d/g, '0');
        if (!text || (!force && shape === this._shape))
            return;     // the digits change every minute; only a new layout needs measuring
        this._shape = shape;
        const names = months();
        const current = names.find(m => text.includes(m));
        // "6 Nov" and "Nov 6" alike: the day beside the month becomes two digits
        const wide = text.replace(/(^|\s)\d(?=\s\D)/u, '$128').replace(/(\D\s)\d(?=\s\d)/u, '$128');
        const samples = current ? names.map(m => wide.replace(current, m)) : [wide];
        // The inner text actor has the real font and ignores the label's own min-width. Nothing paints until this returns.
        this._measuring = true;
        const inner = label.clutter_text;
        let most = 0;
        for (const s of samples) {
            inner.text = s;
            most = Math.max(most, inner.get_preferred_width(-1)[1]);
        }
        inner.text = text;
        this._measuring = false;
        // Through CSS only: St raises the natural width to match. Clutter's own min_width property on this label is
        // a FATAL error ("natural width < minimum") and takes the whole shell down.
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const px = Math.ceil(most / scale);
        if (px !== this._px) {
            this._px = px;
            label.set_style(`min-width: ${px}px;`);
        }
    }

    destroy() {
        if (!this._label)
            return;
        this._label.disconnectObject(this);
        this._label.set_style(null);
        this._label.clutter_text.x_align = Clutter.ActorAlign.FILL;
        this._label = null;
    }
}
