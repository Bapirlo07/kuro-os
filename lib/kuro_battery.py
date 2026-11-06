"""Kuro Battery Brain (round 33) — shared by the kuro-power watcher, `kuro battery` and the Kuro Battery app.

Every 20 s the watcher records one sample: battery %, watts, plugged in or not, and how much CPU each app used
since the last sample (grouped by its launcher scope, like Kuro Power). From that:
  · time left AT YOUR PACE — the average draw of the last 10 minutes on battery, not the instant reading
  · "charge by" — when that pace reaches 10 %
  · which apps drained it today — the draw above the idle baseline, shared out by each app's CPU use (an
    estimate: the screen, Wi-Fi and the GPU count as "system")
  · early warnings (about an hour left, then 25 minutes) — once per discharge
  · background saver (on by default, battery only): an app that isn't in front and keeps using more than half a
    CPU core for 3 minutes gets capped to 30 % of a core (systemd CPUQuota on its own scope — no sudo, nothing is
    closed). It's lifted the moment you switch to it, plug in, or press "Let it run".
Samples: ~/.local/state/bapirlo/battery/DAY.jsonl (14 days). Settings: ~/.config/bapirlo/battery.json
"""
import json
import os
import re
import subprocess
import time

HOME = os.path.expanduser("~")
LOGDIR = os.path.join(HOME, ".local/state/bapirlo/battery")
STATE = os.path.join(LOGDIR, "state.json")
CONF = os.path.join(HOME, ".config/bapirlo/battery.json")
RECALL = os.path.join(HOME, ".local/share/bapirlo/recall")
TICK = os.sysconf("SC_CLK_TCK")
KEEP_DAYS = 14
PACE_S = 600                   # pace = average draw over the last 10 min on battery
EMPTY_AT = 10                  # "charge by" = when the pace reaches 10 %
WARN_MIN = (60, 25)            # warnings at about an hour and 25 min left
SAVER_CPU = 0.5                # of one core, sustained…
SAVER_FOR = 180                # …for 3 minutes
SAVER_QUOTA = "30%"
NEVER = re.compile(r"steam|reaper|wine|proton|lutris|heroic|gamescope|obs|blender|resolve|davinci|kdenlive|"
                   r"nvidia|bapirlo-gaming|lectern|zoom|teams|meet|discord|spotify|easyeffects|pipewire|"
                   r"gnome-terminal|alacritty|kitty|ghostty|code|jetbrains|idea|pycharm|webstorm|clion", re.I)
DEFAULTS = {"saver": True, "warn": True}


# ---------------------------------------------------------------- reading
def battery():
    """{'pct', 'watts', 'ac', 'wh_now', 'wh_full', 'status', 'limit'} or None."""
    for b in sorted(os.listdir("/sys/class/power_supply")):
        base = f"/sys/class/power_supply/{b}"

        def rd(name, conv=int):
            try:
                return conv(open(f"{base}/{name}").read().strip())
            except (OSError, ValueError):
                return None
        if rd("type", str) != "Battery":
            continue
        volt = (rd("voltage_now") or 0) / 1e6
        if rd("power_now") is not None:
            watts = rd("power_now") / 1e6
        else:
            watts = (rd("current_now") or 0) / 1e6 * volt
        if rd("energy_now") is not None:
            wh_now, wh_full = rd("energy_now") / 1e6, (rd("energy_full") or 0) / 1e6
        else:
            wh_now, wh_full = (rd("charge_now") or 0) / 1e6 * volt, (rd("charge_full") or 0) / 1e6 * volt
        status = rd("status", str) or "Unknown"
        return {"pct": rd("capacity") or 0, "watts": round(watts, 2), "ac": status != "Discharging",
                "wh_now": round(wh_now, 2), "wh_full": round(wh_full, 2), "status": status,
                "limit": rd("charge_control_end_threshold")}
    return None


def scopes():
    """{app_id: {'secs': CPU seconds, 'scopes': {unit names}}} for our processes."""
    out = {}
    uid = os.getuid()
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            if os.stat(f"/proc/{pid}").st_uid != uid:
                continue
            cg = open(f"/proc/{pid}/cgroup").read()
            f = open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()
            secs = (int(f[11]) + int(f[12])) / TICK
        except (OSError, IndexError, ValueError):
            continue
        m = re.search(r"/(app-(?:gnome-|flatpak-)?(.+?)(?:@[^/]*)?-\d+\.scope)", cg)
        if not m:
            continue
        unit, app = m.group(1), m.group(2).encode().decode("unicode_escape")
        e = out.setdefault(app, {"secs": 0.0, "scopes": set()})
        e["secs"] += secs
        e["scopes"].add(unit.encode().decode("unicode_escape") if "\\x" not in unit else unit)
    return out


def front_app():
    """The app in front right now (Kuro Recall's newest entry), as a launcher id without .desktop."""
    try:
        days = sorted(f for f in os.listdir(RECALL) if f.endswith(".jsonl"))
        with open(os.path.join(RECALL, days[-1]), "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 4096))
            last = f.read().decode(errors="replace").strip().splitlines()[-1]
        e = json.loads(last)
        if time.time() - e.get("e", 0) > 600:
            return None
        return re.sub(r"\.desktop$", "", e.get("app", ""))
    except (OSError, IndexError, ValueError):
        return None


def name_of(app):
    want = (app + ".desktop").lower()
    for d in (os.path.join(HOME, ".local/share/applications"), "/usr/share/applications",
              "/var/lib/flatpak/exports/share/applications"):
        try:
            hit = next((f for f in os.listdir(d) if f.lower() == want), None)
        except OSError:
            continue
        if hit:
            for line in open(os.path.join(d, hit), errors="replace"):
                if line.startswith("Name="):
                    return line[5:].strip()
    return {"org.gnome.nautilus": "Files"}.get(app.lower(), app)


def conf():
    try:
        return {**DEFAULTS, **json.load(open(CONF))}
    except (OSError, ValueError):
        return dict(DEFAULTS)


def set_conf(**kw):
    c = conf()
    c.update(kw)
    os.makedirs(os.path.dirname(CONF), exist_ok=True)
    with open(CONF, "w") as f:
        json.dump(c, f, indent=1)


def load_state():
    try:
        return json.load(open(STATE))
    except (OSError, ValueError):
        return {}


def save_state(st):
    os.makedirs(LOGDIR, exist_ok=True)
    with open(STATE + ".tmp", "w") as f:
        json.dump(st, f, indent=1)
    os.replace(STATE + ".tmp", STATE)


def samples(days=1):
    """Samples of the last `days` days (oldest first)."""
    out = []
    try:
        files = sorted(f for f in os.listdir(LOGDIR) if f.endswith(".jsonl"))[-days - 1:]
    except OSError:
        return out
    since = time.time() - days * 86400
    for fn in files:
        try:
            for line in open(os.path.join(LOGDIR, fn)):
                try:
                    s = json.loads(line)
                except ValueError:
                    continue
                if s.get("t", 0) >= since:
                    out.append(s)
        except OSError:
            pass
    return out


# ---------------------------------------------------------------- analysis
def pace(rows, now=None):
    """Average watts on battery over the last PACE_S (time-weighted), or None."""
    now = now or time.time()
    w = [(s["t"], s["w"]) for s in rows if not s.get("ac") and now - s["t"] <= PACE_S and s.get("w")]
    if len(w) < 3:
        return None
    return sum(x for _, x in w) / len(w)


def forecast(b=None, rows=None):
    """{'watts', 'minutes', 'empty_at', 'charge_by'} on battery, else {'ac': True, 'full_in'}."""
    b = b or battery()
    if not b:
        return {}
    rows = rows if rows is not None else samples(1)
    if b["ac"]:
        out = {"ac": True}
        # charging: time to the charge limit at the recent charge rate
        ch = [s for s in rows if s.get("ac") and time.time() - s["t"] <= PACE_S]
        if len(ch) >= 2 and ch[-1]["p"] > ch[0]["p"]:
            rate = (ch[-1]["p"] - ch[0]["p"]) / ((ch[-1]["t"] - ch[0]["t"]) / 60)
            target = b.get("limit") or 100
            if b["pct"] < target and rate > 0:
                out["full_in"] = round((target - b["pct"]) / rate)
        return out
    w = pace(rows) or b["watts"]
    if not w or w < 0.5:
        return {"watts": w}
    minutes = b["wh_now"] / w * 60
    to_empty = max(0, (b["pct"] - EMPTY_AT) / max(b["pct"], 1)) * minutes
    return {"watts": round(w, 1), "minutes": round(minutes), "empty_at": time.time() + minutes * 60,
            "charge_by": time.time() + to_empty * 60}


def drain_by_app(rows):
    """[(app, watt_hours, share)] for time on battery in `rows`, biggest first, plus ('system', …)."""
    bat = [s for s in rows if not s.get("ac") and s.get("w")]
    if len(bat) < 3:
        return []
    ws = sorted(s["w"] for s in bat)
    base = ws[max(0, len(ws) // 10)]                 # idle-ish floor: screen, Wi-Fi, the platform
    tot = {}
    system = 0.0
    for a, b in zip(bat, bat[1:]):
        dt = b["t"] - a["t"]
        if dt <= 0 or dt > 120:
            continue
        wh = b["w"] * dt / 3600
        extra = max(0.0, b["w"] - base) * dt / 3600
        system += wh - extra
        apps = {}
        for k, v in (b.get("a") or {}).items():
            apps[k.lower()] = apps.get(k.lower(), 0) + v
        cpu = sum(apps.values())
        if cpu <= 0:
            system += extra
            continue
        for app, c in apps.items():
            tot[app] = tot.get(app, 0.0) + extra * c / cpu
    total = sum(tot.values()) + system
    if total <= 0:
        return []
    rows = sorted(((k, v, v / total) for k, v in tot.items()), key=lambda r: -r[1])
    return rows + [("system", system, system / total)]


# ---------------------------------------------------------------- the watcher's 20 s tick
class Brain:
    def __init__(self, notify):
        self.notify = notify                     # notify(title, body, actions, on_action)
        self.prev = None                         # (t, {app: secs})
        self.hot = {}                            # app → since when it's been above SAVER_CPU
        self.st = load_state()
        self.st.setdefault("slowed", {})         # app → {"scopes": [...], "since": t}
        self.st.setdefault("warned", [])
        self.st.setdefault("let_run", [])

    def tick(self):
        b = battery()
        if not b:
            return
        now = time.time()
        cur = scopes()
        use = {}
        if self.prev:
            dt = now - self.prev[0]
            for app, e in cur.items():
                d = e["secs"] - self.prev[1].get(app, e["secs"])
                if d > 0 and dt > 0:
                    use[app] = round(d / dt, 3)
        self.prev = (now, {k: v["secs"] for k, v in cur.items()})
        row = {"t": round(now), "p": b["pct"], "w": b["watts"], "ac": b["ac"],
               "a": {k: v for k, v in sorted(use.items(), key=lambda kv: -kv[1])[:12] if v >= 0.01}}
        self._log(row)
        c = conf()
        if b["ac"]:
            self.st["warned"] = []
            self.st["let_run"] = []
            self.release_all("plugged in")
        else:
            if c.get("warn"):
                self._warn(b)
            if c.get("saver"):
                self._saver(use, cur, now)
            elif self.st["slowed"]:
                self.release_all("saver off")
        save_state(self.st)

    def _log(self, row):
        os.makedirs(LOGDIR, exist_ok=True)
        day = time.strftime("%Y-%m-%d")
        with open(os.path.join(LOGDIR, day + ".jsonl"), "a") as f:
            f.write(json.dumps(row, separators=(",", ":")) + "\n")
        if not getattr(self, "_pruned", None) == day:
            self._pruned = day
            cutoff = time.time() - KEEP_DAYS * 86400
            for fn in os.listdir(LOGDIR):
                p = os.path.join(LOGDIR, fn)
                if fn.endswith(".jsonl") and os.path.getmtime(p) < cutoff:
                    os.remove(p)

    def _warn(self, b):
        fc = forecast(b)
        m = fc.get("minutes")
        if not m:
            return
        for limit in WARN_MIN:
            if m <= limit and limit not in self.st["warned"]:
                self.st["warned"] = sorted(set(self.st["warned"]) | {x for x in WARN_MIN if x >= limit})
                by = time.strftime("%H:%M", time.localtime(fc["charge_by"]))
                top = [r for r in drain_by_app(samples(1)) if r[0] != "system"][:1]
                hog = f" {name_of(top[0][0])} is using the most." if top else ""
                self.notify(f"About {m} min of battery left",
                            f"At your current pace ({fc['watts']} W) — charge by {by}.{hog}",
                            [("turbo-off", "Save power")], self._act_warn)
                break

    def _act_warn(self, a):
        if a == "turbo-off":
            subprocess.run([os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), "bin", "bapirlo-mode"),
                            "quiet", "on"], capture_output=True)

    def _saver(self, use, cur, now):
        front = front_app()
        # lift caps: the app came to the front, calmed down, or closed
        for app in list(self.st["slowed"]):
            if app == front or app not in cur:
                self.release(app, "in front" if app == front else "closed")
        for app, u in use.items():
            if app == front or app in self.st["let_run"] or NEVER.search(app):
                self.hot.pop(app, None)
                continue
            if u >= SAVER_CPU:
                self.hot.setdefault(app, now)
                if now - self.hot[app] >= SAVER_FOR and app not in self.st["slowed"]:
                    self.slow(app, sorted(cur[app]["scopes"]), u)
            else:
                self.hot.pop(app, None)

    def slow(self, app, units, use):
        ok = []
        for u in units:
            r = subprocess.run(["systemctl", "--user", "set-property", "--runtime", u, f"CPUQuota={SAVER_QUOTA}"],
                               capture_output=True, text=True)
            if r.returncode == 0:
                ok.append(u)
        if not ok:
            return
        self.st["slowed"][app] = {"scopes": ok, "since": time.time(), "use": use}
        save_state(self.st)
        self.notify(f"{name_of(app)} slowed down in the background",
                    f"It used about {use * 100:.0f}% of a CPU core for 3 minutes while you weren't using it. "
                    "It keeps running, just gently — switch to it and it's back to full speed.",
                    [("run", "Let it run")], lambda a, app=app: self._act_slow(a, app))

    def _act_slow(self, a, app):
        if a == "run":
            self.st["let_run"].append(app)
            self.release(app, "let it run")
            save_state(self.st)

    def release(self, app, why=""):
        e = self.st["slowed"].pop(app, None)
        if not e:
            return
        for u in e.get("scopes", []):
            subprocess.run(["systemctl", "--user", "set-property", "--runtime", u, "CPUQuota="],
                           capture_output=True)

    def release_all(self, why=""):
        for app in list(self.st["slowed"]):
            self.release(app, why)


def let_run(app):
    """From the app / CLI: lift a cap now and leave that app alone until the next unplug."""
    st = load_state()
    e = st.get("slowed", {}).pop(app, None)
    for u in (e or {}).get("scopes", []):
        subprocess.run(["systemctl", "--user", "set-property", "--runtime", u, "CPUQuota="], capture_output=True)
    st.setdefault("let_run", []).append(app)
    save_state(st)


def summary():
    b = battery()
    if not b:
        return "No battery found."
    rows = samples(1)
    fc = forecast(b, rows)
    lines = [f"Battery {b['pct']}% · {b['status'].lower()} · {b['watts']:.1f} W now"]
    if fc.get("ac"):
        if fc.get("full_in"):
            lines.append(f"Reaches the {b.get('limit') or 100}% limit in about {fc['full_in']} min")
    elif fc.get("minutes"):
        h, m = divmod(fc["minutes"], 60)
        lines.append(f"About {h} h {m:02d} min left at your pace ({fc['watts']} W) · charge by "
                     f"{time.strftime('%H:%M', time.localtime(fc['charge_by']))}")
    d = drain_by_app(rows)
    if d:
        lines.append("Today's battery use (estimate):")
        for app, wh, share in d[:8]:
            lines.append(f"  {share * 100:4.0f}%  {wh:5.1f} Wh  {'Screen, Wi-Fi & system' if app == 'system' else name_of(app)}")
    slowed = load_state().get("slowed", {})
    if slowed:
        lines.append("Slowed in the background: " + ", ".join(name_of(a) for a in slowed))
    return "\n".join(lines)
