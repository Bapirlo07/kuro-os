"""Kuro Browser fast tests: address-bar parsing, focus / https / shield rules, download names, and that the
built-in blocklist compiles in WebKit. No window, no network."""
import importlib.machinery
import importlib.util
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "apps", "browser", "kuro-browser")
os.environ["KURO_BROWSER_HOME"] = tempfile.mkdtemp(prefix="kuro-browser-unit-")
loader = importlib.machinery.SourceFileLoader("kuro_browser", SRC)
spec = importlib.util.spec_from_loader("kuro_browser", loader)
kb = importlib.util.module_from_spec(spec)
loader.exec_module(kb)
fails = 0


def eq(got, want, what):
    global fails
    if got != want:
        fails += 1
        print(f"✘ {what}: got {got!r}, want {want!r}")


S = "https://s/?q=%s"
eq(kb.to_url("example.com", S), "https://example.com", "bare domain → https")
eq(kb.to_url("example.com/a?b=1", S), "https://example.com/a?b=1", "domain with path")
eq(kb.to_url("localhost:8000", S), "http://localhost:8000", "localhost:port → http")
eq(kb.to_url("192.168.1.10/admin", S), "http://192.168.1.10/admin", "LAN ip → http")
eq(kb.to_url("https://x.org", S), "https://x.org", "full url as-is")
eq(kb.to_url("kuro://newtab", S), "kuro://newtab", "kuro page")
eq(kb.to_url("how to cook rice", S), "https://s/?q=how+to+cook+rice", "words → search")
eq(kb.to_url("python", S), "https://s/?q=python", "single word → search")
eq(kb.to_url("re: hello", S), "https://s/?q=re%3A+hello", "colon text → search")
eq(kb.to_url("   ", S), None, "blank")
eq(kb.site_match("en.wikipedia.org", ["wikipedia.org"]), True, "subdomain allowed")
eq(kb.site_match("notwikipedia.org", ["wikipedia.org"]), False, "lookalike not allowed")
eq(kb.focus_allows("kuro://newtab", []), True, "own pages always open")
eq(kb.focus_allows("https://youtube.com/", ["wikipedia.org"]), False, "other sites blocked")
eq(kb.https_upgrade("http://example.com/x"), "https://example.com/x", "upgrade")
eq(kb.https_upgrade("http://localhost:3000/"), None, "local stays http")
eq(kb.https_upgrade("http://10.0.0.1/"), None, "ip stays http")
eq(kb.https_upgrade("https://a.com"), None, "already https")
r = kb.shield_rules([{"a": 1}], ["b.com", " ", "a.com"])
eq(r[-1]["trigger"]["if-domain"], ["*a.com", "*b.com"], "shield exceptions last, sorted")
eq(kb.shield_rules([{"a": 1}], []), [{"a": 1}], "no exceptions")
d = tempfile.mkdtemp()
open(os.path.join(d, "f.pdf"), "w").close()
eq(os.path.basename(kb.unique_path(d, "f.pdf")), "f (1).pdf", "download never overwrites")
eq(os.path.basename(kb.unique_path(d, "../../etc/passwd")), "passwd", "download name can't escape")
outside = os.path.join(tempfile.mkdtemp(), "planted")
os.symlink(outside, os.path.join(d, "evil.txt"))                    # dangling: points outside Downloads
got = kb.unique_path(d, "evil.txt")
eq((os.path.basename(got), os.path.lexists(outside)), ("evil (1).txt", False), "dangling symlink is skipped")
eq(os.path.islink(got) or not os.path.isfile(got), False, "name is reserved as a real empty file")
eq(os.path.basename(kb.unique_path(d, "..")), "download", "'..' is not a name")

with open(os.path.join(HERE, "..", "apps", "browser", "blocklist.json")) as f:
    rules = json.load(f)
eq(isinstance(rules, list) and len(rules) > 50, True, "blocklist has rules")

# top bar helpers
eq(kb.site_key("www.bbc.co.uk"), "bbc.co.uk", "site key: two-part suffix")
eq(kb.site_key("a.b.google.com"), "google.com", "site key: plain")
tm = kb.TrackerMatch(rules)
eq(tm.blocked("https://www.googletagmanager.com/gtag/js?id=G-1", "news.example.com"), True,
   "tracker counted on another site")
eq(tm.blocked("https://www.googletagmanager.com/gtag/js", "www.googletagmanager.com"), False,
   "third-party-only rule ignores the site itself")
eq(tm.blocked("https://cdn.jsdelivr.net/npm/x.js", "example.com"), False, "ordinary CDN not counted")
eq(len(tm.rules) > 50, True, "matcher reads the blocklist")
rd = kb.TrackerMatch([{"trigger": {"url-filter": "ads", "if-domain": ["*shop.com"]}, "action": {"type": "block"}}])
eq((rd.blocked("https://x.net/ads.js", "www.shop.com"), rd.blocked("https://x.net/ads.js", "news.com")),
   (True, False), "if-domain respected")
red = bytes([230, 30, 40, 255] * 64)
eq(kb.icon_colour(red, 8, 8, 32) is not None and kb.icon_colour(red, 8, 8, 32)[0] > 0.8, True, "icon colour: red")
grey = bytes([128, 128, 128, 255] * 64)
eq(kb.icon_colour(grey, 8, 8, 32), None, "icon colour: grey gives none")
clear = bytes([230, 30, 40, 0] * 64)
eq(kb.icon_colour(clear, 8, 8, 32), None, "icon colour: see-through gives none")
eq((kb.vivid(1, 1, 1), kb.vivid(0.02, 0.02, 0.03), kb.vivid(0.1, 0.4, 0.9)), (False, False, True), "vivid")
for k in ("bar_wallpaper", "bar_tint", "bar_autohide"):
    eq(kb.DEFAULTS[k], True, f"default {k}")

# round 2, batch 1
eq(kb.fuzzy_score("gh", "GitHub") > kb.fuzzy_score("gh", "Lightning"), True, "fuzzy: word start wins")
eq(kb.fuzzy_score("split", "Split view on / off") > 3, True, "fuzzy: whole word")
eq(kb.fuzzy_score("xyz", "GitHub"), 0.0, "fuzzy: no match")
eq(kb.fuzzy_score("", "anything"), 1.0, "fuzzy: empty query")
eq((kb.human_bytes(512), kb.human_bytes(1536 * 2**20), kb.human_bytes(250 * 2**20)), ("512 B", "1.5 GB", "250 MB"),
   "human bytes")
fake = tempfile.mkdtemp()
for pid, ppid, pages in ((10, 1, 100), (11, 10, 50), (12, 11, 25), (13, 1, 999)):
    os.makedirs(f"{fake}/{pid}")
    open(f"{fake}/{pid}/stat", "w").write(f"{pid} (web (x) proc) S {ppid} 0 0")
    open(f"{fake}/{pid}/statm", "w").write(f"0 {pages} 0")
eq(kb.process_tree_rss(10, fake), 175 * os.sysconf("SC_PAGE_SIZE"), "memory of a process tree")
open(f"{fake}/11/smaps_rollup", "w").write("Rss: 900 kB\nPss: 7 kB\n")
eq(kb.process_tree_rss(10, fake), 125 * os.sysconf("SC_PAGE_SIZE") + 7 * 1024, "shared memory counted once (Pss)")
eq(kb.DEFAULTS["sleep_minutes"], 20, "tabs sleep after 20 minutes")

# round 2, batch 2
art = {"title": "<T>", "site": "s", "blocks": [{"t": "P", "h": "hi <img src=x onerror=alert(1)><script>x()</script>",
                                                "x": "hi"}]}
page = kb.reader_html(art)
eq(("<script>x()" in page, "onerror=" in page, "&lt;T&gt;" in page, "Content-Security-Policy" in page),
   (False, False, True, True), "reader page: no scripts, no handlers, escaped title, CSP")
ch = kb.speech_chunks([{"t": "H2", "x": "Title"}, {"t": "PRE", "x": "code"},
                       {"t": "P", "x": ("A sentence that goes on for a while. " * 20).strip()}])
eq(ch[0], (0, "Title"), "speech: heading first")
eq(all(i != 1 for i, _ in ch), True, "speech: code skipped")
eq(all(len(t) <= 400 for _, t in ch) and len(ch) >= 3, True, "speech: long paragraph cut at sentence ends")

# round 2, batch 3
eq((kb.safe_selector("div.ad > span"), kb.safe_selector("a{}b"), kb.safe_selector("x;@import url(e)"),
    kb.safe_selector("#\\31 23")), ("div.ad > span", None, None, "#\\31 23"), "zap selectors: no breaking out")
eq(kb.site_patterns("www.bbc.co.uk"), ["*://bbc.co.uk/*", "*://*.bbc.co.uk/*"], "site patterns")
eq((kb.hex_rgb("#FF0000"), kb.hex_rgb("nope")), ((1.0, 0.0, 0.0), (0.88, 0.11, 0.18)), "hex colours")
eq("--acc:#3B82F6" in kb.page("t", "b", "#3B82F6") and "--acc:</style>" not in kb.page("t", "b", "</style>"), True,
   "Kuro pages take the Space colour, and only a real colour")
eq(kb.SPACE_ACCENTS, {"personal": "#E11D2E", "study": "#3B82F6", "private": "#8B5CF6"}, "Space colours")

# round 2, batch 4
import kuro_adblock as ab  # noqa: E402
sample = """[Adblock Plus 2.0]
! comment
||ads.example.com^
||track.example.net^$third-party,script
@@||ads.example.com/ok.js
/banner/*/ad.gif|
|https://x.test/pop$popup
||regex.test^$csp=script-src 'none'
/^https?:\\/\\/evil/
##.ad-box
##div[id^="ad-"]
##.x:has(.y)
news.example.com##.sponsor
example.org#@#.ad-box
##.ad-box2
"""
arules, doms = ab.convert(sample)
eq([r["action"]["type"] for r in arules][-1], "ignore-previous-rules", "exceptions come last")
eq(any("|" in r["trigger"]["url-filter"] for r in arules), False, "no alternation in WebKit regexes")
eq(any("csp" in json.dumps(r) or "evil" in json.dumps(r) for r in arules), False, "unsupported filters skipped")
gen = [r for r in arules if r["action"]["type"] == "css-display-none" and r["trigger"].get("if-domain") is None]
eq(gen[0]["action"]["selector"], '.ad-box, div[id^="ad-"], .ad-box2', "generic hiding grouped, :has skipped")
eq(doms, ["ads.example.com"], "outright-blocked domains collected")
eq(ab.blocked_domain("cdn.ads.example.com", set(doms)), True, "subdomain of a blocked domain")
import re as _re  # noqa: E402
eq(all(_re.compile(r["trigger"]["url-filter"]) for r in arules), True, "every url-filter is a real regex")
eq(kb.grid_rects(3, 100, 50, 0), [(0, 0, 50, 50), (50, 0, 50, 25.0), (50, 25.0, 50, 25.0)], "grid of three")
eq(len(kb.grid_rects(4, 100, 100)), 4, "grid of four")
eq((kb.login_origin("https://Acc.Example.com/login?x"), kb.login_origin("http://example.com/"),
    kb.login_origin("http://127.0.0.1:8000/a")), ("https://acc.example.com", None, "http://127.0.0.1:8000"),
   "sign-ins only on https (or this machine)")
tmd = kb.TrackerMatch([], ["doubleclick.net"])
eq((tmd.blocked("https://x.doubleclick.net/a.js", "news.com"), tmd.blocked("https://doubleclick.net/", "doubleclick.net")),
   (True, False), "list domains counted only as third parties")

from gi.repository import GLib, WebKit  # noqa: E402

loop = GLib.MainLoop()
result = {}


def saved(store, res):
    try:
        result["ok"] = store.save_finish(res) is not None
    except GLib.Error as e:
        result["err"] = e.message
    loop.quit()


store = WebKit.UserContentFilterStore.new(tempfile.mkdtemp())
store.save("t", GLib.Bytes.new(json.dumps(kb.shield_rules(rules, ["x.com"])).encode()), None, saved)
GLib.timeout_add_seconds(30, loop.quit)
loop.run()
eq(result, {"ok": True}, "blocklist compiles in WebKit")
result.clear()
store.save("t2", GLib.Bytes.new(json.dumps(ab.convert(sample)[0]).encode()), None, saved)
loop.run()
eq(result, {"ok": True}, "converted EasyList-style rules compile in WebKit")
# KuroLink against the real Kuro Bar schema (memory backend): 2026-11-10 it crashed on start because
# Gio.Settings has no .settings_schema attribute (only .props.settings_schema) and no test had the schema.
import subprocess  # noqa: E402
from gi.repository import Gio  # noqa: E402
sd = tempfile.mkdtemp()
subprocess.run(["glib-compile-schemas", "--targetdir", sd,
                os.path.join(os.path.dirname(SRC), "../../bar/bapirlo-bar@bapirlo-os/schemas")], check=True)
src = Gio.SettingsSchemaSource.new_from_directory(sd, None, False)
bar = Gio.Settings.new_full(src.lookup("org.gnome.shell.extensions.bapirlo-bar", False),
                            Gio.memory_settings_backend_new(), None)
kb.ext_settings = lambda *a: bar
link = kb.KuroLink()
eq(link.bar is bar, True, "KuroLink keeps the Kuro Bar settings")
eq(link.focus_on(), bar.get_string("focus-phase") == "focus", "KuroLink reads focus-phase")
link.focus_end()
seen = []
link.connect("focus-changed", lambda *_: seen.append(1))
bar.set_string("focus-phase", "focus")
eq(link.focus_on(), True, "KuroLink sees focus start")
eq(len(seen) >= 1, True, "KuroLink emits focus-changed")
print("browser unit tests:", "FAILED" if fails else "ok")
sys.exit(1 if fails else 0)
