"""Kuro Browser: Chrome import + bookmarks + stay-signed-in, against a FAKE Chrome profile made here (never the real
one). Builds Bookmarks / AccountBookmarks / History / Preferences / Cookies / Login Data the way Chrome writes them,
encrypting with Chrome's v10 scheme and a v11 test key, then checks what kuro_import reads and what the browser
does with it. No window, no network, no keyring."""
import ctypes
import hashlib
import importlib.machinery
import importlib.util
import json
import os
import sqlite3
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
APPDIR = os.path.join(HERE, "..", "apps", "browser")
sys.path.insert(0, APPDIR)
os.environ["KURO_BROWSER_HOME"] = tempfile.mkdtemp(prefix="kuro-browser-import-")
import kuro_import as ki  # noqa: E402

loader = importlib.machinery.SourceFileLoader("kuro_browser", os.path.join(APPDIR, "kuro-browser"))
spec = importlib.util.spec_from_loader("kuro_browser", loader)
kb = importlib.util.module_from_spec(spec)
loader.exec_module(kb)
fails = 0


def eq(got, want, what):
    global fails
    if got != want:
        fails += 1
        print(f"✘ {what}: got {got!r}, want {want!r}")
    else:
        print(f"✓ {what}")


def encrypt(key, plain):
    lib = ki._crypto()
    lib.EVP_EncryptInit_ex.argtypes = [ctypes.c_void_p] * 3 + [ctypes.c_char_p] * 2
    lib.EVP_EncryptUpdate.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int),
                                      ctypes.c_char_p, ctypes.c_int]
    lib.EVP_EncryptFinal_ex.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int)]
    ctx = lib.EVP_CIPHER_CTX_new()
    out, tail = ctypes.create_string_buffer(len(plain) + 32), ctypes.create_string_buffer(32)
    n1, n2 = ctypes.c_int(0), ctypes.c_int(0)
    lib.EVP_EncryptInit_ex(ctx, lib.EVP_aes_128_cbc(), None, key, b" " * 16)
    lib.EVP_EncryptUpdate(ctx, out, ctypes.byref(n1), plain, len(plain))
    lib.EVP_EncryptFinal_ex(ctx, tail, ctypes.byref(n2))
    lib.EVP_CIPHER_CTX_free(ctx)
    return out.raw[:n1.value] + tail.raw[:n2.value]


def chrome_us(unix):
    return int((unix + ki.CHROME_EPOCH) * 1e6)


# ---------------------------------------------------------------- a fake Chrome
cfg = tempfile.mkdtemp(prefix="fake-config-")
root = os.path.join(cfg, "google-chrome")
prof = os.path.join(root, "Default")
os.makedirs(prof)
os.makedirs(os.path.join(root, "System Profile"))
json.dump({"profile": {"info_cache": {"Default": {"name": "Tester"}}}}, open(os.path.join(root, "Local State"), "w"))


def bm(name, url):
    return {"type": "url", "name": name, "url": url}


json.dump({"roots": {"bookmark_bar": {"children": [bm("Mail", "https://mail.example/"),
                                                   {"type": "folder", "name": "Uni", "children": [
                                                       bm("Moodle", "https://moodle.example/")]},
                                                   bm("Bad", "javascript:alert(1)")]},
                     "other": {"children": [bm("Recipe", "https://food.example/")]}, "synced": {"children": []}}},
          open(os.path.join(prof, "Bookmarks"), "w"))
json.dump({"roots": {"bookmark_bar": {"children": [bm("Mail again", "https://mail.example/"),
                                                   {"type": "folder", "name": "Uni", "children": [
                                                       bm("Timetable", "https://tt.example/")]}]},
                     "other": {"children": []}, "synced": {"children": [bm("Phone", "https://m.example/")]}}},
          open(os.path.join(prof, "AccountBookmarks"), "w"))
json.dump({"default_search_provider_data": {"template_url_data": {
    "url": "{google:baseURL}search?q={searchTerms}&{google:RLZ}{google:originalQueryForSuggestion}sourceid=chrome"}},
    "session": {"restore_on_startup": 1}, "homepage": "https://home.example/", "homepage_is_newtabpage": False,
    "webkit": {"webprefs": {"default_font_size": 18}}}, open(os.path.join(prof, "Preferences"), "w"))

h = sqlite3.connect(os.path.join(prof, "History"))
h.execute("CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, typed_count "
          "INTEGER, last_visit_time INTEGER, hidden INTEGER)")
now = time.time()
h.executemany("INSERT INTO urls (url, title, visit_count, last_visit_time, hidden) VALUES (?,?,?,?,?)",
              [("https://mail.example/", "Inbox", 40, chrome_us(now - 60), 0),
               ("chrome://settings/", "Settings", 3, chrome_us(now), 0),
               ("https://hidden.example/", "x", 1, chrome_us(now), 1)])
h.commit()
h.close()

KEY = ki.derive_key(b"test-keyring-secret")
c = sqlite3.connect(os.path.join(prof, "Cookies"))
c.execute("CREATE TABLE meta (key TEXT, value TEXT)")
c.execute("INSERT INTO meta VALUES ('version', '24')")
c.execute("CREATE TABLE cookies (creation_utc INTEGER, host_key TEXT, top_frame_site_key TEXT, name TEXT, value TEXT,"
          " encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, "
          "last_access_utc INTEGER, has_expires INTEGER, is_persistent INTEGER, priority INTEGER, samesite INTEGER, "
          "source_scheme INTEGER, source_port INTEGER, last_update_utc INTEGER, source_type INTEGER, "
          "has_cross_site_ancestor INTEGER)")


def cookie(host, name, plain, key=KEY, prefix=b"v11", exp=now + 86400 * 30, top="", samesite=-1, secure=1):
    blob = prefix + encrypt(key, hashlib.sha256(host.encode()).digest() + plain.encode())
    c.execute("INSERT INTO cookies (host_key, top_frame_site_key, name, value, encrypted_value, path, expires_utc, "
              "is_secure, is_httponly, has_expires, is_persistent, samesite) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
              (host, top, name, "", blob, "/", chrome_us(exp), secure, 1, 1, 1, samesite))


cookie(".mail.example", "SID", "signed-in-value", samesite=1)
cookie("accounts.mail.example", "__Host-GAPS", "host-only")
cookie(".old.example", "gone", "x", exp=now - 10)
cookie(".embed.example", "chips", "x", top="https://site.example")
cookie(".v10.example", "legacy", "peanut-value", key=ki.V10_KEY, prefix=b"v10")
cookie(".wrongkey.example", "bad", "x", key=ki.derive_key(b"other"))
c.commit()
c.close()

for fname, rows in (("Login Data", [("https://mail.example/login", "me", "pw1", 0),
                                    ("https://never.example/", "x", "nope", 1)]),
                    ("Login Data For Account", [("https://shop.example/a", "buyer", "pw2", 0),
                                                ("https://mail.example/other", "me", "pw1", 0)])):
    db = sqlite3.connect(os.path.join(prof, fname))
    db.execute("CREATE TABLE logins (origin_url TEXT, username_value TEXT, password_value BLOB, "
               "blacklisted_by_user INTEGER)")
    db.executemany("INSERT INTO logins VALUES (?,?,?,?)",
                   [(u, n, b"v11" + encrypt(KEY, p.encode()), b) for u, n, p, b in rows])
    db.commit()
    db.close()

# ---------------------------------------------------------------- kuro_import reads it right
ps = ki.profiles(cfg)
eq([(p.browser, p.name) for p in ps], [("Google Chrome", "Tester")], "finds the profile, skips System Profile")
p = ps[0]
b = p.bookmarks()
eq([n.get("url") or n["title"] for n in b["bar"]], ["https://mail.example/", "Uni"],
   "bar: both files merged, duplicate + javascript: dropped")
eq([n["title"] for n in b["bar"][1]["children"]], ["Moodle", "Timetable"], "same-name folders merged")
eq([n["title"] for n in b["other"]], ["Recipe", "Mobile bookmarks"], "other + mobile")
hist = p.history()
eq([u for u, *_ in hist], ["https://mail.example/"], "history: web pages only, hidden skipped")
eq(abs(hist[0][3] - (now - 60)) < 2, True, "history time converted from Chrome's 1601 clock")
st = p.settings()
eq(st["search"], "https://www.google.com/search?q=%s&sourceid=chrome", "search template converted")
eq((st["home"], st["font_size"], st["startup"]), ("https://home.example/", 18, "restore"), "home, font, startup")
eq(ki.search_template("https://x.example/?q=foo"), "", "template without {searchTerms} refused")
ck = {x["name"]: x for x in p.cookies(KEY)}
eq(sorted(ck), ["SID", "__Host-GAPS", "legacy"], "cookies: expired, partitioned, wrong-key ones left out")
eq(ck["SID"]["value"], "signed-in-value", "v11 cookie decrypted, sha256(host) prefix removed")
eq(ck["legacy"]["value"], "peanut-value", "v10 cookie decrypted")
eq((ck["SID"]["domain"], ck["SID"]["samesite"], ck["SID"]["httponly"]), (".mail.example", "lax", True),
   "cookie flags kept")
eq(sorted(x["name"] for x in p.cookies(None)), ["legacy"], "no keyring key: only v10 cookies")
eq(sorted(p.passwords(KEY)), [("https://mail.example", "me", "pw1"), ("https://shop.example", "buyer", "pw2")],
   "passwords: both files, origin only, never-save + duplicate skipped")
eq(p.passwords(ki.derive_key(b"other")), [], "wrong key: no passwords")
eq(ki.decrypt(b"v99garbage", KEY), None, "unknown format ignored")

# ---------------------------------------------------------------- the browser side
store = kb.Bookmarks(os.path.join(os.environ["KURO_BROWSER_HOME"], "bm.json"))
eq(store.add("https://a.example/", "A"), True, "add bookmark")
eq(store.add("https://a.example/", "A"), False, "no duplicate")
eq(store.merge(b), 5, "merge: 5 new from Chrome")
eq(store.merge(b), 0, "merge again: nothing new")
eq(store.find("https://tt.example/")["title"], "Timetable", "find inside a folder")
eq(kb.Bookmarks(store.path).count(), 6, "saved and loaded back")
eq(store.search("moodle", 3)[0][0]["url"], "https://moodle.example/", "search")
eq(store.edit("https://a.example/", "Renamed", "https://b.example/"), True, "edit")
eq(store.remove("https://b.example/"), True, "remove")
eq(kb.Bookmarks.clean([{"title": "x", "url": "javascript:1"}, "junk", {"children": "no"}]), [],
   "junk in bookmarks.json is dropped")
hdb = kb.History(os.path.join(os.environ["KURO_BROWSER_HOME"], "h.sqlite"))
hdb.add("https://mail.example/", "Mine")
hdb.import_rows(hist)
eq(hdb.db.execute("SELECT count, title FROM visits").fetchall(), [(40, "Mine")], "history merge keeps higher count")
hdb.clear()
eq(hdb.db.execute("SELECT count(*) FROM visits").fetchone()[0], 0, "clear history")
sc = kb.soup_cookie(ck["SID"], now)
eq((sc.get_name(), sc.get_value(), sc.get_domain(), sc.get_secure(), sc.get_http_only()),
   ("SID", "signed-in-value", ".mail.example", True, True), "Soup cookie built")
eq(sc.get_same_site_policy(), kb.Soup.SameSitePolicy.LAX, "same-site kept")
eq(kb.soup_cookie(dict(ck["SID"], expires=now - 5), now), None, "expired cookie not added")
eq(kb.menu_label("a_b"), "a__b", "menu labels keep underscores")

# stay signed in: a Space writes cookies to disk and they come back in a new session (= after a restart)
from gi.repository import GLib  # noqa: E402


class FakeApp:
    conf = kb.load_config()

    def on_download(self, *a):
        pass

    def _bar_message(self, *a):
        pass


loop = GLib.MainLoop()
sp = kb.Space(FakeApp(), {"id": "personal", "name": "Personal"})
cm = sp.session.get_cookie_manager()
cm.add_cookie(sc, None, lambda m, r: (m.add_cookie_finish(r), loop.quit()))
GLib.timeout_add_seconds(10, loop.quit)
loop.run()
eq(os.path.isfile(sp.cookie_path()), True, "cookies.sqlite written for the Space")
again = kb.Space(FakeApp(), {"id": "personal", "name": "Personal"}).session.get_cookie_manager()
got = []
again.get_all_cookies(None, lambda m, r: (got.extend(c.get_name() for c in m.get_all_cookies_finish(r)), loop.quit()))
loop.run()
eq(got, ["SID"], "cookie still there in a fresh session (survives a restart)")
priv = kb.Space(FakeApp(), {"id": "private", "name": "Private", "private": True})
eq(priv.session.is_ephemeral(), True, "Private keeps nothing")
eq(os.path.exists(os.path.join(kb.DATA_DIR, "spaces", "private")), False, "no Private folder on disk")
FakeApp.conf = dict(kb.load_config(), keep_signed_in=False)
off = kb.Space(FakeApp(), {"id": "study", "name": "Study"})
eq(os.path.isfile(off.cookie_path()), False, "stay signed in off: no cookie file")

print("browser import tests:", "FAILED" if fails else "ok", flush=True)
os._exit(1 if fails else 0)      # skip WebKit's teardown of live network sessions at exit (it can abort)
