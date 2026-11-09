# Rules for every agent on Kuro OS

These apply to Claude Code and Codex alike. If a rule blocks you, stop and ask the owner. Don't work around it.

## Know this first
`~/bapirlo-os` on `main` **is the running system**: `~/.local/bin` links, user services, apps and the Control Centre all
run files from that folder. Editing or merging there changes the desktop right away. Extensions are copies in
`~/.local/share/gnome-shell/extensions`, and GNOME Shell keeps their JavaScript until the owner logs out.

## Where you work
| Agent | Worktree | Branches |
|---|---|---|
| Claude Code | `~/bapirlo-os-claude` | `claude/<topic>` |
| Codex | `~/bapirlo-os-codex` | `codex/<topic>` |

- Work only in your own worktree and on your own branches. Never open, edit or commit in the other agent's worktree or branch.
- **One agent session per worktree at a time.** A branch switch in a shared worktree moves the other session's edits and
  commits onto the wrong branch: on 2026-11-09 a system-update session's commit landed on `claude/kuro-settings` that way.
  Any extra session makes its own new worktree and branch first, for example
  `git -C ~/bapirlo-os-claude worktree add ~/bapirlo-os-claude-<topic> -b claude/<topic> main`, works only there, and removes it
  when its branch is merged (`git worktree remove`). The same goes for Codex (`~/bapirlo-os-codex-<topic>`).
- Never edit `main` or anything in `~/bapirlo-os` directly. The pre-commit hook refuses commits on `main`.
- Never install into the live system: no round scripts, no copying into `~/.local`, no `gnome-extensions enable`, no `gsettings set`, no `dconf write`, no `systemctl --user` changes against the real session. Only `bapirlo-apply` puts things live.
- Never push unless the owner asks. The repo is public: no secrets, personal data or fan art. The wallpaper art is third-party and is never committed.

## Never without asking the owner first
- `sudo`, `pacman`, `paru` or any other package manager. If you need one, write it on your task in TASKS.md and let the owner decide. `bapirlo-apply` is the only script that uses sudo, and only the owner runs it.
- The bootloaders (Limine and GRUB), partitions, `fstab`, EFI, the initramfs, and the login setup (GDM, LightDM).

## How you work
1. Take a task from `TASKS.md`. Set yourself as working, name your branch, and run `tools/board "<agent>: claim <task>"`. Never start a task someone else holds or touch files another open task owns.
2. Make small commits with clear messages: one purpose each, saying what changed and why.
3. Test risky extension code with `tools/test-ext UUID`. It runs in a separate GNOME Shell, so a bug can't freeze the desktop. Never test on the real session.
4. Add an entry to `CHANGELOG.md` saying what changed and what the owner will notice.
5. Run `tools/check --full` and paste the result into your report. A task isn't done until it passes. Say plainly what you could not test.

## The loop
1. **Build:** one agent builds on its branch in its worktree.
2. **Check:** that agent runs `tools/check --full`, sets the task to `review` on the board, and hands over.
3. **Review:** the other agent runs `tools/check --ref <branch> --full`, reads `git diff main...<branch>`, and writes findings in `REVIEW.md`. Reviewers don't edit the branch.
4. **Fix:** the builder fixes each finding, marks it fixed with the commit, and asks for a re-check.
5. **Approve:** the owner reads the summary and approves. Only the owner approves.
6. **Merge and apply:** the owner runs `bapirlo-apply <branch>`. Merging happens inside that command, after the checks and the snapshot, because a merge into `~/bapirlo-os` is live at once. Never run `git merge` into `main` yourself.
7. **Verify:** if JavaScript changed, the owner logs out and in, then runs `bapirlo-apply --verify`. It rolls back on new errors.

Only one branch goes live at a time. Finish its verify before the next.

## Review standard
Check the diff against these rules and for: bugs, hangs (anything synchronous in GNOME Shell), leaks (signals, timers, grabs, subprocesses not released in `disable()`), live-system side effects, secrets or personal data, and missing tests or changelog. Each finding gets a severity (`blocker`, `should-fix`, `nit`), a `file:line`, and what goes wrong.

## Shared files
- `TASKS.md` and `REVIEW.md` are links to one shared copy in `~/bapirlo-os-board`. Edit them normally and run `tools/board "what changed"`. Don't `git add` them on your branch.
- `CHANGELOG.md` lives on your branch. Add to the top; merges keep both sides.

## Tools
| Command | What it does |
|---|---|
| `tools/check` | Everything: lint, syntax, metadata against this GNOME version, schemas, secrets, tests |
| `tools/check --full` | Also loads each changed extension in an isolated GNOME Shell |
| `tools/check --ref BRANCH` | The same on another branch, in a throwaway checkout. It can't change that branch |
| `tools/check --quick` | Staged files only. The pre-commit hook runs it |
| `tools/test-ext UUID` | Extension in a separate GNOME Shell window. Add `--headless` for no window |
| `tests/run-all` | Fast tests. Add new ones here |
| `tests/apply-sim.sh` | Proves `bapirlo-apply`'s safety paths in a sandbox. Run it if you change that script |
| `logs/apply.log` | What every `bapirlo-apply` run did and why it stopped. Git-ignored. Read it before saying what was applied |
| `bash tools/dev-setup.sh` | Reinstalls the lint tools privately under `~/.local/share/bapirlo-dev` |

Old scripts carry lint warnings: warnings fail only in files your branch changes, errors fail everywhere.

GNOME gotchas: never block the Shell's main loop. Overwriting a file the shell has open crashes it, so install with one rename (`lib/kuro-install.sh`). See `MANUAL.md` for what each feature does.
