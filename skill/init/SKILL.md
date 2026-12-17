---
name: markit-init
description: Initialize Markit (click-to-edit queue) for the current project. Use when the user asks to set up/install/connect Markit in this project, or to add the markit queue to a new repo. Registers the project in Markit's state dir outside the project and hands back the bridge + one-line snippet steps.
---

# Markit — project init

Markit state lives outside the target project. Never copy tool files
into the project, and never edit project HTML. The user pastes the
one-line snippet themselves.

## 1. Locate the Markit install

Resolve `MARKIT_HOME` once:

```sh
MARKIT_HOME="${MARKIT_HOME:-$HOME/Documents/Tools/markit}"
```

Verify `$MARKIT_HOME/eq.js` exists. If not, ask the user where they
cloned Markit — do not clone or vendor it into the project.

## 2. Register the project

```sh
node "${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js" init --project "$PWD"
```

Add `--origin <url>` only when the user gave a dev-server origin (for
example `http://localhost:5173`); `init` validates and stores it in the
state dir. To connect the queue panel's play button to the user's coding
agent CLI, pass `--drain-cmd '<command>'`; any shell command works and
is persisted in the state dir. Without it, Markit uses `opencode` when
installed, else falls back to copying a prompt. Ask the user which agent
CLI they use if unsure — never guess. `init` is idempotent — safe to
re-run. It prints the project id, the state dir (outside the project), the
exact serve command, the tokenized script snippet, and the tokenized
gallery URL. The token is generated once and stored in `project.json`;
re-running `init` keeps it. Existing snippets without a token stop working;
re-run `init` or `eq url --project "$PWD"` to print the new one.

## 3. Make the drain skill available

Copy `"${MARKIT_HOME:-$HOME/Documents/Tools/markit}/skill/SKILL.md"` into the skills folder your agent
loads (for example `~/.config/opencode/skills/markit/SKILL.md`) if the
`markit` skill is not already available. The `markit-init` and
`markit-versions` skills can be copied the same way, next to it. If you
are unsure where skills load from, ask the user — never guess a
project-local skills folder into existence.

## 4. Hand back next steps

Relay from the `init` output, verbatim where possible:

- the serve command to start the bridge (use `serve --all` to serve every
  initialized project from one bridge, or `serve --project <path>` for one)
- the exact one-line snippet to paste before `</body>` in their site's
  HTML entry: `<script src="http://127.0.0.1:<port>/inject.js?project=<projectId>&token=<token>"></script>`
- the tokenized gallery URL:
  `http://127.0.0.1:<port>/gallery?project=<projectId>&token=<token>`
- queued edits drain via the `markit` skill or the queue panel's play
  button (configured with `--drain-cmd` or `EQ_DRAIN_CMD`)

Do not edit project HTML yourself; give the user the snippet to paste.
