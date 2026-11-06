#!/usr/bin/env python3
# Hotplug a fake portable monitor into the test shell: holds a Mutter virtual monitor until killed (= unplug).
#   DBUS_SESSION_BUS_ADDRESS=... plug.py [WxH]
# A virtual monitor only appears once a PipeWire consumer links its stream, hence the gst-launch.
import subprocess, sys
from gi.repository import Gio, GLib
w, h = map(int, (sys.argv[1] if len(sys.argv) > 1 else '1920x1080').split('x'))
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
def call(path, iface, method, args, rtype):
    return bus.call_sync('org.gnome.Mutter.ScreenCast', path, iface, method, args, GLib.VariantType(rtype), 0, 10000, None).unpack()
sess = call('/org/gnome/Mutter/ScreenCast', 'org.gnome.Mutter.ScreenCast', 'CreateSession', GLib.Variant('(a{sv})', ({},)), '(o)')[0]
stream = call(sess, 'org.gnome.Mutter.ScreenCast.Session', 'RecordVirtual',
              GLib.Variant('(a{sv})', ({'cursor-mode': GLib.Variant('u', 1), 'is-platform': GLib.Variant('b', False)},)), '(o)')[0]
loop = GLib.MainLoop()
gst = []
def added(_c, _s, _p, _i, _sig, params):
    node = params.unpack()[0]
    gst.append(subprocess.Popen(['gst-launch-1.0', '-q', 'pipewiresrc', f'path={node}', 'always-copy=true',
        '!', f'video/x-raw,max-framerate=30/1,width={w},height={h}', '!', 'fakesink', 'sync=false']))
    print('plugged', node, flush=True)
bus.signal_subscribe('org.gnome.Mutter.ScreenCast', 'org.gnome.Mutter.ScreenCast.Stream', 'PipeWireStreamAdded', stream, None, 0, added)
call(sess, 'org.gnome.Mutter.ScreenCast.Session', 'Start', GLib.Variant('()', ()), '()')
try:
    loop.run()
finally:
    for g in gst: g.terminate()
