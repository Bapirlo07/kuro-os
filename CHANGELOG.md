# Changelog

Newest first. One entry per piece of work: date, agent, branch, what changed and what the user will notice.

## 2026-11-09, Claude, claude/preflight-dkms
You will notice: after a kernel update, `kuro-preflight --after` (run by Bapirlo update) no longer warns that msi-ec and vboxhost aren't built for the kernel you're still running. That kernel's module folder stays until you reboot, but no package owns it any more, so it's not a kernel you'll boot.

Under the hood: `bin/kuro-preflight` checks DKMS only for kernels whose `vmlinuz` a package owns. If pacman can't name an owner for any of them, it checks them all rather than give a false all-clear. Written by the system-update session on 2026-11-09 and moved here from `claude/kuro-settings`, where it landed by mistake. New test `tests/preflight-after.py` (in `tests/run-all`).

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
