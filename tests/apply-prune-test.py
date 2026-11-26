#!/usr/bin/env python3
"""bapirlo-apply's snapshot tidy: which old apply snapshots go, and which are never touched."""
import importlib.machinery
import importlib.util
import pathlib
import sys

root = pathlib.Path(__file__).resolve().parent.parent
loader = importlib.machinery.SourceFileLoader("bapirlo_apply", str(root / "bin" / "bapirlo-apply"))
spec = importlib.util.spec_from_loader("bapirlo_apply", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)

fails = 0
def ok(cond, what):
    global fails
    print(("ok   " if cond else "FAIL ") + what)
    fails += 0 if cond else 1

LIST = """Mounted '/dev/nvme0n1p6' at '/run/timeshift/1/backup'
Device : /dev/nvme0n1p6
------------------------------------------------------------------------------
Num     Name                 Tags  Description
------------------------------------------------------------------------------
0    >  2026-11-10_19-32-19  O     bapirlo-apply claude/browser-r2 20261110-193219
1    >  2026-11-10_19-39-11  O     bapirlo-apply claude/browser-r2 20261110-193908
2    >  2026-11-11_14-32-54  OW    bapirlo-apply claude/browser-import 20261111-143250
3    >  2026-11-12_17-58-37  O     Before update 12 Nov 17:58 — openexr
4    >  2026-11-13_09-00-00  O     Before round 40 (by hand)
5    >  2026-11-13_10-00-00  O     bapirlo-apply claude/apply-snapshot-prune 20261113-100000
"""
snaps = m.parse_timeshift_list(LIST)
ok(len(snaps) == 6, "reads every snapshot line, skips the header")
ok(snaps[2]["tags"] == "OW" and snaps[3]["comment"].startswith("Before update"), "tags and comments parsed")
gone = m.prunable_apply_snapshots(snaps, keep=2)
ok(gone == ["2026-11-10_19-32-19"], f"only the oldest on-demand apply snapshot goes (got {gone})")
ok("2026-11-11_14-32-54" not in gone, "an apply snapshot Timeshift also keeps as weekly is never touched")
ok("2026-11-12_17-58-37" not in gone and "2026-11-13_09-00-00" not in gone, "'Before update' and hand-made snapshots are never touched")
ok(m.prunable_apply_snapshots(snaps, keep=10) == [], "nothing goes when there are fewer than keep")
ok(m.prunable_apply_snapshots(m.parse_timeshift_list(""), keep=2) == [], "an empty or failed listing deletes nothing")
ok(m.APPLY_SNAP_KEEP == 2, "keeps two: this apply's and the one before it")
sys.exit(1 if fails else 0)
