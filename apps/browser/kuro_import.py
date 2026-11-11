"""Kuro Browser: read a Chrome / Chromium / Brave profile on this machine so it can be brought over.

Everything here only READS the other browser's files (each database is copied to a private temp file first, so a
running Chrome is never disturbed). Nothing is sent anywhere. Saved passwords and cookies are encrypted by Chrome
with a key it keeps in GNOME Keyring ("Chrome Safe Storage"); we ask the keyring for that key the same way Chrome
does, and decrypt with the system's libcrypto (OpenSSL) through ctypes, so no extra Python packages are needed.

  profiles()                         [Profile] found under ~/.config (Chrome, Chromium, Brave, Edge, Vivaldi)
  Profile.bookmarks()                {"bar": [...], "other": [...]}  nodes: {"title", "url"} or {"title", "children"}
  Profile.history(limit)             [(url, title, visit_count, last_visit_unix)]
  Profile.settings()                 {"search": template with %s, "startup": "restore"|"newtab"|"urls",
                                      "startup_urls": [...], "home": url or "", "font_size": int or None}
  Profile.cookies(key)               [dict] ready for WebKit (name, value, domain, path, expires, secure, ...)
  Profile.passwords(key)             [(origin, username, password)]
  safe_storage_key(profile)          the AES key, or None when the keyring has none / is locked
"""
import ctypes
import ctypes.util
import hashlib
import json
import os
import shutil
import sqlite3
import tempfile
import time
from urllib.parse import urlsplit

BROWSERS = [  # (name, folder under ~/.config, keyring "application" attribute)
    ("Google Chrome", "google-chrome", "chrome"),
    ("Google Chrome Beta", "google-chrome-beta", "chrome"),
    ("Chromium", "chromium", "chromium"),
    ("Brave", "BraveSoftware/Brave-Browser", "brave"),
    ("Microsoft Edge", "microsoft-edge", "chromium"),
    ("Vivaldi", "vivaldi", "chrome"),
]
CHROME_EPOCH = 11644473600          # seconds from 1601-01-01 (Chrome's clock) to 1970-01-01


def chrome_time(us):
    """Chrome timestamps are microseconds since 1601; 0 means 'none'."""
    try:
        us = int(us or 0)
    except (TypeError, ValueError):
        return 0
    return us / 1e6 - CHROME_EPOCH if us > 0 else 0


class Profile:
    def __init__(self, browser, app_attr, path, name):
        self.browser, self.app_attr, self.path, self.name = browser, app_attr, path, name

    @property
    def label(self):
        return f"{self.browser} — {self.name}"

    def __repr__(self):
        return f"Profile({self.label!r}, {self.path!r})"

    # -- helpers
    def _file(self, name):
        p = os.path.join(self.path, name)
        return p if os.path.isfile(p) else None

    def _query(self, name, sql, args=()):
        """Rows from one of the profile's SQLite files, read from a private copy (Chrome may have it open)."""
        src = self._file(name)
        if not src:
            return []
        d = tempfile.mkdtemp(prefix="kuro-import-")
        try:
            dst = os.path.join(d, "db")
            shutil.copyfile(src, dst)
            for ext in ("-wal", "-journal"):
                if os.path.isfile(src + ext):
                    shutil.copyfile(src + ext, dst + ext)
            con = sqlite3.connect(f"file:{dst}?mode=ro", uri=True)
            try:
                return con.execute(sql, args).fetchall()
            finally:
                con.close()
        except (OSError, sqlite3.Error):
            return []
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def _json(self, name):
        p = self._file(name)
        if not p:
            return {}
        try:
            with open(p, encoding="utf-8") as f:
                data = json.load(f)
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    # -- what can be brought over
    def bookmarks(self):
        def conv(node, depth=0):
            if not isinstance(node, dict) or depth > 40:
                return None
            title = str(node.get("name") or "")[:300]
            if node.get("type") == "url":
                url = str(node.get("url") or "")
                return {"title": title or url, "url": url} if url.startswith(("http://", "https://", "file:")) \
                    else None
            kids = [c for c in (conv(k, depth + 1) for k in node.get("children") or []) if c]
            return {"title": title or "Folder", "children": kids}

        bar, other, synced = [], [], []
        # "Bookmarks" = this computer; "AccountBookmarks" = the ones kept with your Google account (newer Chrome)
        for name in ("Bookmarks", "AccountBookmarks"):
            roots = self._json(name).get("roots", {})
            for key, into in (("bookmark_bar", bar), ("other", other), ("synced", synced)):
                into += (conv(roots.get(key)) or {"children": []})["children"]
        return {"bar": dedupe(bar), "other": dedupe(other) + (
            [{"title": "Mobile bookmarks", "children": dedupe(synced)}] if synced else [])}

    def history(self, limit=20000):
        rows = self._query("History", "SELECT url, title, visit_count, last_visit_time FROM urls WHERE hidden = 0 "
                                      "ORDER BY last_visit_time DESC LIMIT ?", (int(limit),))
        return [(u, t or "", int(c or 0), chrome_time(lv)) for u, t, c, lv in rows
                if isinstance(u, str) and u.startswith(("http://", "https://"))]

    def settings(self):
        prefs = self._json("Preferences")
        out = {"search": "", "startup": "restore", "startup_urls": [], "home": "", "font_size": None}
        tpl = (((prefs.get("default_search_provider_data") or {}).get("template_url_data") or {}).get("url") or "")
        if prefs:       # no template saved = Chrome's own default, Google
            out["search"] = search_template(tpl) or "https://www.google.com/search?q=%s"
        sess = prefs.get("session") or {}
        mode = sess.get("restore_on_startup")
        out["startup"] = {1: "restore", 4: "urls", 5: "newtab"}.get(mode, "newtab" if mode is not None else "newtab")
        out["startup_urls"] = [u for u in sess.get("startup_urls") or [] if isinstance(u, str)
                               and u.startswith(("http://", "https://"))][:20]
        home = prefs.get("homepage")
        if isinstance(home, str) and home.startswith(("http://", "https://")) and not prefs.get("homepage_is_newtabpage"):
            out["home"] = home
        fs = ((prefs.get("webkit") or {}).get("webprefs") or {}).get("default_font_size")
        if isinstance(fs, int) and 6 <= fs <= 72:
            out["font_size"] = fs
        return out

    def cookies(self, key, now=None):
        """Cookies that are still valid. Partitioned (third-party, CHIPS) cookies are left behind."""
        now = now or time.time()
        ver = self._query("Cookies", "SELECT value FROM meta WHERE key = 'version'")
        try:
            hashed = int(ver[0][0]) >= 24 if ver else False      # newer Chrome puts sha256(host) before the value
        except (TypeError, ValueError):
            hashed = False
        rows = self._query("Cookies", "SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, "
                                      "is_httponly, has_expires, is_persistent, samesite, top_frame_site_key "
                                      "FROM cookies")
        out = []
        for host, name, value, enc, path, exp, secure, httponly, has_exp, persistent, samesite, top in rows:
            if top or not host or not isinstance(name, str):
                continue
            if enc:
                plain = decrypt(enc, key)
                if plain is None:
                    continue
                if hashed and len(plain) >= 32 and plain[:32] == hashlib.sha256(host.encode()).digest():
                    plain = plain[32:]
                try:
                    value = plain.decode("utf-8")
                except UnicodeDecodeError:
                    continue
            expires = chrome_time(exp) if (has_exp and persistent) else 0
            if expires and expires <= now:
                continue
            out.append({"domain": host, "name": name, "value": value or "", "path": path or "/",
                        "expires": expires, "secure": bool(secure), "httponly": bool(httponly),
                        "samesite": {0: "none", 1: "lax", 2: "strict"}.get(samesite, "")})
        return out

    def passwords(self, key):
        rows = []
        for name in ("Login Data", "Login Data For Account"):    # this computer + kept with your Google account
            rows += self._query(name, "SELECT origin_url, username_value, password_value FROM logins "
                                      "WHERE blacklisted_by_user = 0")
        out, seen = [], set()
        for url, user, enc in rows:
            try:
                u = urlsplit(url or "")
            except ValueError:
                continue
            if u.scheme not in ("http", "https") or not u.hostname or not enc:
                continue
            plain = decrypt(enc, key)
            if plain is None:
                continue
            try:
                pw = plain.decode("utf-8")
            except UnicodeDecodeError:
                continue
            origin = f"{u.scheme}://{u.netloc.lower()}"
            if pw and (origin, user) not in seen:
                seen.add((origin, user))
                out.append((origin, user or "", pw))
        return out


def dedupe(nodes):
    """Same bookmark twice (in both Chrome files) only once; folders with the same name are merged."""
    out, urls, folders = [], set(), {}
    for n in nodes:
        if "url" in n:
            if n["url"] not in urls:
                urls.add(n["url"])
                out.append(n)
        elif n["title"] in folders:
            folders[n["title"]]["children"] = dedupe(folders[n["title"]]["children"] + n["children"])
        else:
            folders[n["title"]] = n = {"title": n["title"], "children": dedupe(n["children"])}
            out.append(n)
    return out


def search_template(url):
    """Chrome's search URL ({searchTerms}, {google:...} fields) as a Kuro template with %s, or '' if unusable."""
    if not isinstance(url, str) or "{searchTerms}" not in url:
        return ""
    url = url.replace("{google:baseURL}", "https://www.google.com/")
    out, i = "", 0
    while i < len(url):
        if url[i] == "{":
            j = url.find("}", i)
            if j < 0:
                break
            field = url[i + 1:j]
            out += "%s" if field == "searchTerms" else ""
            i = j + 1
        else:
            out += url[i]
            i += 1
    # drop query pairs whose value was a Chrome-only field and is now empty (e.g. "&sourceid=&ie=")
    if "?" in out:
        base, q = out.split("?", 1)
        pairs = [p for p in q.split("&") if p and not p.endswith("=")]
        out = base + "?" + "&".join(pairs)
    return out if out.startswith(("https://", "http://")) and out.count("%s") == 1 else ""


def profiles(config_dir=None):
    """Every Chromium-family profile that has something to import."""
    base = config_dir or os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
    out = []
    for browser, folder, app_attr in BROWSERS:
        root = os.path.join(base, folder)
        if not os.path.isdir(root):
            continue
        names = {}
        try:
            with open(os.path.join(root, "Local State"), encoding="utf-8") as f:
                cache = (json.load(f).get("profile") or {}).get("info_cache") or {}
            names = {k: (v or {}).get("name") or k for k, v in cache.items()}
        except (OSError, ValueError, AttributeError):
            pass
        for d in sorted(os.listdir(root)):
            p = os.path.join(root, d)
            if d in ("System Profile", "Guest Profile") or not os.path.isdir(p):
                continue
            if any(os.path.isfile(os.path.join(p, f)) for f in ("Bookmarks", "History", "Preferences")):
                out.append(Profile(browser, app_attr, p, names.get(d, d)))
    return out


# --------------------------------------------------------------------------------------------- decryption
_libcrypto = None


def _crypto():
    global _libcrypto
    if _libcrypto is None:
        name = ctypes.util.find_library("crypto") or "libcrypto.so.3"
        lib = ctypes.CDLL(name)
        lib.EVP_CIPHER_CTX_new.restype = ctypes.c_void_p
        lib.EVP_CIPHER_CTX_free.argtypes = [ctypes.c_void_p]
        lib.EVP_aes_128_cbc.restype = ctypes.c_void_p
        lib.EVP_DecryptInit_ex.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_char_p,
                                           ctypes.c_char_p]
        lib.EVP_DecryptUpdate.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int),
                                          ctypes.c_char_p, ctypes.c_int]
        lib.EVP_DecryptFinal_ex.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int)]
        _libcrypto = lib
    return _libcrypto


def aes128_cbc_decrypt(key, iv, data):
    """AES-128-CBC with PKCS#7 padding; None if the key is wrong (bad padding)."""
    lib = _crypto()
    ctx = lib.EVP_CIPHER_CTX_new()
    if not ctx:
        return None
    try:
        out = ctypes.create_string_buffer(len(data) + 32)
        n1, n2 = ctypes.c_int(0), ctypes.c_int(0)
        if lib.EVP_DecryptInit_ex(ctx, lib.EVP_aes_128_cbc(), None, key, iv) != 1:
            return None
        if lib.EVP_DecryptUpdate(ctx, out, ctypes.byref(n1), data, len(data)) != 1:
            return None
        tail = ctypes.create_string_buffer(32)
        if lib.EVP_DecryptFinal_ex(ctx, tail, ctypes.byref(n2)) != 1:
            return None
        return out.raw[:n1.value] + tail.raw[:n2.value]
    finally:
        lib.EVP_CIPHER_CTX_free(ctx)


def derive_key(password):
    return hashlib.pbkdf2_hmac("sha1", password, b"saltysalt", 1, 16)


V10_KEY = derive_key(b"peanuts")      # what Chrome uses when there is no keyring


def decrypt(blob, key):
    """One Chrome-encrypted value (v10 = fixed key, v11 = keyring key); None if it can't be read."""
    blob = bytes(blob)
    if blob[:3] == b"v10":
        k = V10_KEY
    elif blob[:3] == b"v11" and key:
        k = key
    else:
        return None
    return aes128_cbc_decrypt(k, b" " * 16, blob[3:])


def safe_storage_key(profile):
    """Ask GNOME Keyring for the profile's "Safe Storage" password (Chrome's own entry) → AES key, or None."""
    try:
        import gi
        gi.require_version("Secret", "1")
        from gi.repository import Secret
    except (ImportError, ValueError):
        return None
    for schema_name in ("chrome_libsecret_os_crypt_password_v2", "chrome_libsecret_os_crypt_password_v1"):
        schema = Secret.Schema.new(schema_name, Secret.SchemaFlags.DONT_MATCH_NAME,
                                   {"application": Secret.SchemaAttributeType.STRING})
        try:
            pw = Secret.password_lookup_sync(schema, {"application": profile.app_attr}, None)
        except Exception:  # noqa: BLE001 - GLib.Error or a missing Secret Service: no key
            pw = None
        if pw:
            return derive_key(pw.encode("utf-8"))
    return None
