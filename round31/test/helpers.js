const Shell = (await import('gi://Shell')).default;
const Clutter = (await import('gi://Clutter')).default;
const GLib = (await import('gi://GLib')).default;
globalThis.T = {
  wins: () => global.workspace_manager.get_active_workspace().list_windows(),
  byTitle: t => T.wins().find(w => w.get_title() === t),
  info: () => T.wins().map(w => { const f = w.get_frame_rect(); return [w.get_title(), Shell.WindowTracker.get_default().get_window_app(w)?.get_id(), [f.x, f.y, f.width, f.height], w.minimized]; }),
  sleep: ms => new Promise(r => GLib.timeout_add(0, ms, () => { r(); return false; })),
  tabs: () => globalThis.kuroWindows.tabs(),
  groups: () => [...T.tabs()._groups].map(g => ({wins: g.wins.map(w => w.get_title()), active: g.active?.get_title(), rect: g.rect, strip: g.strip && [g.strip.x, g.strip.y, g.strip.width, g.strip.height, g.strip.visible, g.strip.get_n_children()]})),
  vp: () => { const seat = global.stage.context.get_backend().get_default_seat(); return (globalThis._vp ??= seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE)); },
  now: () => GLib.get_monotonic_time(),
  async drag(x1, y1, x2, y2, hold = 600) {
    const vp = T.vp(); vp.notify_absolute_motion(T.now(), x1, y1); await T.sleep(60);
    vp.notify_button(T.now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED); await T.sleep(60);
    for (let i = 1; i <= 25; i++) { await T.sleep(16); vp.notify_absolute_motion(T.now(), x1 + (x2 - x1) * i / 25, y1 + (y2 - y1) * i / 25); }
    await T.sleep(hold);
    const armed = T.tabs()._drag?.armed ?? null, drop = T.tabs()._drop.visible;
    vp.notify_button(T.now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED); await T.sleep(500);
    return {armed, drop};
  },
  async click(x, y, button = Clutter.BUTTON_PRIMARY) {
    const vp = T.vp(); vp.notify_absolute_motion(T.now(), x, y); await T.sleep(80);
    vp.notify_button(T.now(), button, Clutter.ButtonState.PRESSED); await T.sleep(40);
    vp.notify_button(T.now(), button, Clutter.ButtonState.RELEASED); await T.sleep(400);
  },
};
return 'ok';
