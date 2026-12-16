---
name: markit-init
description: Initialize Markit (click-to-edit queue) for the current project. Use when the user asks to set up/install/connect Markit in this project, or to add the markit queue to a new repo. Registers the project in Markit's state dir outside the project, gitignores local markit files, and hands back the bridge + bookmarklet steps.
---

# Markit — project init

Markit lives completely outside the target project. Never copy tool
files into the project, and never edit project HTML. The only write
allowed inside the project is one `.gitignore` line (git repos only).

## 1. Locate the Markit install

Use `$MARKIT_HOME` if set, else `~/Documents/Tools/markit`. Verify
`$MARKIT_HOME/eq.js` exists. If neither works, ask the user where they
cloned Markit — do not clone or vendor it into the project.

## 2. Register the project

```sh
node "$MARKIT_HOME/eq.js" init --project "$PWD"
```

Add `--origin <url>` only when the user gave a dev-server origin (for
example `http://localhost:5173`); `init` validates and stores it in the
state dir. `init` is idempotent — safe to re-run. It prints the project
id, the state dir (outside the project), and the exact serve command.

## 3. Gitignore (git repos only)

If `git -C "$PWD" rev-parse --git-dir` succeeds, make sure `$PWD/.gitignore`
contains a line `.markit/` (append if missing; create the file with just
that line if none exists). This keeps any local Markit files out of the
user's repo. If the project is not a git repo, skip this step.

## 4. Make the drain skill available

Copy `$MARKIT_HOME/skill/SKILL.md` into the skills folder your agent
loads (for example `~/.config/opencode/skills/markit/SKILL.md`) if the
`markit` skill is not already available. The `markit-init` and
`markit-versions` skills can be copied the same way, next to it. If you
are unsure where skills load from, ask the user — never guess a
project-local skills folder into existence.

## 5. Hand back next steps

Relay from the `init` output, verbatim where possible:

- the serve command to start the bridge (one bridge per project/port)
- open `http://127.0.0.1:<port>/` and drag the **markit** link to the
  bookmarks bar; click it on the dev page to show the ball
- queued edits drain via the `markit` skill or the queue panel's play
  button

Do not add the auto-appear snippet line to project HTML unless the user
explicitly asks — it commits a script tag into their repo. The
bookmarklet needs zero project changes.
