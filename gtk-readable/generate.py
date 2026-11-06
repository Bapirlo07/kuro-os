#!/usr/bin/env python3
"""Write kuro-readable.css from the installed libadwaita's own dark-mode colours (see install.sh)."""
import re
import sys

import gi
gi.require_version("Adw", "1")
from gi.repository import Adw, Gio  # noqa: E402

Adw.init()
css = Gio.resources_lookup_data("/org/gnome/Adwaita/styles/gtk.css", 0).get_data().decode()
blocks = re.findall(r"@media \(prefers-color-scheme: dark\) \{ (.*?) \}\n", css)
if not blocks:
    sys.exit("no dark-mode block found in libadwaita's stylesheet")
# these come from bapirlo-surfaces.css (the wallpaper-tinted Kuro surfaces) — never override them
SURFACES = {"window_bg_color", "view_bg_color", "headerbar_bg_color", "sidebar_bg_color",
            "secondary_sidebar_bg_color", "popover_bg_color", "dialog_bg_color", "thumbnail_bg_color",
            "headerbar_backdrop_color", "sidebar_backdrop_color"}
out = ["/* Kuro OS — keep GTK 4 apps readable in light mode too.",
       "   The Kuro theme only ships dark surfaces, so when something switches the system to light mode",
       "   (Quick Settings 'Dark Style', the Flow palette, 'Hey Kuro, light mode') libadwaita painted black",
       "   text and white cards on them. These are libadwaita's own dark-mode values, applied in both",
       "   modes; the surfaces still come from bapirlo-surfaces.css. Written by gtk-readable/generate.py. */"]
for b in blocks:
    if b.startswith(":root"):
        out.append(b)
        continue
    out += [f"@define-color {n} {v};" for n, v in re.findall(r"@define-color (\w+) (.*?);", b) if n not in SURFACES]
with open(sys.argv[1], "w") as f:
    f.write("\n".join(out) + "\n")
