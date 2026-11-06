#!/usr/bin/env python3
"""Bapirlo Doctor reporting regressions."""
import contextlib
import importlib.machinery
import importlib.util
import io
import json
import sys
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
loader = importlib.machinery.SourceFileLoader("bapirlo_doctor", str(ROOT / "bin/bapirlo-doctor"))
spec = importlib.util.spec_from_loader(loader.name, loader)
doctor = importlib.util.module_from_spec(spec)
loader.exec_module(doctor)

# A failed health probe is a problem and produces a non-zero status, including in JSON mode.
checks = ("check_extensions", "check_units", "check_snapshots", "check_disk", "check_battery", "check_ssd",
          "check_spicetify", "check_windows", "check_shell_log", "check_security")
with contextlib.ExitStack() as stack:
    stack.enter_context(mock.patch.object(doctor, "shell_major", return_value="51"))
    for name in checks:
        stack.enter_context(mock.patch.object(doctor, name, side_effect=RuntimeError("probe failed")
                                               if name == "check_disk" else lambda _rep: None))
    stack.enter_context(mock.patch.object(sys, "argv", ["bapirlo-doctor", "--json"]))
    output = io.StringIO()
    with contextlib.redirect_stdout(output):
        status = doctor.main()
report = json.loads(output.getvalue())
assert status == 1
assert any(item["level"] == "problem" and "health check failed" in item["message"] for item in report)

# Broken Windows drive config is surfaced instead of silently disappearing from the report.
with mock.patch.object(doctor.os, "access", return_value=True), \
     mock.patch("builtins.open", mock.mock_open(read_data="UUID=not-a-uuid!\n")):
    report = doctor.Report()
    doctor.check_windows(report)
assert report.problems and report.problems[0][1] == "Windows"

# The opt-in lock test requests an actual lock and checks GNOME's active state,
# instead of treating a running service as proof that locking works.
with mock.patch.object(doctor, "run", side_effect=[(0, "locked"), (0, "(true,)")]) as run:
    report = doctor.Report()
    doctor.check_lock_action(report)
assert not report.problems and report.items[-1][0] == "ok"
assert run.call_args_list[0].args[1:] == ("--lock-now",)

with mock.patch.object(doctor, "run", side_effect=[(0, "locked"), (0, "(false,)")]), \
     mock.patch.object(doctor.time, "monotonic", side_effect=[0, doctor.LOCK_CHECK_SECONDS]), \
     mock.patch.object(doctor.time, "sleep"):
    report = doctor.Report()
    doctor.check_lock_action(report)
assert report.problems and "did not report an active lock screen" in report.problems[0][2]
