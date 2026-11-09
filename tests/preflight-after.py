#!/usr/bin/env python3
"""kuro-preflight --after: DKMS is checked for the kernels you'll boot, and never gives a false all-clear."""
import contextlib
import importlib.machinery
import importlib.util
import io
import sys
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
loader = importlib.machinery.SourceFileLoader("kuro_preflight", str(ROOT / "bin/kuro-preflight"))
spec = importlib.util.spec_from_loader(loader.name, loader)
pf = importlib.util.module_from_spec(spec)
loader.exec_module(pf)

OLD, LTS, MAIN = "6.18.55-2-cachyos-lts", "6.18.60-2-cachyos-lts", "7.3.3-1-cachyos"
fails = 0


def scenario(dkms, owners):
    """Run after() on a made-up system. owners: kernel -> package (None = nobody owns it). Returns (exit, output)."""
    def run(*cmd, timeout=120):
        if cmd[:2] == ("dkms", "status"):
            return 0, dkms
        if cmd[0] == "pacman":
            k = cmd[-1].split("/")[4]
            pkg = owners.get(k)
            return (0, pkg + "\n") if pkg else (1, f"error: No package owns {cmd[-1]}\n")
        if cmd[0].endswith("kuro-guardian"):
            return 0, "all fine\n"
        raise AssertionError(f"unexpected command {cmd}")
    out = io.StringIO()
    with mock.patch.object(pf, "run", run), mock.patch("os.path.isdir", return_value=True), \
            mock.patch("os.listdir", return_value=list(owners)), mock.patch("os.path.exists", return_value=True), \
            contextlib.redirect_stdout(out):
        rc = pf.after()
    return rc, out.getvalue()


def check(ok, what):
    global fails
    print(("ok   " if ok else "FAIL ") + what)
    fails += not ok


built = "".join(f"{m}, {k}, x86_64: installed\n" for m in ("msi-ec/1", "vboxhost/7") for k in (LTS, MAIN))
owners = {OLD: None, LTS: "linux-cachyos-lts", MAIN: "linux-cachyos"}

rc, out = scenario(built, owners)
check(rc == 0 and "kernel modules built" in out, "the kernel the update replaced (still running, no package) isn't flagged")

rc, out = scenario(built.replace(f"vboxhost/7, {MAIN}, x86_64: installed\n", ""), owners)
check(rc == 1 and f"vboxhost isn't built for kernel {MAIN}" in out, "a kernel you'll boot without its module is flagged")

rc, out = scenario(built, {k: None for k in owners})
check(rc == 1 and f"isn't built for kernel {OLD}" in out and "kernel modules built" not in out,
      "pacman can't answer: every kernel is checked, no false all-clear")

sys.exit(1 if fails else 0)
