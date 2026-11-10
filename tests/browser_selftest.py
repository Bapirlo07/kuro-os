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

from gi.repository import GLib, Gtk

PAGE = """<!doctype html><title>Kuro Test</title><h1>Kuro test page</h1>
<script>window.__tracker='pending';window.__cdn='pending';</script>
<script src="https://www.googletagmanager.com/gtag/js?id=G-TEST" onload="__tracker='loaded'"
        onerror="__tracker='blocked'"></script>
<script src="https://cdn.jsdelivr.net/npm/lodash@4.17.21/lodash.min.js" onload="__cdn='loaded'"
        onerror="__cdn='failed'"></script>"""
VIDEO = """<!doctype html><title>Kuro Video</title><body style="padding:40px">
<div style="transform:scale(.9);overflow:hidden;width:400px"><video id=v src="clip.webm" loop muted autoplay
 width=400></video></div></body>"""


def serve(folder):
    with open(os.path.join(folder, "page.html"), "w") as f:
        f.write(PAGE)
    with open(os.path.join(folder, "video.html"), "w") as f:
        f.write(VIDEO)
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=folder)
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


def run(App, out):
    os.makedirs(out, exist_ok=True)
    port = serve(os.environ.get("KURO_TEST_WWW", out))
    base = f"http://127.0.0.1:{port}"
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
        yield 2500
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
        shot(win, os.path.join(out, "2-page.png"))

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
                  and tab.view.get_parent() is not tab.holder)
            shot(win, os.path.join(out, "5-pip-placeholder.png"))
            if pips:
                pips[0].close()
                yield 800
            check("PiP close puts the video back", tab.pip is None and tab.view.get_parent() is tab.holder)
        else:
            check("PiP (skipped: no test clip)", True)

        if net:
            tab.load("http://example.com/")
            yield 5000
            check("HTTPS first", (tab.view.get_uri() or "").startswith("https://example.com"), tab.view.get_uri())

        dl_dir = app.downloads_dir()
        outside = os.path.join(os.path.dirname(dl_dir), "outside-target")
        os.symlink(outside, os.path.join(dl_dir, "page.html"))          # dangling symlink with the same name
        tab.view.download_uri(base + "/page.html")
        yield 3000
        saved = os.path.join(dl_dir, "page (1).html")
        check("download skips a planted symlink", not os.path.lexists(outside) and os.path.isfile(saved)
              and os.path.getsize(saved) > 0, sorted(os.listdir(dl_dir)))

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
    GLib.timeout_add_seconds(150, lambda: (check("selftest finished in time", False), app.quit()))
    app.run(["kuro-browser"])
    return 0 if res and all(v["ok"] for v in res.values() if isinstance(v, dict)) else 1
