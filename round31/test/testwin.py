#!/usr/bin/env python3
"""Test-only GTK4 window with a header bar: testwin.py TITLE [X Y W H ignored]."""
import sys
import gi
gi.require_version("Gtk", "4.0")
from gi.repository import Gtk, GLib
app = Gtk.Application(application_id=None)
def act(a):
    w = Gtk.ApplicationWindow(application=a, title=sys.argv[1], default_width=900, default_height=600)
    w.set_titlebar(Gtk.HeaderBar())
    w.set_child(Gtk.Label(label=sys.argv[1]))
    w.present()
    if len(sys.argv) > 2:      # change title later
        GLib.timeout_add(int(sys.argv[3]) * 1000, lambda: (w.set_title(sys.argv[2]), False)[1])
app.connect("activate", act)
GLib.set_prgname("kuro.testwin")
app.run([])
