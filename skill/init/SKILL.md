---
name: markit-init
description: Initialize Markit (click-to-edit queue) for the current project. Use when the user asks to set up/install/connect Markit in this project, or to add the markit queue to a new repo. Registers the project in Markit's state dir outside the project and hands back the bridge + one-line snippet steps.
---

# Markit — project init

Markit state lives outside the target project. Never copy tool files
into the project, and never edit project HTML. The local dev proxy injects
the overlay at runtime, so no `<script>` line is needed in project files.
Keep the manual snippet only as an explicit fallback when the proxy cannot
be used (for example a dev server the proxy cannot front). Existing Markit
script tags in project files are harmless but no longer required.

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
state dir. Queued tasks apply automatically as soon as they are queued when a
drain command exists. To connect automatic draining to the user's coding
agent CLI, pass `--drain-cmd '<command>'`; any shell command works and
is persisted in the state dir. Without it, Markit uses `opencode` when
installed; if none is available, tasks stay queued and the user can ask an
agent to drain Markit. Ask the user which agent CLI they use if unsure —
never guess. `init` is idempotent — safe to re-run. It prints the project
id, the state dir (outside the project), the exact serve command, the
manual fallback snippet, and the tokenized gallery URL. The token is
generated once and stored in `project.json`; re-running `init` keeps it.
Existing snippets without a token stop working; re-run `init` or
`eq url --project "$PWD"` to print the new one.

## 3. Make the drain skill available

Copy `"${MARKIT_HOME:-$HOME/Documents/Tools/markit}/skill/SKILL.md"` into the skills folder your agent
loads (for example `~/.config/opencode/skills/markit/SKILL.md`) if the
`markit` skill is not already available. The `markit-init` and
`markit-versions` skills can be copied the same way, next to it. If you
are unsure where skills load from, ask the user — never guess a
project-local skills folder into existence.

## 4. Hand back next steps

1. Start the bridge and dev proxy. Determine the existing dev server
   upstream URL/port (for example `http://localhost:5173`), then run:
   ```sh
   node "${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js" serve --project "$PWD" --proxy <upstream-url> --proxy-port 7340
   ```
   (or reuse an existing bridge/proxy). Use `serve --all` to serve every
   initialized project from one bridge; `--proxy` requires
   `serve --project`. Do not write anything into project files.
2. Open the proxy URL (`http://127.0.0.1:7340/`, not the raw dev server
   URL) so the overlay is injected at runtime. The proxy forwards assets,
   API calls, SSE, and WebSockets and adds the bridge script to HTML
   responses. The bridge prints the site proxy URL, the bridge URL, and
   the tokenized gallery URL.
3. Use `node .../eq.js open --project "$PWD"` to open or reuse the versions
   gallery tab. Queued tasks apply automatically after queueing when a
   drain command is configured (`--drain-cmd` or `EQ_DRAIN_CMD`); set
   `EQ_AUTO_DRAIN=0` to opt out. Without a drain command, tasks remain
   queued and the user can ask the `markit` agent skill to drain them; the
   queue panel has no play button.
4. Manual fallback only when the proxy cannot be used: paste the printed
   one-line snippet before `</body>` in the site's HTML entry:
   `<script src="http://127.0.0.1:<port>/inject.js?project=<projectId>&token=<token>"></script>`
   and hand back the tokenized gallery URL:
   `http://127.0.0.1:<port>/gallery?project=<projectId>&token=<token>`.

Do not edit project HTML yourself; give the user the manual snippet only
as an explicit fallback.
