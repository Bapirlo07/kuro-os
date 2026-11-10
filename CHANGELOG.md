# Changelog

Newest first. One entry per piece of work: date, agent, branch, what changed and what the user will notice.

## 2026-11-10, Claude, claude/browser-topbar
You will notice: Kuro Browser's top bar comes alive. Your wallpaper shows through it, blurred and dimmed so the buttons stay readable, and it's tinted with the colour of the site you're on (blue on a blue site, red on YouTube), fading from one site's colour to the next. Pages load with a red ember line that has a glowing spark at its tip; when the page is done the spark runs to the end and fades. Switching tabs wipes a quick red brush slash across the title and the new title slides in. The padlock snaps shut on https pages and gives a small orange shake on plain http ones. The shield button gets a red badge counting the trackers it stopped on the page, with a ripple when the number goes up. During a Kuro focus block a red line breathes along the bottom of the bar and a chip says how many minutes are left. Scrolling down a page slides the bar away for more room; scrolling up or touching the top brings it back. The address box grows with a red glow when you click it. A new **K** button (top left) opens Kuro: today's Lectern classes (the running one marked NOW), cards due, the next deadlines, an Open Lectern button and every Kuro app. Menu → Top bar switches the wallpaper, the colours or the hiding off; GNOME's Animations switch stills all of it.

Under the hood: all in `apps/browser/kuro-browser`, all drawn by the app itself (GTK snapshot, no web code in the bar). `BarBackdrop` paints the wallpaper (read in the background with GdkPixbuf at 320 px wide, blurred with `push_blur`, laid out across the whole window so the sidebar's bar and the page's bar line up) plus the site tint. `EmberLine` and `InkSlash` only run a frame clock while they move. Site colour: WebKit's `theme-color`, else the main colour of the favicon (`icon_colour`). The shield count and scroll direction come from a small script in Kuro's own script world (`PAGE_WATCH`), which pages can't see or call; it reports the addresses the page asked for and `TrackerMatch` runs the same blocklist rules on them, so the count is a floor, not every request. The wallpaper setting (`org.gnome.desktop.background`) is only read. New settings `bar_wallpaper`, `bar_tint`, `bar_autohide` (all on). The hub lists `os.bapirlo.*` apps and `lectern.desktop` from the installed desktop files. Tests: `browser-unit.py` adds site keys, tracker matching, icon colours; `browser-selftest.sh` now has 41 checks (wallpaper, theme colour, shield count, padlock, ember start/finish, ink slash, focus chip + line, hide/show on scroll and with hiding off, hub with Lectern first) with screenshots, using a stand-in wallpaper and fake apps. Built on `claude/browser-review-fixes`, so that goes live first. Not tested: a real pointer reaching the top edge, light mode by eye, the real wallpaper and real Lectern data in the hub, a real site's favicon colour.

## 2026-11-10, Claude, claude/browser-review-fixes (Codex C29)
You will notice: in Kuro Browser, saying "Allow" to a site's camera, microphone, location or notifications now only counts in that Space. The same site in Private (or another Space) asks again. Downloads started in Private say they stay in Downloads, and the app and manual no longer claim Private "keeps nothing": it keeps no history, cookies or logins, but files you download are yours to keep, like in any browser's private mode.

Under the hood: permission answers are keyed by (Space, site, permission). `unique_path` now reserves the download name by creating the empty file itself (`O_CREAT|O_EXCL|O_NOFOLLOW`) and skips any existing name, dangling symlinks included, so a planted symlink can't send a download outside Downloads. WebKit is then allowed to overwrite that empty file. Tests: `browser-unit.py` adds the symlink and `..` cases; `browser-selftest.sh` now has 24 checks, including a real download past a planted symlink and a real Allow in Personal that Private doesn't inherit.

## 2026-11-10, Claude, claude/kuro-browser
You will notice: a new app, **Kuro Browser**, in the app grid once `bash ~/bapirlo-os/3700-browser.sh` has run. It's Kuro OS's own web browser: tabs down the side like Arc, three Spaces at the bottom (🏠 Personal, 📚 Study, 🕶 Private, each with its own logins; Private keeps nothing), tracker and ad blocking with a shield button per site, HTTPS first, split view (Ctrl+Shift+S), picture-in-picture (Ctrl+Shift+P) and focus blocks: while a Kuro Bar focus block runs only your focus sites open (menu → Focus sites…), other tabs wait behind a "Not now." card and come back when the block ends. The new-tab page shows the time and your Lectern day (next class, cards due, next deadline). Chrome stays your default browser; nothing changes unless you open Kuro Browser. Kuro Desk now also pins Kuro Browser's PiP window on top (after a logout).

Under the hood: `apps/browser/kuro-browser` (Python, GTK4 + libadwaita + WebKitGTK 6.0, all already installed), `blocklist.json` (WebKit content-blocker rules; extra lists can go in `~/.config/kuro-browser/blocklists/`), one `WebKit.NetworkSession` per Space, focus state read from the Kuro Bar's `focus-phase` / `focus-end` (read-only). Every tab's web view stays in the window and is only hidden: the selftest found that WebKit crashes when a view that was taken out of the window loads again. `desk/.../pip.js`: `bapirlo.browser` added to the browser pattern. Tests: `tests/browser-unit.py` (in `run-all`) and `tests/browser-selftest.sh` (drives the real app in a sealed headless mutter; 20 checks plus screenshots, needs internet for the blocking/HTTPS checks). Not tested: DRM sites (Netflix, Spotify web won't play: WebKitGTK has no Widevine), Google Meet, real sign-ins, the real Kuro Desk pin (needs a logout), Lectern cards on the new-tab page in a real session.

## 2026-11-09, Claude, claude/apply-log (Codex finding 22)
You will notice: once a rollback has started, Ctrl+C (pressed any number of times), a closed terminal or a kill can't cut it short. The log records each one as `... during the rollback: ignored, the rollback finished first`. If a rollback step does fail, the apply stays pending and the message says to run `bapirlo-apply --rollback`, which finishes the job.

Under the hood: `bin/bapirlo-apply` blocks SIGINT, SIGTERM and SIGHUP for the whole rollback. The programs it starts (git, gnome-extensions) inherit that, so they can't be killed by them either. When it ends, held signals are taken off the queue and logged. The first stop signal of a run blocks the next ones before it starts the rollback. Each rollback step runs on its own, so a failure doesn't skip the rest. SIGKILL can't be blocked: a rollback killed that way stays pending, and `--rollback` finishes it. `tests/apply-sim.sh`: sections 14 (two Ctrl+C and a SIGTERM during extension restore) and 15 (a failed step, then `--rollback`).

## bapirlo-apply keeps a log

- Every run is now recorded in `~/bapirlo-os/logs/apply.log`: the command, the time, each step, the check output, and exactly why it stopped.
- Ctrl+C, a closed terminal and a kill are recorded too. If one happens after the merge, the apply now rolls itself back.
- A new apply refuses to start if the log can't be written. Rollback and verify still work, so a full disk can't block getting back.
- What you type at the confirmation prompt is never logged, in case it's a password typed at the wrong prompt.
## 2026-11-09, Claude, claude/agents-one-session
Nothing changes on the desktop. `AGENTS.md` gains a rule: one agent session per worktree at a time, and any extra session makes its own new worktree and branch first. It follows the 2026-11-09 mix-up, where a branch switch by one session moved another session's commit onto `claude/kuro-settings`.
## 2026-11-09, Claude, claude/preflight-dkms
You will notice: after a kernel update, `kuro-preflight --after` (run by Bapirlo update) no longer warns that msi-ec and vboxhost aren't built for the kernel you're still running. That kernel's module folder stays until you reboot, but no package owns it any more, so it's not a kernel you'll boot.

Under the hood: `bin/kuro-preflight` checks DKMS only for kernels whose `vmlinuz` a package owns. If pacman can't name an owner for any of them, it checks them all rather than give a false all-clear. Written by the system-update session on 2026-11-09 and moved here from `claude/kuro-settings`, where it landed by mistake. New test `tests/preflight-after.py` (in `tests/run-all`).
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
