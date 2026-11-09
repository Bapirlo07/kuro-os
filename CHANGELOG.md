# Changelog

Newest first. One entry per piece of work: date, agent, branch, what changed and what the user will notice.

## 2026-11-07, Claude, claude/lock-false-alarm
You will notice:
- **No more false "Screen NOT locked" alarms.** Closing the lid on a screen that's already locked raised that critical warning twice, while the screen was locked. It now only appears when the screen really didn't lock within 10 s.
- **Less delay when the lid closes.** The lock daemon no longer holds up sleep for about 5 s on a screen that's already locked. A slow lock screen, or a shell too busy to answer for a moment, no longer raises the alarm either.

- **Only GNOME's word counts** (Codex findings 21 and 24). The LightDM and dm-tool paths are gone: their reply or exit code was taken as proof the screen locked. The screen now counts as locked only when GNOME Shell's own lock state says so, and only if the answer comes from GNOME Shell itself, on `org.gnome.Shell.ScreenShield`. (`org.gnome.ScreenSaver` is a separate gjs process in GNOME 51 that only forwards there.) The process isn't trusted by its name, which any program can set: it must be running `/usr/bin/gnome-shell`, as you, in your user manager's `org.gnome.Shell@` service, while you have a graphical login session. lockd checks this through the process handle D-Bus provides, so a reused process ID can't fool it, then asks that exact connection whether the screen is locked.

Under the hood: `bin/bapirlo-lockd` returns at once if GNOME is already locked. It no longer waits on `Lock()`'s reply, which the log suggests never comes on a locked screen and which can come late on a slow one; it sends the request and watches `GetActive`, which also tolerates a shell too busy to answer for a moment. `tests/lock-test.sh`'s fake GNOME can now hang, lock late, freeze and already be locked; it always answered at once before, which is why the tests missed this.

Not tested: a real GNOME lock screen. A sealed shell uses the real system bus, so locking one could set the real session's locked flag; the fix relies on the fake and on the real log. Closing the lid without pressing Super+L first has no real run in the log either.

## 2026-11-06, Claude, claude/stability-ui
You will notice:
- **Control Centre:** when something fails you get a red line saying what happened, instead of nothing. It can't freeze the desktop if a page or tile misbehaves. Slightly stronger text contrast, visible keyboard focus, and the battery subtitle no longer cuts off. The Theme Studio tile now reads "Themes" so its row matches the others.
- **Media:** the media widget and Dynamic Island now share one player connection and one cover download. A player crashing mid-song clears cleanly to "Nothing playing".
- **Locking now works under GDM:** Super+L and the Control Centre's lock button had silently stopped locking when the system moved to GDM. They now use GNOME's lock, check it engaged, and warn you with a critical notification if it did not.
- **Top bar:** the clock no longer shifts when the date gains a digit or the month changes. The media chip slides open and shut instead of snapping 200 px.

Under the hood:
- `control-centre/.../sys.js`: every command, file read and folder listing is async with a limit, and failures come back as results. Status checks are killed at their limit; your own actions are never killed, you are told they are slow.
- The input grab is always released: `close()` can't fail before handing it back, a borrowed menu records each undo as it goes, a watchdog runs while the panel is open, and `disable()` closes first.
- `mpris.js`: reference-counted shared manager; odd metadata fields skipped; bursts of change signals merged. `art.js`: no file or network work on the shell's main loop.
- New sealed-shell tests: `tests/cc-shell-test.sh`, `tests/media-shell-test.sh`, `tests/bar-shell-test.sh` (run by `tools/check --full`), and `tests/cc-sys-test.js`.

Left as is: starting a focus timer still moves the clock sideways, because the timer sits next to it. The media widget still writes its position and frost images synchronously, but those are tiny and rare.
## 2026-11-06, Codex, codex/stability-tools
- Restored the original two-word GNOME package hold in `bapirlo-update`. Doctor now has an explicit `--test-lock` action that requests a real lock and verifies GNOME reports the screen locked; it intentionally locks the session until you unlock it.

## 2026-11-06, Codex, codex/stability-tools — script clean-up
- Removed legacy ShellCheck warnings across the script task scope; package-list parsing and destructive-path guards are safer.

## 2026-11-06, Codex, codex/stability-tools
- Kuro Doctor now treats failed checks as problems, validates the Windows drive config, and finds health helpers in its own checkout.

## 2026-11-06, Claude, claude/workflow-setup
- Two-agent workflow: AGENTS.md rules, worktrees, shared TASKS.md and REVIEW.md, tools/check, tools/test-ext, pre-commit hook, bin/bapirlo-apply.
- Baseline: committed rounds 31-36 and the Downloads tidy work, which had been uncommitted.
