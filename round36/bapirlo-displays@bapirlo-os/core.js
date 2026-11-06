// Kuro Displays — the layout maths. No Shell or GI imports, so test/core-test.js can run it under plain gjs.
// A "state" is Mutter's DisplayConfig.GetCurrentState; a "profile" is what the user chose for one set of screens:
//   {mode: main|extend|mirror|external, barsOn: monitorKey, mons: {key: {side, transform, scale, modeId, dim}}}
// The bars are wherever GNOME's primary display is: the top bar and the dock (preferred monitor 'primary') both
// follow it, along with the overview and notifications, so "move the bars" = "change the primary".

export const SIDES = ['left', 'above', 'below', 'right'];

const near = (a, b) => Math.abs(a - b) < 1e-3;

export function parseState([serial, monitors, logicals, props]) {
    const mons = monitors.map(([[connector, vendor, product, ser], modes, p]) => ({
        connector, vendor, product,
        key: `${vendor}:${product}:${ser}`,
        name: p['display-name'] || `${vendor} ${product}`,
        builtin: !!p['is-builtin'],
        // a +vrr twin has the same size and rate: offering both would only be noise
        modes: modes.map(([id, w, h, rate, scale, scales, mp]) => ({
            id, w, h, rate, scale, scales,
            current: !!mp['is-current'], preferred: !!mp['is-preferred'],
            variable: mp['refresh-rate-mode'] === 'variable',
        })),
    }));
    return {
        serial,
        monitors: mons,
        layoutMode: props['layout-mode'] ?? 1,
        logicals: logicals.map(([x, y, scale, transform, primary, members]) => ({
            x, y, scale, transform, primary, connectors: members.map(m => m[0]),
        })),
    };
}

// the laptop panel, or on a desktop simply the first screen
export function mainMonitor(state) {
    return state.monitors.find(m => m.builtin) ??
        [...state.monitors].sort((a, b) => a.connector.localeCompare(b.connector))[0];
}
export const externals = state => {
    const main = mainMonitor(state);
    return state.monitors.filter(m => m !== main);
};
export const profileKey = state => externals(state).map(m => m.key).sort().join('+');

const fixedModes = mon => mon.modes.filter(m => !m.variable);

function pickMode(mon, wantId) {
    const fixed = fixedModes(mon);
    return fixed.find(m => m.id === wantId) ?? fixed.find(m => m.current) ??
        fixed.find(m => m.preferred) ?? fixed[0] ?? mon.modes[0];
}

function pickScale(mode, want) {
    const hit = mode.scales.find(s => near(s, want ?? -1));
    return hit ?? mode.scale;
}

export function logicalSize(mode, scale, transform, layoutMode) {
    const div = layoutMode === 1 ? scale : 1;
    const w = Math.round(mode.w / div), h = Math.round(mode.h / div);
    return transform % 2 ? [h, w] : [w, h];
}

export function newProfile(state, barsToNew = true) {
    const ext = externals(state);
    return {
        mode: 'extend',
        barsOn: (barsToNew && ext[0] ? ext[0] : mainMonitor(state)).key,
        mons: {},
    };
}

export function effectiveMode(state, profile, lidClosed = false) {
    const main = mainMonitor(state);
    if (!externals(state).length)
        return 'main';
    return lidClosed && main.builtin ? 'external' : profile.mode;
}

// biggest size every screen can show, for mirroring
export function commonMirror(state) {
    const lists = state.monitors.map(fixedModes);
    if (!lists.length)
        return null;
    const sizes = [...new Set(lists[0].map(m => `${m.w}x${m.h}`))]
        .filter(s => lists.every(l => l.some(m => `${m.w}x${m.h}` === s)))
        .map(s => s.split('x').map(Number))
        .sort((a, b) => b[0] * b[1] - a[0] * a[1]);
    if (!sizes.length)
        return null;
    const [w, h] = sizes[0];
    const modes = lists.map(l => l.filter(m => m.w === w && m.h === h).sort((a, b) => b.rate - a.rate)[0]);
    const shared = modes[0].scales.filter(s => modes.every(m => m.scales.some(o => near(o, s))));
    const main = mainMonitor(state);
    const wish = modes[state.monitors.indexOf(main)].scale;
    const scale = shared.find(s => near(s, wish)) ?? shared.find(s => near(s, 1)) ?? shared[0];
    return scale === undefined ? null : {w, h, scale, modes: state.monitors.map((m, i) => [m, modes[i]])};
}

// -> [{x, y, scale, transform, primary, monitors: [{connector, modeId}]}]; throws if it can't be done
export function buildConfig(state, profile, lidClosed = false) {
    const main = mainMonitor(state);
    const ext = externals(state);
    const mode = effectiveMode(state, profile, lidClosed);

    if (mode === 'mirror') {
        const m = commonMirror(state);
        if (!m)
            throw new Error('These screens have no size in common to mirror');
        return [{
            x: 0, y: 0, scale: m.scale, transform: 0, primary: true,
            monitors: m.modes.map(([mon, md]) => ({connector: mon.connector, modeId: md.id})),
        }];
    }

    const on = mode === 'main' ? [main] : mode === 'external' ? ext : [main, ...ext];
    if (!on.length)
        throw new Error('No screen left to show');
    const rects = [];
    const edges = {left: 0, right: 0, top: 0, bottom: 0};
    for (const mon of on) {
        const saved = profile.mons?.[mon.key] ?? {};
        const md = pickMode(mon, saved.modeId);
        const scale = pickScale(md, saved.scale);
        const transform = saved.transform ?? 0;
        const [w, h] = logicalSize(md, scale, transform, state.layoutMode);
        let x = 0, y = 0;
        if (rects.length) {
            // main (or the first external alone) anchors at 0,0; each other screen goes on its chosen side
            const side = saved.side ?? 'right';
            if (side === 'right') {
                x = edges.right;
            } else if (side === 'left') {
                x = edges.left - w;
            } else {
                x = Math.round((rects[0].w - w) / 2);
                y = side === 'above' ? edges.top - h : edges.bottom;
            }
        }
        rects.push({mon, md, scale, transform, x, y, w, h});
        edges.left = Math.min(edges.left, x);
        edges.right = Math.max(edges.right, x + w);
        edges.top = Math.min(edges.top, y);
        edges.bottom = Math.max(edges.bottom, y + h);
    }
    const minX = Math.min(...rects.map(r => r.x));
    const minY = Math.min(...rects.map(r => r.y));
    const primary = rects.find(r => r.mon.key === profile.barsOn) ?? rects[0];
    return rects.map(r => ({
        x: r.x - minX, y: r.y - minY, scale: r.scale, transform: r.transform,
        primary: r === primary,
        monitors: [{connector: r.mon.connector, modeId: r.md.id}],
    }));
}

export function matches(state, config) {
    if (state.logicals.length !== config.length)
        return false;
    return config.every(c => state.logicals.some(l =>
        l.x === c.x && l.y === c.y && near(l.scale, c.scale) && l.transform === c.transform &&
        l.primary === c.primary && l.connectors.length === c.monitors.length &&
        c.monitors.every(m => {
            const mon = state.monitors.find(o => o.connector === m.connector);
            return l.connectors.includes(m.connector) && mon?.modes.find(md => md.current)?.id === m.modeId;
        })));
}

// remember what each lit, unmirrored screen is doing now, so turning it off and on brings it back the same
export function capture(state, profile) {
    profile.mons ??= {};
    for (const l of state.logicals) {
        if (l.connectors.length !== 1)
            continue;
        const mon = state.monitors.find(m => m.connector === l.connectors[0]);
        const md = mon?.modes.find(m => m.current);
        if (md)
            Object.assign(profile.mons[mon.key] ??= {}, {modeId: md.id, scale: l.scale, transform: l.transform});
    }
    return profile;
}

// read a layout someone made elsewhere (GNOME Settings, a lid event is excluded by the caller) into the profile
export function adopt(state, profile) {
    const main = mainMonitor(state);
    const ext = externals(state);
    const mainL = state.logicals.find(l => l.connectors.includes(main.connector));
    if (state.logicals.some(l => l.connectors.length > 1))
        profile.mode = 'mirror';
    else if (!mainL)
        profile.mode = 'external';
    else
        profile.mode = state.logicals.length === 1 ? 'main' : 'extend';
    if (profile.mode !== 'mirror')
        capture(state, profile);
    const prim = state.logicals.find(l => l.primary);
    const pm = state.monitors.find(m => prim?.connectors.includes(m.connector));
    if (pm && profile.mode !== 'mirror')
        profile.barsOn = pm.key;
    if (profile.mode === 'extend') {
        const size = (mon, l) => logicalSize(mon.modes.find(m => m.current), l.scale, l.transform, state.layoutMode);
        const [mw, mh] = size(main, mainL);
        for (const mon of ext) {
            const l = state.logicals.find(o => o.connectors.includes(mon.connector));
            if (!l)
                continue;
            const [w, h] = size(mon, l);
            const side = l.x >= mainL.x + mw ? 'right' : l.x + w <= mainL.x ? 'left'
                : l.y + h <= mainL.y ? 'above' : l.y >= mainL.y + mh ? 'below' : 'right';
            (profile.mons[mon.key] ??= {}).side = side;
        }
    }
    return profile;
}

// the refresh rates a screen offers at the size it's showing, highest first (for the picker's chips)
export function refreshChoices(mon) {
    const fixed = fixedModes(mon);
    const cur = fixed.find(m => m.current) ?? fixed.find(m => m.preferred) ?? fixed[0];
    if (!cur)
        return [];
    const byHz = new Map();
    for (const m of fixed) {
        if (m.w === cur.w && m.h === cur.h && !byHz.has(Math.round(m.rate)))
            byHz.set(Math.round(m.rate), m);
    }
    return [...byHz.entries()].sort((a, b) => b[0] - a[0]).map(([hz, m]) => ({hz, id: m.id, current: m === cur || m.id === cur.id}));
}

export function scaleChoices(mon) {
    const fixed = fixedModes(mon);
    const cur = fixed.find(m => m.current) ?? fixed.find(m => m.preferred) ?? fixed[0];
    return (cur?.scales ?? []).filter(s => s <= 3 && near(s * 4, Math.round(s * 4)));
}
