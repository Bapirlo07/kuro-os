# Changelog

Newest first. One entry per piece of work: date, agent, branch, what changed and what the user will notice.

## bapirlo-apply keeps a log

- Every run is now recorded in `~/bapirlo-os/logs/apply.log`: the command, the time, each step, the check output, and exactly why it stopped.
- Ctrl+C, a closed terminal and a kill are recorded too. If one happens after the merge, the apply now rolls itself back.
- A new apply refuses to start if the log can't be written. Rollback and verify still work, so a full disk can't block getting back.
- What you type at the confirmation prompt is never logged, in case it's a password typed at the wrong prompt.

## 2026-11-06, Codex, codex/stability-tools
- Restored the original two-word GNOME package hold in `bapirlo-update`. Doctor now has an explicit `--test-lock` action that requests a real lock and verifies GNOME reports the screen locked; it intentionally locks the session until you unlock it.

## 2026-11-06, Codex, codex/stability-tools — script clean-up
- Removed legacy ShellCheck warnings across the script task scope; package-list parsing and destructive-path guards are safer.

## 2026-11-06, Codex, codex/stability-tools
- Kuro Doctor now treats failed checks as problems, validates the Windows drive config, and finds health helpers in its own checkout.

## 2026-11-06, Claude, claude/workflow-setup
- Two-agent workflow: AGENTS.md rules, worktrees, shared TASKS.md and REVIEW.md, tools/check, tools/test-ext, pre-commit hook, bin/bapirlo-apply.
- Baseline: committed rounds 31-36 and the Downloads tidy work, which had been uncommitted.
