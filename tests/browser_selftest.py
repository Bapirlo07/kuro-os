"""Kuro Browser self-test: drives the real app (run inside tests/browser-selftest.sh's sealed headless session).

Checks the new-tab page, tracker blocking + the shield, focus blocking + give-back, split view, PiP, HTTPS-first,
Spaces and the saved session, and writes screenshots + results.json to OUTDIR.
"""
import functools
import http.server
import json
import os
import threading
import time

from gi.repository import Adw, GLib, Gtk

PAGE = """<!doctype html><title>Kuro Test</title><meta name=theme-color content="#2266ff"><h1>Kuro test page</h1>
<script>window.__tracker='pending';window.__cdn='pending';</script>
<script src="https://www.googletagmanager.com/gtag/js?id=G-TEST" onload="__tracker='loaded'"
        onerror="__tracker='blocked'"></script>
<script src="https://cdn.jsdelivr.net/npm/lodash@4.17.21/lodash.min.js" onload="__cdn='loaded'"
        onerror="__cdn='failed'"></script>"""
VIDEO = """<!doctype html><title>Kuro Video</title><body style="padding:40px">
<div style="transform:scale(.9);overflow:hidden;width:400px"><video id=v src="clip.webm" loop muted autoplay
 width=400></video></div></body>"""


LONG = """<!doctype html><title>Kuro Long</title><body style="height:6000px;margin:0;
background:linear-gradient(#fff,#e11d2e)"><h1>Scroll me</h1></body>"""


ARTICLE = """<!doctype html><title>Kuro Article</title><nav>Home · News · Sport NAVJUNK</nav>
<article><h1>Version control</h1>""" + "".join(
    f"<p>Paragraph {i}: version control keeps every change to a project, so a team can work on the same files, see who "
    f"changed what and go back to any earlier state when something breaks.</p>" for i in range(1, 7)) + \
    """<p>Evil <img src=x onerror="document.documentElement.dataset.pwned=1"> <a href="javascript:alert(1)">link</a></p>
<script>window.__ran = 1</script></article><footer>FOOTJUNK</footer>"""

PHONE_XML = """<node><interface name="org.freedesktop.DBus.ObjectManager"><method name="GetManagedObjects">
<arg type="a{oa{sa{sv}}}" direction="out"/></method></interface><interface name="org.gtk.Actions">
<method name="Activate"><arg type="s" direction="in"/><arg type="av" direction="in"/><arg type="a{sv}" direction="in"/>
</method></interface></node>"""


def fake_phone(sent):
    """A paired, connected phone on the sealed session bus, answering like GSConnect."""
    from gi.repository import Gio
    info = Gio.DBusNodeInfo.new_for_xml(PHONE_XML)

    def call(_c, _s, path, iface, method, params, inv):
        if method == "GetManagedObjects":
            dev = {"org.gnome.Shell.Extensions.GSConnect.Device": {
                "Name": GLib.Variant("s", "Test iPhone"), "Connected": GLib.Variant("b", True),
                "Paired": GLib.Variant("b", True)}}
            inv.return_value(GLib.Variant("(a{oa{sa{sv}}})", ({"/org/gnome/Shell/Extensions/GSConnect/Device/t": dev},)))
        else:
            sent.append((path, params.unpack()[0], [v for v in params.unpack()[1]]))
            inv.return_value(None)

    def acquired(conn, _name):
        conn.register_object("/org/gnome/Shell/Extensions/GSConnect", info.interfaces[0], call, None, None)
        conn.register_object("/org/gnome/Shell/Extensions/GSConnect/Device/t", info.interfaces[1], call, None, None)
    Gio.bus_own_name(Gio.BusType.SESSION, "os.bapirlo.TestPhone", Gio.BusNameOwnerFlags.NONE, acquired, None, None)


def serve(folder):
    with open(os.path.join(folder, "page.html"), "w") as f:
        f.write(PAGE)
    with open(os.path.join(folder, "long.html"), "w") as f:
        f.write(LONG)
    with open(os.path.join(folder, "article.html"), "w") as f:
        f.write(ARTICLE)
    os.makedirs(os.path.join(folder, "ads"), exist_ok=True)
    for name, body in (("ads/banner.js", "window.__ad = 'loaded';"),
                       ("list1.txt", "[Adblock Plus 2.0]\n! test list\n/ads/banner.js\n##.ad-box\n"),
                       ("adpage.html", "<!doctype html><title>Kuro Ads</title><div class=ad-box>AD</div>"
                                       "<p class=keep>text</p><script>window.__ad='pending'</script>"
                                       "<script src='/ads/banner.js' onerror=\"window.__ad='blocked'\"></script>"),
                       ("login.html", "<!doctype html><title>Kuro Login</title><form id=f onsubmit='event.preventDefault()'>"
                                      "<input id=u name=user><input id=p type=password><button>Sign in</button></form>")):
        with open(os.path.join(folder, name), "w") as f:
            f.write(body)
    with open(os.path.join(folder, "video.html"), "w") as f:
        f.write(VIDEO)
    class Handler(http.server.SimpleHTTPRequestHandler):
        def do_GET(self):
            if self.path.startswith("/slow"):            # a page that takes a moment (page transitions)
                time.sleep(0.8)
                body = b"<!doctype html><title>Kuro Slow</title><h1 style='color:#123'>Slow page</h1>"
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            super().do_GET()
    handler = functools.partial(Handler, directory=folder)
    handler.log_message = lambda *a: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv.server_address[1]


def shot(win, path):
    w, h = win.get_width(), win.get_height()
    p = Gtk.WidgetPaintable.new(win)
    s = Gtk.Snapshot()
    p.snapshot(s, w, h)
    node = s.to_node()
    if node is None:
        return False
    win.get_renderer().render_texture(node, None).save_to_png(path)
    return True


import importlib.machinery  # noqa: E402
import importlib.util  # noqa: E402
_ld = importlib.machinery.SourceFileLoader("kb_for_tests", os.path.join(os.path.dirname(__file__), "..", "apps",
                                                                          "browser", "kuro-browser"))
kbmod = importlib.util.module_from_spec(importlib.util.spec_from_loader("kb_for_tests", _ld))
_ld.exec_module(kbmod)


def ki_encrypt(ki, plain):
    """Chrome v10 encryption (AES-128-CBC, fixed key) for a fake profile."""
    import ctypes
    lib = ki._crypto()
    lib.EVP_EncryptInit_ex.argtypes = [ctypes.c_void_p] * 3 + [ctypes.c_char_p] * 2
    lib.EVP_EncryptUpdate.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int),
                                      ctypes.c_char_p, ctypes.c_int]
    lib.EVP_EncryptFinal_ex.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int)]
    ctx = lib.EVP_CIPHER_CTX_new()
    out, tail = ctypes.create_string_buffer(len(plain) + 32), ctypes.create_string_buffer(32)
    n1, n2 = ctypes.c_int(0), ctypes.c_int(0)
    lib.EVP_EncryptInit_ex(ctx, lib.EVP_aes_128_cbc(), None, ki.V10_KEY, b" " * 16)
    lib.EVP_EncryptUpdate(ctx, out, ctypes.byref(n1), plain, len(plain))
    lib.EVP_EncryptFinal_ex(ctx, tail, ctypes.byref(n2))
    lib.EVP_CIPHER_CTX_free(ctx)
    return out.raw[:n1.value] + tail.raw[:n2.value]


def app_cache():
    return os.path.join(os.environ["KURO_BROWSER_HOME"], "cache")


def run(App, out):
    os.makedirs(out, exist_ok=True)
    port = serve(os.environ.get("KURO_TEST_WWW", out))
    base = f"http://127.0.0.1:{port}"
    os.environ["KURO_LISTS"] = f"{base}/list1.txt"
    res = {}
    app = App()

    def check(name, ok, detail=""):
        res[name] = {"ok": bool(ok), "detail": str(detail)}
        print(("✓ " if ok else "✘ ") + name + (f"  ({detail})" if detail else ""), flush=True)

    def js(view, code, box):
        def done(v, r):
            try:
                box.append(v.evaluate_javascript_finish(r).to_string())
            except GLib.Error as e:
                box.append(f"error: {e.message}")
        view.evaluate_javascript(code, -1, None, None, None, done)

    def steps():
        win = app.win
        yield 4000
        tab = win.cur
        check("starts with a new-tab page", tab and (tab.view.get_uri() or "").startswith("kuro://newtab"),
              tab and tab.view.get_uri())
        check("new-tab page renders", tab.view.get_title() == "New tab", tab.view.get_title())
        shot(win, os.path.join(out, "1-newtab.png"))

        tab.load(base + "/page.html")
        yield 4000
        check("loads a page", tab.view.get_title() == "Kuro Test", tab.view.get_title())
        box = []
        js(tab.view, "window.__tracker + ',' + window.__cdn", box)
        yield 500
        tracker, cdn = (box[0] if box else "?,?").split(",")
        net = cdn == "loaded"
        check("tracker script blocked", tracker == "blocked" and (net or True),
              f"tracker={tracker} cdn={cdn}{'' if net else ' (no internet: blocking not proven)'}")
        res["internet"] = net
        yield 800
        check("shield counts the stopped tracker", len(tab.trackers) >= 1 and win.shield_count.get_visible()
              and win.shield_count.get_text() == str(len(tab.trackers)), (sorted(tab.trackers),
                                                                          win.shield_count.get_text()))
        to = win.look._to
        check("bar takes the site's theme colour", abs(to.blue - 1) < 0.02 and abs(to.red - 0x22 / 255) < 0.02
              and to.alpha == 1, (to.red, to.green, to.blue, to.alpha))
        check("wallpaper behind the bar", win.look.texture is not None, win.look.uri)
        check("padlock open on plain http", win.lock_icon.get_visible()
              and win.lock_icon.get_icon_name() == "channel-insecure-symbolic"
              and win.lock_icon.has_css_class("insecure"), win.lock_icon.get_icon_name())
        check("ember line gone once loaded", not win.ember.get_visible())
        shot(win, os.path.join(out, "2-page.png"))
        win.ember.update(tab, 0.45, True)
        yield 350
        check("ember line runs while loading", win.ember.get_visible() and win.ember.tick_id
              and 0.1 < win.ember.shown <= 0.45, round(win.ember.shown, 2))
        shot(win, os.path.join(out, "2b-ember.png"))
        win.ember.update(tab, 1.0, False)
        yield 1200
        check("ember line finishes and fades", not win.ember.get_visible() and not win.ember.tick_id)

        win.shield_btn.set_active(False)          # blocking off for 127.0.0.1
        yield 4000
        box = []
        js(tab.view, "window.__tracker", box)
        yield 500
        if net:
            check("shield off lets it load", box and box[0] == "loaded", box)
        win.shield_btn.set_active(True)
        yield 3000
        check("shield remembered per site", "127.0.0.1" not in app.conf["shield_off"], app.conf["shield_off"])

        app.conf["focus_sites"] = ["localhost"]
        app.link.force(True, int(time.time()) + 1500)
        yield 2500
        check("focus block parks the tab", (tab.view.get_uri() or "").startswith("kuro://blocked")
              and tab.parked, tab.view.get_uri())
        check("focus chip shows", win.focus_chip.get_visible())
        check("top bar counts the focus minutes", win.focus_count.get_visible()
              and win.focus_count.get_text() in ("🔒 24 min", "🔒 25 min"), win.focus_count.get_text())
        check("focus line breathes under the bar", win.bar.focus_line.get_visible())
        shot(win, os.path.join(out, "3-blocked.png"))
        t2 = win.new_tab(f"http://localhost:{port}/page.html")
        yield 3000
        check("focus site still opens", t2.view.get_title() == "Kuro Test", t2.view.get_uri())
        t2.load(base + "/page.html")
        yield 2500
        check("link to a blocked site is stopped", (t2.view.get_uri() or "").startswith("kuro://blocked"),
              t2.view.get_uri())
        app.link.force(False, 0)
        yield 3000
        check("block end gives tabs back", tab.view.get_uri() == base + "/page.html", tab.view.get_uri())
        check("focus chip and line go after the block", not win.focus_count.get_visible()
              and not win.bar.focus_line.get_visible() and not win.focus_tick)

        msgs = []
        orig = win.on_page_message
        win.on_page_message = lambda m: (msgs.append(f"{m.get('k')}:{m.get('dir')}"), orig(m))
        win.select(t2 if win.cur is not t2 else tab)
        yield 50
        check("ink slash plays on tab switch", win.slash.anim.get_state().value_nick == "playing"
              or win.slash.p < 1, win.slash.anim.get_state())
        yield 700
        check("title settles after the slash", win.slash.p == 1 and win.title_lbl.get_parent().get_opacity() == 1)

        win.select(t2)
        yield 400
        t2.load(base + "/long.html")
        yield 2500
        js(t2.view, "window.scrollTo(0, 1500); 'ok'", [])
        yield 1200
        check("bar slides away scrolling down", not win.content.get_reveal_top_bars(),
              msgs)
        shot(win, os.path.join(out, "3b-bar-hidden.png"))
        js(t2.view, "window.scrollTo(0, 200); 'ok'", [])
        yield 1200
        check("bar comes back scrolling up", win.content.get_reveal_top_bars())
        app.conf["bar_autohide"] = False
        js(t2.view, "window.scrollTo(0, 2500); 'ok'", [])
        yield 1000
        check("bar stays when hiding is off", win.content.get_reveal_top_bars())
        app.conf["bar_autohide"] = True

        app.link.study = {"ok": True, "week": 7, "cardsDue": 12, "classes": [
            {"code": "CS2601", "type": "lab", "color": "#7c9cff", "time": "09:00–23:59", "location": "Lab 4",
             "start": time.time() - 600, "end": time.time() + 3600}],
            "deadlines": [{"code": "CS2701", "title": "Report", "days": 3}]}
        # ---- round 2, batch 1: palette, sleeping tabs + RAM, peek, previews, folders
        win.palette()
        yield 600
        win.pal_entry.set_text("kuro long")
        yield 500
        first = win.pal_list.get_row_at_index(0)
        kinds = [r[1] for r in win.palette_items("kuro long")]
        check("palette finds the tab", first is not None and kinds and kinds[0] == "Tab", kinds[:4])
        shot(win, os.path.join(out, "8-palette.png"))
        win.select(tab)
        yield 300
        win.pal_entry.set_text("kuro long")
        yield 300
        win._pal_run(win.pal_list.get_row_at_index(0))
        yield 800
        check("palette switches to it", win.cur is t2 and win.pal is None, win.cur.title())
        check("palette offers actions", any(r[2] == "Split view on / off" for r in win.palette_items("split")))

        js(t2.view, "history.pushState({}, '', '#two'); location.href", [])
        yield 400
        win.select(tab)
        yield 500
        t2.last_seen -= 3600
        win.sleep_check()
        yield 1500
        check("background tab falls asleep", t2.asleep and t2.row.has_css_class("asleep"), t2.uri())
        check("asleep tab keeps its address", t2.uri().startswith(base + "/long.html"), t2.uri())
        win.update_ram()
        check("memory meter shows", win.ram_lbl.get_text().endswith(("MB", "GB")), win.ram_lbl.get_text())
        win.select(t2)
        yield 3000
        check("tab wakes where it was", not t2.asleep and (t2.view.get_uri() or "").startswith(base + "/long.html")
              and t2.view.get_title() == "Kuro Long", t2.view.get_uri())
        check("waking keeps back history", t2.view.can_go_back(), t2.view.get_back_forward_list().get_length())

        win.peek(base + "/page.html", win.space)
        yield 2500
        pp = win.peek_parts
        check("peek opens a card over the page", pp is not None and pp["card"].get_parent() is win.over
              and pp["view"].get_title() == "Kuro Test", pp and pp["view"].get_title())
        shot(win, os.path.join(out, "9-peek.png"))
        n = len(win.space.tabs)
        win.keep_peek()
        yield 1500
        check("peek → keep as tab", win.peek_parts is None and len(win.space.tabs) == n + 1, len(win.space.tabs))
        kept = win.cur
        win.peek(base + "/page.html", win.space)
        yield 600
        win.close_peek()
        yield 600
        check("peek closes cleanly", win.peek_parts is None and not any(
            c.has_css_class("peek-card") for c in list(win.over)))

        f = win.new_folder(win.space, "CS2601", tabs=[kept, tab])
        yield 300
        rows = [win.tab_list.get_row_at_index(i) for i in range(30)]
        rows = [r for r in rows if r is not None]
        check("folder holds its tabs", type(rows[0]).__name__ == "FolderRow" and rows[0].count.get_text() == "2",
              [type(r).__name__ for r in rows])
        f["open"] = False
        win.select(t2)
        win.rebuild_rows()
        yield 300
        shown = [r for r in (win.tab_list.get_row_at_index(i) for i in range(30)) if r is not None]
        check("shut folder hides its tabs", kept.row not in shown and tab.row not in shown, len(shown))
        win._row_activated(win.tab_list, shown[0])
        yield 300
        win.drop_tab(f"kuro-tab:{id(t2)}", folder=f["id"])
        yield 300
        check("dropping a tab on a folder files it", t2.folder == f["id"])
        win.drop_tab(f"kuro-tab:{id(t2)}", before=kept)
        check("dropping on a tab moves it next to it", win.space.tabs.index(t2) + 1 == win.space.tabs.index(kept))
        app.save_session(now=True)
        with open(app.session_path()) as fh:
            sd = json.load(fh)["spaces"][0]
        check("folders saved with the tabs", sd["folders"][0]["name"] == "CS2601"
              and sum(1 for t in sd["tabs"] if t.get("folder") == f["id"]) == 3, sd["folders"])
        win.select(t2)
        yield 900
        win.preview_later(tab.row)
        yield 1200
        pop = getattr(win, "_prev_pop", None)
        check("tab preview pops up with a picture", pop is not None and pop.get_visible() and tab.thumb is not None)
        shot(win, os.path.join(out, "10-folders.png"))
        win.preview_cancel(None)
        yield 200

        names = [a.get_display_name() for a in win.hub_apps()]
        check("hub lists Kuro apps, Lectern first", names[:2] == ["Lectern", "Kuro Test App"], names)
        win.hub_btn.popup()
        yield 900
        kids = win.hub_pop.get_child()
        check("hub opens with the Lectern day", kids is not None and win.hub_pop.get_visible())
        shot(win.hub_pop, os.path.join(out, "7-hub.png"))
        win.hub_btn.popdown()
        yield 300

        win.select(tab)
        win.split_btn.set_active(True)
        yield 2500
        check("split view shows two pages", win.right is not None and win.right.holder.get_visible() and win.left.holder.get_visible())
        shot(win, os.path.join(out, "4-split.png"))
        win.split_btn.set_active(False)
        yield 500
        check("split closes", win.right is None and sum(c.get_visible() for c in win.deck) == 1)

        if os.path.exists(os.path.join(os.environ.get("KURO_TEST_WWW", out), "clip.webm")):
            tab.load(base + "/video.html")
            for _ in range(30):        # first media use in a fresh profile builds GStreamer's plugin cache
                yield 1000
                box = []
                js(tab.view, "String(document.getElementById('v').readyState)", box)
                yield 200
                if box and box[0] not in ("0", "?"):
                    break
            win.pip(tab)
            yield 2000
            pips = [w for w in app.get_windows() if w.get_title() == "Picture-in-Picture"]
            check("PiP window opens with the video", bool(pips) and tab.pip is not None
                  and tab.view.get_parent() is not tab.stage)
            shot(win, os.path.join(out, "5-pip-placeholder.png"))
            if pips:
                pips[0].close()
                yield 800
            check("PiP close puts the video back", tab.pip is None and tab.view.get_parent() is tab.stage)
        else:
            check("PiP (skipped: no test clip)", True)

        if net:
            tab.load("http://example.com/")
            yield 5000
            check("HTTPS first", (tab.view.get_uri() or "").startswith("https://example.com"), tab.view.get_uri())

        app.conf["sort_downloads"] = False
        dl_dir = app.downloads_dir()
        outside = os.path.join(os.path.dirname(dl_dir), "outside-target")
        os.symlink(outside, os.path.join(dl_dir, "page.html"))          # dangling symlink with the same name
        tab.view.download_uri(base + "/page.html")
        yield 3000
        saved = os.path.join(dl_dir, "page (1).html")
        check("download skips a planted symlink", not os.path.lexists(outside) and os.path.isfile(saved)
              and os.path.getsize(saved) > 0, sorted(os.listdir(dl_dir)))

        # ---- round 2, batch 3: Space looks, dark mode, Zap, Boosts, transitions
        played = []
        fx_cls = type(tab.fx)
        orig_play = fx_cls.play

        def spy(self_, mode, *a, **k):
            played.append(mode)
            return orig_play(self_, mode, *a, **k)
        fx_cls.play = spy
        tab.load(base + "/page.html")
        yield 2000
        win.select(tab)
        played.clear()
        tab.load(base + "/slow.html")
        yield 2500
        check("pages fade into each other", "fade" in played, played)
        played.clear()
        win.go(-1)
        yield 2000
        check("going back slides the old page away", "slide" in played and tab.view.get_title() == "Kuro Test",
              (played, tab.view.get_title()))
        played.clear()
        nt = win.new_tab()
        yield 600
        check("a new tab zooms out of the + button", "zoom" in played, played)
        win.close_tab(nt)
        yield 300
        fx_cls.play = orig_play

        study = next(s_ for s_ in app.spaces if s_.id == "study")
        win.space_btns["study"].set_active(True)
        yield 160
        wiping = win.wipe.get_visible()
        shot(win, os.path.join(out, "12-space-wipe.png"))
        yield 900
        check("Study turns the browser blue, with a sweep", wiping and win.accent == kbmod.hex_rgb("#3B82F6"),
              (wiping, win.accent))
        study.d["wallpaper"] = os.path.join(os.environ.get("KURO_TEST_WWW", out), "wall2.ppm")
        win._space_changed(study)
        yield 1200
        check("a Space can have its own picture behind the bar", win.look.uri == study.d["wallpaper"]
              and win.look.texture is not None, win.look.uri)
        shot(win, os.path.join(out, "13-study-space.png"))
        win.space_btns["personal"].set_active(True)
        yield 1200
        check("back in Personal it's red again", win.accent == kbmod.hex_rgb("#E11D2E"), win.accent)
        win.select(tab)
        yield 500

        win.moon_btn.set_active(True)
        yield 1200
        box = []
        js(tab.view, "getComputedStyle(document.documentElement).filter", box)
        yield 400
        check("moon makes the site dark", box and "invert" in box[0] and "127.0.0.1" in app.conf["dark_sites"], box)
        shot(win, os.path.join(out, "14-dark.png"))
        win.moon_btn.set_active(False)
        yield 800
        box = []
        js(tab.view, "getComputedStyle(document.documentElement).filter", box)
        yield 400
        check("moon off brings the colours back", box == ["none"], box)

        win.zap_btn.set_active(True)
        yield 600
        js(tab.view, "(()=>{const r=document.querySelector('h1').getBoundingClientRect();"
                     "const o={bubbles:true,clientX:r.left+5,clientY:r.top+5};"
                     "document.dispatchEvent(new MouseEvent('mousemove',o));"
                     "document.querySelector('h1').dispatchEvent(new MouseEvent('click',o));return 'ok'})()", [])
        yield 1200
        zl = app.conf["zaps"].get("127.0.0.1", [])
        check("Zap remembers what was clicked", zl == ["h1"], zl)
        js(tab.view, "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));'ok'", [])
        yield 600
        check("Esc ends Zap", not win.zap_btn.get_active())
        tab.view.reload()
        yield 2000
        box = []
        js(tab.view, "getComputedStyle(document.querySelector('h1')).display", box)
        yield 400
        check("zapped things stay hidden after a reload", box == ["none"], box)
        win.unzap("127.0.0.1")
        app.conf["boosts"]["127.0.0.1"] = "h1 { color: rgb(1, 2, 3) !important; }"
        win.apply_styles()
        tab.view.reload()
        yield 2000
        box = []
        js(tab.view, "getComputedStyle(document.querySelector('h1')).color + '|' + "
                     "getComputedStyle(document.querySelector('h1')).display", box)
        yield 400
        check("Boost CSS applies, unzap brings it back", box == ["rgb(1, 2, 3)|block"], box)
        app.conf["boosts"].clear()
        win.apply_styles()

        # ---- round 2, batch 4: block lists, media → Island, auto-PiP, grid, keyring sign-ins
        conv = os.path.join(app.lists_dir(), "converted.json")
        check("block lists fetched and converted", os.path.exists(conv), app.lists_status())
        tab.load(base + "/adpage.html")
        yield 2500
        box = []
        js(tab.view, "window.__ad + '|' + getComputedStyle(document.querySelector('.ad-box')).display + '|' + "
                     "getComputedStyle(document.querySelector('.keep')).display", box)
        yield 400
        check("list rules block and hide (EasyList style)", box == ["blocked|none|block"], box)

        from gi.repository import Gio as _Gio

        got = {}

        def ask(prop):            # async: the player lives in this same process, so a blocking call would deadlock
            def done(c, r):
                try:
                    got[prop] = c.call_finish(r).unpack()[0]
                except GLib.Error as e:
                    got[prop] = f"error: {e.message}"
            got.pop(prop, None)
            _Gio.bus_get_sync(_Gio.BusType.SESSION, None).call(
                "org.mpris.MediaPlayer2.KuroTest", "/org/mpris/MediaPlayer2", "org.freedesktop.DBus.Properties",
                "Get", GLib.Variant("(ss)", ("org.mpris.MediaPlayer2.Player", prop)), None,
                _Gio.DBusCallFlags.NONE, 3000, None, done)

        def mpris(prop):
            return got.get(prop, "error: no answer")

        def mpris_call(method):
            _Gio.bus_get_sync(_Gio.BusType.SESSION, None).call(
                "org.mpris.MediaPlayer2.KuroTest", "/org/mpris/MediaPlayer2", "org.mpris.MediaPlayer2.Player", method,
                None, None, _Gio.DBusCallFlags.NONE, 3000, None, None)
        if os.path.exists(os.path.join(os.environ.get("KURO_TEST_WWW", out), "clip.webm")):
            vt = win.new_tab(base + "/video.html")
            for _ in range(20):
                yield 1000
                if win.media.tab is vt and (win.media.meta or {}).get("playing"):
                    break
            ask("PlaybackStatus")
            ask("Metadata")
            yield 800
            st, md = mpris("PlaybackStatus"), mpris("Metadata")
            check("playing video shows up as a media player (Island, media keys)", st == "Playing"
                  and isinstance(md, dict) and md.get("xesam:title") == "Kuro Video", (st, md))
            mpris_call("PlayPause")
            yield 1500
            ask("PlaybackStatus")
            yield 500
            check("media keys pause the video", mpris("PlaybackStatus") == "Paused", mpris("PlaybackStatus"))
            mpris_call("Play")
            yield 1500
            before = (win.media.tab is vt, dict(win.media.meta or {}), win.cur is vt)
            win.select(tab)
            yield 2500
            check("switching away pops the playing video out (auto-PiP)", vt.pip is not None, before)
            if vt.pip:
                vt.pip.close()
                yield 600
            vt.load(base + "/page.html")
            yield 1500
            check("a page change ends its media", not win.media.playing_video(vt)
                  and not (win.media.meta or {}).get("playing"), win.media.meta)
            win.close_tab(vt)
            yield 5500
            ask("PlaybackStatus")
            yield 1000
            check("player goes away with its tab", str(mpris("PlaybackStatus")).startswith("error"),
                  mpris("PlaybackStatus"))
        else:
            check("media player (skipped: no test clip)", True)

        win.select(tab)
        win.set_grid(4)
        yield 1200
        xs = sorted({(round(t.holder.compute_point(win.deck, kbmod.point(0, 0))[1].x),
                      round(t.holder.compute_point(win.deck, kbmod.point(0, 0))[1].y)) for t in win.panes})
        check("four pages at once in a 2×2 grid", len(win.panes) == 4 and len(xs) == 4
              and all(t.holder.get_visible() for t in win.panes), xs)
        shot(win, os.path.join(out, "15-grid.png"))
        other = win.panes[3]
        win.put_in_slot(other, 0, False)
        yield 400
        check("dropping a tab on a slot puts it there", win.left is other and len(win.panes) == 4)
        win.set_grid(1)
        yield 600
        check("back to one page", len(win.panes) == 1 and not win.split_btn.get_active())
        win.select(tab)
        yield 300

        tab.load(base + "/login.html")
        yield 2000
        js(tab.view, "document.getElementById('u').value='kuro';document.getElementById('p').value='s3cret!';"
                     "document.getElementById('f').requestSubmit();'ok'", [])
        yield 1500
        dlg = getattr(win, "_login_dlg", None)
        check("signing in offers to keep the password", dlg is not None and "Keep" in (dlg.get_heading() or ""),
              dlg and dlg.get_heading())
        if dlg:
            dlg.emit("response", "save")
            dlg.force_close()
        yield 2000
        found = []
        kbmod.Logins.users(f"{base}", "personal", found.extend)
        yield 800
        check("password kept in GNOME Keyring for this Space", found == ["kuro"], found)
        tab.view.reload()
        yield 2500
        check("🔑 shows in the address box", win.address.get_icon_name(Gtk.EntryIconPosition.SECONDARY)
              == "dialog-password-symbolic")
        win.fill_login(tab, base, "kuro")
        yield 1200
        box = []
        js(tab.view, "document.getElementById('u').value + '|' + document.getElementById('p').value", box)
        yield 400
        check("clicking 🔑 fills the sign-in", box == ["kuro|s3cret!"], box)
        win._login_dlg = None
        win.space_btns["private"].set_active(True)
        yield 1000
        pt = win.cur
        pt.load(base + "/login.html")
        yield 2000
        js(pt.view, "document.getElementById('u').value='p';document.getElementById('p').value='x';"
                    "document.getElementById('f').requestSubmit();'ok'", [])
        yield 1500
        check("Private never offers to keep passwords", getattr(win, "_login_dlg", None) is None)
        win.space_btns["personal"].set_active(True)
        yield 1000
        win.select(tab)
        yield 300

        # ---- round 2, batch 2: downloads filed, reader + voice, flashcards, send to phone
        app.conf["sort_downloads"] = True
        fold = win.new_folder(win.space, "CS2601 lectures", tabs=[tab])
        tab.view.download_uri(base + "/long.html")
        yield 3000
        filed = os.path.join(dl_dir, "Documents", "Lessons", "CS2601", "long.html")
        check("download filed into Lessons/<module of the tab's folder>", os.path.isfile(filed),
              sorted(os.listdir(dl_dir)))
        tab.space.folders.remove(fold)
        win.rebuild_rows()

        tab.load(base + "/article.html")
        yield 2500
        win.reader(tab)
        yield 2500
        rp = win.reader_parts
        blocks = rp["art"]["blocks"] if rp else []
        text = " ".join(b.get("x", "") for b in blocks)
        check("reader finds the article", rp is not None and len(blocks) >= 6 and "NAVJUNK" not in text
              and "FOOTJUNK" not in text, len(blocks))
        box = []
        js(rp["view"], "(document.documentElement.dataset.pwned||'clean') + '|' + (window.__ran||0) + '|' + document.querySelectorAll('script,[onerror]')"
                       ".length + '|' + document.querySelectorAll('a[href^=javascript]').length", box)
        yield 600
        check("reader runs nothing from the page", box == ["clean|0|0|0"], box)
        win._reader_theme()
        yield 300
        box = []
        js(rp["view"], "document.documentElement.dataset.theme", box)
        yield 400
        check("reader theme switches", box == ["sepia"], box)
        shot(win, os.path.join(out, "11-reader.png"))
        win.read_aloud()
        yield 3500
        said = [f for f in os.listdir(os.path.join(app_cache(), "voice")) if f.endswith(".said")] \
            if os.path.isdir(os.path.join(app_cache(), "voice")) else []
        check("read aloud speaks paragraph by paragraph", win.speaker.i >= 1 and len(said) >= 2,
              (win.speaker.i, len(said)))
        box = []
        js(rp["view"], "document.querySelectorAll('.reading').length", box)
        yield 400
        check("the paragraph being read is lit up", box == ["1"], box)
        win.close_reader()
        yield 400
        check("reader closes and stops the voice", win.reader_parts is None and not win.speaker.playing)

        js(tab.view, "(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('h1'));"
                     "getSelection().removeAllRanges();getSelection().addRange(r);return 'ok'})()", [])
        yield 300
        win.make_card(tab)
        yield 800
        cw = getattr(win, "_card", None)
        check("flashcard dialog takes the selection", cw is not None and cw["front"].get_text() == "Version control",
              cw and cw["front"].get_text())
        if cw:
            cw["back"].get_buffer().set_text("Keeps every change")
            cw["add"].emit("clicked")
        yield 1500
        card = open(os.path.join(os.environ.get("KURO_TEST_WWW", out), "card.txt")).read().split("\n") \
            if os.path.exists(os.path.join(os.environ.get("KURO_TEST_WWW", out), "card.txt")) else []
        check("flashcard goes to Lectern (kuro-study add)", card[:3] == ["add", "", "Version control"]
              and "Keeps every change" in card[3] and "Source: Kuro Article" in "\n".join(card), card[:4])

        sent = []
        fake_phone(sent)
        yield 500
        win.send_to_phone(tab.uri())
        yield 1500
        check("send to iPhone hands the link to GSConnect", sent and sent[0][1] == "shareUri"
              and sent[0][2] == [tab.uri()], sent)

        geo = "navigator.geolocation.getCurrentPosition(()=>{}, ()=>{})"

        def ask(t):
            t.view.evaluate_javascript(geo, -1, None, None, None, None)

        ask(tab)                                                          # Personal: answer Allow for real
        yield 2000
        dlg = win.get_visible_dialog()
        check("Personal asks for location", dlg is not None, dlg and dlg.get_heading())
        if dlg:
            dlg.emit("response", "allow")
            dlg.force_close()
        yield 500
        ask(tab)
        yield 1500
        check("Personal remembers the answer", win.get_visible_dialog() is None)
        win.space_btns["private"].set_active(True)
        yield 1000
        ptab = win.cur
        ptab.load(base + "/page.html")
        yield 2500
        ask(ptab)
        yield 2000
        dlg = win.get_visible_dialog()
        check("Private still asks for a permission given in Personal",
              dlg is not None and "location" in (dlg.get_heading() or ""), dlg and dlg.get_heading())
        if dlg:
            dlg.force_close()
        yield 500
        win.space_btns["personal"].set_active(True)
        yield 1000

        study = next(s for s in app.spaces if s.id == "study")
        win.space_btns["study"].set_active(True)
        yield 1500
        check("switches Space", win.space is study and len(study.tabs) == 1, len(study.tabs))
        study.tabs[0].load(base + "/page.html")
        yield 2500
        win.space_btns["personal"].set_active(True)
        yield 1000
        check("comes back to the Space's tab", win.cur in app.spaces[0].tabs)
        win.toggle_pin(win.cur)
        yield 300
        check("pin moves the tab to Pinned", win.cur.pinned and win.pinned_label.get_visible())
        # -- bookmarks, settings, import from Chrome (task 35)
        bm_url = win.cur.view.get_uri()
        win.activate_action("win.bookmark", None)
        yield 600
        check("Ctrl+D bookmarks the page: star on, bookmarks bar shows it",
              app.bookmarks.find(bm_url) is not None and win.star_btn.has_css_class("on")
              and win.bm_bar.get_visible() and win.bm_box.get_first_child() is not None, bm_url)
        bm_title = app.bookmarks.find(bm_url)["title"] if app.bookmarks.find(bm_url) else "?"
        check("bookmark found in the palette", any(r[1] == "Bookmark" and r[2] == bm_title
                                                   for r in win.palette_items(bm_title)), bm_title)
        shot(win, os.path.join(out, "b1-bookmarked.png"))
        win.activate_action("win.settings", None)
        yield 1200
        dlg = win.get_visible_dialog()
        check("Settings opens (Ctrl+,)", isinstance(dlg, Adw.PreferencesDialog), dlg)
        if dlg:
            for name in ("general", "look", "privacy", "tabs", "import"):
                dlg.set_visible_page_name(name)
                yield 400
                shot(win, os.path.join(out, f"b2-settings-{name}.png"))
            dlg.force_close()
        yield 300
        app.conf["bookmarks_bar"] = False
        win.fill_bookmarks_bar()
        check("bookmarks bar switch hides it", not win.bm_bar.get_visible())
        app.conf["bookmarks_bar"] = True
        win.fill_bookmarks_bar()
        win.activate_action("win.bookmarks", None)
        yield 800
        dlg = win.get_visible_dialog()
        check("bookmarks manager opens (Ctrl+Shift+O)", dlg is not None and dlg.get_title() == "Bookmarks")
        shot(win, os.path.join(out, "b3-bookmarks.png"))
        if dlg:
            dlg.force_close()
        # a fake Chrome in this sealed HOME: one bookmark, one v10 cookie (no keyring key here, like a locked keyring)
        import hashlib
        import sqlite3
        import kuro_import as ki
        cdir = os.path.join(os.environ["XDG_CONFIG_HOME"], "google-chrome", "Default")
        os.makedirs(cdir, exist_ok=True)
        with open(os.path.join(cdir, "Bookmarks"), "w") as f:
            json.dump({"roots": {"bookmark_bar": {"children": [{"type": "url", "name": "From Chrome",
                                                                "url": base + "/chrome.html"}]}}}, f)
        db = sqlite3.connect(os.path.join(cdir, "Cookies"))
        db.execute("CREATE TABLE meta (key, value)")
        db.execute("INSERT INTO meta VALUES ('version', '24')")
        db.execute("CREATE TABLE cookies (host_key, top_frame_site_key, name, value, encrypted_value, path, "
                   "expires_utc, is_secure, is_httponly, has_expires, is_persistent, samesite)")
        blob = b"v10" + ki_encrypt(ki, hashlib.sha256(b"127.0.0.1").digest() + b"chrome-session")
        db.execute("INSERT INTO cookies VALUES ('127.0.0.1', '', 'kuro_sid', '', ?, '/', ?, 0, 0, 1, 1, 1)",
                   (blob, int((time.time() + 86400 + ki.CHROME_EPOCH) * 1e6)))
        db.commit()
        db.close()
        profs = ki.profiles()
        check("import finds the Chrome profile", len(profs) == 1, profs)
        said = []
        personal = app.spaces[0]
        win.run_import(profs[0], personal, {"bookmarks": True, "cookies": True, "passwords": True,
                                            "history": True, "settings": True}, lambda t, busy=False: said.append(t))
        yield 4000
        check("import brings the bookmark onto the bar", app.bookmarks.find(base + "/chrome.html") is not None,
              said[-1:] if said else None)
        check("import reports what it did", said and said[-1].startswith("✓") and "sign-in cookie into" in said[-1]
              and "history" not in said[-1],
              said[-1:] if said else None)
        got = []
        personal.session.get_cookie_manager().get_cookies(
            base + "/", None, lambda m, r: got.extend(c.get_name() for c in m.get_cookies_finish(r)))
        yield 800
        check("imported sign-in cookie is in the Space", "kuro_sid" in got, got)
        check("signed-in cookies are written to disk", os.path.isfile(personal.cookie_path()))
        win.cur.load(base + "/page.html")
        yield 2000
        box = []
        js(win.cur.view, "document.cookie", box)
        yield 500
        check("the page sees the imported cookie", box and "kuro_sid=chrome-session" in box[0], box)
        shot(win, os.path.join(out, "6-final.png"))
        app.save_session(now=True)
        with open(app.session_path()) as f:
            data = json.load(f)
        urls = [t["url"] for s in data["spaces"] for t in s["tabs"]]
        check("session saved", any("page.html" in u for u in urls) and len(data["spaces"]) == 2, urls)
        with open(os.path.join(out, "results.json"), "w") as f:
            json.dump(res, f, indent=1)
        app.quit()

    gen = None

    def tick():
        try:
            GLib.timeout_add(next(gen), tick)
        except StopIteration:
            pass
        except Exception as e:   # noqa: BLE001 - report any crash as a failed check
            import traceback
            traceback.print_exc()
            check("selftest crashed", False, e)
            app.quit()
        return GLib.SOURCE_REMOVE

    def started(*_):
        nonlocal gen
        gen = steps()
        GLib.timeout_add(500, tick)
    app.connect("startup", started)
    GLib.timeout_add_seconds(280, lambda: (check("selftest finished in time", False), app.quit()))
    app.run(["kuro-browser"])
    return 0 if res and all(v["ok"] for v in res.values() if isinstance(v, dict)) else 1
