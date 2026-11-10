"""Kuro Browser: turn Adblock Plus filter lists (EasyList, EasyPrivacy) into WebKit content-blocker rules.

WebKit compiles a whole list or nothing, so only what its url-filter regex subset certainly accepts gets through:
no "|" alternation, no {n} counts, no backslash classes, ASCII only. Anything unusual is skipped (a skipped filter
means one ad more, a bad one means no blocking at all). Pure Python, no GTK: tested on its own.
"""
import re

TYPES = {"script": "script", "image": "image", "stylesheet": "style-sheet", "font": "font", "media": "media",
         "object": "media", "xmlhttprequest": "fetch", "subdocument": "document", "ping": "ping",
         "websocket": "websocket", "other": "other", "popup": "popup"}
HARMLESS = {"important", "match-case", "third-party", "~third-party", "3p", "1p", "first-party", "~first-party",
            "all"}
# a selector WebKit's content blocker will take: plain CSS, no extended syntax
SELECTOR_OK = re.compile(r"^[A-Za-z0-9_\-#.\[\]=*^$|\"' ~:>+,()]+$")
SELECTOR_BAD = re.compile(r":(-abp|has|has-text|contains|xpath|upward|matches|style|remove|watch|min-text|others|"
                          r"nth-ancestor|if|properties|matches-css|matches-attr|matches-path|-ext|is|where)", re.I)
DOMAIN_OK = re.compile(r"^[a-z0-9.\-]+$")
MAX_BLOCK = 60000
GROUP = 250            # generic hiding selectors per rule


def _url_regex(pattern):
    """The WebKit url-filter for an ABP address pattern, or None if it can't be said safely."""
    if not pattern or not pattern.isascii():
        return None
    out, i = [], 0
    if pattern.startswith("||"):
        out.append(r"^[a-z0-9-]+://([^/:]*\.)?")
        i = 2
    elif pattern.startswith("|"):
        out.append("^")
        i = 1
    end = pattern.endswith("|") and not pattern.endswith("||")
    body = pattern[i:-1] if end else pattern[i:]
    if not body or body in ("*", "^"):
        return None
    for ch in body:
        if ch == "*":
            out.append(".*")
        elif ch == "^":
            out.append("[/:?&=]")
        elif ch in ".?+()[]{}$\\|":
            if ch in "{}|\\":
                return None
            out.append("\\" + ch)
        else:
            out.append(ch)
    rx = "".join(out)
    if end:
        rx += "$"
    if not out[0].startswith("^") and rx.startswith(".*"):
        rx = rx[2:]
    while rx.endswith(".*"):
        rx = rx[:-2]
    if len(rx) < 4 or len(rx) > 300:
        return None
    return rx


def _domains(spec, sep):
    yes, no = [], []
    for d in spec.split(sep):
        d = d.strip().lower()
        neg = d.startswith("~")
        d = d.lstrip("~")
        if not d or not DOMAIN_OK.match(d) or "*" in d:
            return None
        (no if neg else yes).append("*" + d)
    return yes, no


def convert(text, limit=MAX_BLOCK):
    """(rules, block_domains): WebKit rules for an ABP list, and the domains it blocks outright (for counting)."""
    blocks, allows, specific_hide, generic, generic_off = [], [], [], [], set()
    domains = set()
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith(("!", "[")):
            continue
        if "#@#" in line:                                     # element-hiding exception
            dom, sel = line.split("#@#", 1)
            if not dom:
                generic_off.add(sel.strip())
            continue
        if "#?#" in line or "#$#" in line or "#%#" in line or "##+js" in line or "##^" in line:
            continue
        if "##" in line:
            dom, sel = line.split("##", 1)
            sel = sel.strip()
            if not SELECTOR_OK.match(sel) or SELECTOR_BAD.search(sel) or len(sel) > 200:
                continue
            if not dom:
                generic.append(sel)
                continue
            ds = _domains(dom, ",")
            if not ds or not ds[0]:
                continue
            trig = {"url-filter": ".*", "if-domain": ds[0]}
            specific_hide.append({"trigger": trig, "action": {"type": "css-display-none", "selector": sel}})
            continue
        allow = line.startswith("@@")
        if allow:
            line = line[2:]
        if line.startswith("/") and line.endswith("/"):        # regex filters: skip
            continue
        opts = []
        if "$" in line:
            line, _, o = line.rpartition("$")
            opts = [x.strip().lower() for x in o.split(",") if x.strip()]
        trig, kinds, ok = {}, [], True
        for o in opts:
            if o in TYPES:
                kinds.append(TYPES[o])
            elif o in ("third-party", "3p"):
                trig["load-type"] = ["third-party"]
            elif o in ("~third-party", "1p", "first-party"):
                trig["load-type"] = ["first-party"]
            elif o == "match-case":
                trig["url-filter-is-case-sensitive"] = True
            elif o.startswith("domain="):
                ds = _domains(o[7:], "|")
                if ds is None:
                    ok = False
                    break
                if ds[0]:
                    trig["if-domain"] = ds[0]
                elif ds[1]:
                    trig["unless-domain"] = ds[1]
            elif o in HARMLESS:
                continue
            else:                                              # csp, redirect, removeparam, document, ~script…
                ok = False
                break
        if not ok:
            continue
        rx = _url_regex(line)
        if rx is None:
            continue
        trig["url-filter"] = rx
        if kinds:
            trig["resource-type"] = sorted(set(kinds))
        if allow:
            allows.append({"trigger": trig, "action": {"type": "ignore-previous-rules"}})
            continue
        if len(blocks) >= limit:
            continue
        blocks.append({"trigger": trig, "action": {"type": "block"}})
        m = re.fullmatch(r"\|\|([a-z0-9.\-]+)\^?", line)
        if m and not kinds and "if-domain" not in trig and "unless-domain" not in trig:
            domains.add(m.group(1))
    generic = [s for s in dict.fromkeys(generic) if s not in generic_off]
    hide = [{"trigger": {"url-filter": ".*"}, "action": {"type": "css-display-none",
                                                         "selector": ", ".join(generic[i:i + GROUP])}}
            for i in range(0, len(generic), GROUP)]
    # order matters: exceptions must come after what they make exceptions to
    return blocks + hide + specific_hide + allows, sorted(domains)


def blocked_domain(host, domains):
    """Is HOST (or a domain it's under) one the lists block outright?"""
    parts = (host or "").lower().split(".")
    return any(".".join(parts[i:]) in domains for i in range(len(parts) - 1))
