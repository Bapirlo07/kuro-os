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
print("browser unit tests:", "FAILED" if fails else "ok")
sys.exit(1 if fails else 0)
