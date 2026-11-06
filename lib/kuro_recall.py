"""Kuro Recall — read the local activity timeline (shared by bin/kuro-recall and apps/recall/kuro-recall).

The Kuro Windows shell extension writes one JSON line per stretch of time you spent in one window:
    ~/.local/share/bapirlo/recall/YYYY-MM-DD.jsonl
    {"s": start epoch, "e": end epoch, "app": "google-chrome.desktop", "n": "Google Chrome", "t": "window title"}
Idle time (3 min without input) and the lock screen are never recorded; nor are excluded apps (password
managers by default) or private / incognito windows. Nothing here ever leaves the PC.
Files you opened come from GTK's own list (~/.local/share/recently-used.xbel), read only when asked.
"""
import datetime as dt
import json
import os
import re
import urllib.parse
import xml.etree.ElementTree as ET

DATA = os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"), "bapirlo", "recall")
RECENT = os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"), "recently-used.xbel")
SCHEMA = "org.gnome.shell.extensions.bapirlo-windows"
UUID = "bapirlo-windows@bapirlo-os"
SCHEMA_DIR = os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"),
                          "gnome-shell", "extensions", UUID, "schemas")


def day_file(day):
    return os.path.join(DATA, f"{day.isoformat()}.jsonl")


def days():
    """Every day that has a timeline, newest first."""
    try:
        names = os.listdir(DATA)
    except OSError:
        return []
    out = []
    for n in names:
        m = re.fullmatch(r"(\d{4}-\d{2}-\d{2})\.jsonl", n)
        if m:
            try:
                out.append(dt.date.fromisoformat(m.group(1)))
            except ValueError:
                pass
    return sorted(out, reverse=True)


def load(day):
    """All stretches of one day, oldest first. Broken lines (e.g. a crash mid-write) are skipped."""
    rows = []
    try:
        with open(day_file(day), encoding="utf-8") as f:
            for line in f:
                try:
                    r = json.loads(line)
                    if r.get("e", 0) > r.get("s", 0):
                        rows.append(r)
                except (ValueError, AttributeError):
                    continue
    except OSError:
        pass
    rows.sort(key=lambda r: r["s"])
    return rows


def merge(rows, gap=90):
    """Join stretches of the same window that are split by a short hop elsewhere (< gap seconds)."""
    out = []
    for r in rows:
        if out and out[-1]["app"] == r["app"] and out[-1]["t"] == r["t"] and r["s"] - out[-1]["e"] <= gap:
            out[-1] = dict(out[-1], e=max(out[-1]["e"], r["e"]), secs=out[-1]["secs"] + (r["e"] - r["s"]))
        else:
            out.append(dict(r, secs=r["e"] - r["s"]))
    return out


def totals(rows):
    """{app name: seconds}, biggest first, and the total."""
    by = {}
    for r in rows:
        by[r.get("n") or r["app"]] = by.get(r.get("n") or r["app"], 0) + (r["e"] - r["s"])
    tot = sum(by.values())
    return sorted(by.items(), key=lambda kv: -kv[1]), tot


def search(words, limit=50, max_days=None):
    """Windows whose title or app matches every word. One hit per (app, title): newest time + total time."""
    words = [w.lower() for w in words if w.strip()]
    hits = {}
    for i, day in enumerate(days()):
        if max_days and i >= max_days:
            break
        for r in load(day):
            hay = f"{r.get('t', '')} {r.get('n', '')}".lower()
            if words and not all(w in hay for w in words):
                continue
            k = (r["app"], r.get("t", ""))
            h = hits.setdefault(k, dict(r, last=r["e"], first=r["s"], secs=0))
            h["secs"] += r["e"] - r["s"]
            h["last"] = max(h["last"], r["e"])
            h["first"] = min(h["first"], r["s"])
    return sorted(hits.values(), key=lambda h: -h["last"])[:limit]


def at(when):
    """What you were in at a moment (epoch): the stretch covering it, or the nearest one that day."""
    day = dt.date.fromtimestamp(when)
    rows = load(day)
    best, dist = None, None
    for r in rows:
        d = 0 if r["s"] <= when <= r["e"] else min(abs(r["s"] - when), abs(r["e"] - when))
        if dist is None or d < dist:
            best, dist = r, d
    return best, dist


def recent_files(day):
    """[(epoch, path, mime)] of files GTK apps opened or saved on that day."""
    out = []
    try:
        root = ET.parse(RECENT).getroot()
    except (OSError, ET.ParseError):
        return out
    lo = dt.datetime.combine(day, dt.time()).timestamp()
    hi = lo + 86400
    for b in root.findall("bookmark"):
        href = b.get("href", "")
        if not href.startswith("file://"):
            continue
        stamp = None
        for key in ("visited", "modified", "added"):
            v = b.get(key)
            if v:
                try:
                    t = dt.datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()
                    stamp = t if stamp is None else max(stamp, t)
                except ValueError:
                    pass
        if stamp is None or not lo <= stamp < hi:
            continue
        path = urllib.parse.unquote(href[7:])
        mime = ""
        for el in b.iter():
            if el.tag.endswith("mime-type"):
                mime = el.get("type", "")
        out.append((stamp, path, mime))
    out.sort()
    return out


def forget(day=None):
    """Delete one day (date) or everything (None). Returns how many files went."""
    gone = 0
    for d in ([day] if day else days()):
        try:
            os.remove(day_file(d))
            gone += 1
        except OSError:
            pass
    return gone


WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


def parse_when(text, now=None):
    """'yesterday 3pm', 'tuesday afternoon', '14:30', '2026-11-02 9am', 'today' → (date, epoch or None).
    Returns (None, None) if no date/time words are in it."""
    now = now or dt.datetime.now()
    t = text.lower().strip()
    day, hour, minute, found = now.date(), None, 0, False
    m = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", t)
    if m:
        try:
            day, found = dt.date.fromisoformat(m.group(1)), True
        except ValueError:
            pass
    elif re.search(r"\byesterday\b", t):
        day, found = now.date() - dt.timedelta(days=1), True
    elif re.search(r"\btoday\b", t):
        found = True
    else:
        for i, name in enumerate(WEEKDAYS):
            if re.search(rf"\b(last )?{name[:3]}({name[3:]})?\b", t):
                back = (now.weekday() - i) % 7 or 7          # the last one before today
                day, found = now.date() - dt.timedelta(days=back), True
                break
        m = re.search(r"\b(\d+) days? ago\b", t)
        if m:
            day, found = now.date() - dt.timedelta(days=int(m.group(1))), True
    m = re.search(r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b", t) or re.search(r"\b(\d{1,2}):(\d{2})\b()", t)
    if m:
        hour = int(m.group(1)) % 24
        minute = int(m.group(2) or 0)
        if m.group(3) == "pm" and hour < 12:
            hour += 12
        if m.group(3) == "am" and hour == 12:
            hour = 0
        found = True
    else:
        for word, h in (("morning", 10), ("noon", 12), ("lunch", 13), ("afternoon", 15), ("evening", 19), ("night", 22)):
            if re.search(rf"\b{word}\b", t):
                hour, found = h, True
                break
    if not found:
        return None, None
    when = dt.datetime.combine(day, dt.time(hour, minute)).timestamp() if hour is not None else None
    return day, when


def nice_secs(s):
    s = int(round(s / 60))
    if s < 1:
        return "<1 min"
    if s < 60:
        return f"{s} min"
    return f"{s // 60} h {s % 60:02d} min" if s % 60 else f"{s // 60} h"


def nice_day(day, today=None):
    today = today or dt.date.today()
    if day == today:
        return "Today"
    if day == today - dt.timedelta(days=1):
        return "Yesterday"
    if (today - day).days < 7:
        return day.strftime("%A")
    return day.strftime("%a %d %b")
