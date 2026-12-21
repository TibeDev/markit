---
name: markit-start
description: Set up Markit (click-to-edit queue) for the current project, start the bridge and local dev proxy, and open the real site with the editing overlay. Use when the user asks to set up, start, install, or connect Markit, or to open the editor.
---

# Markit — start

Markit state lives outside the target project. Never copy tool files
into the project, and never edit project HTML. The local dev proxy injects
the overlay at runtime, so no `<script>` line is needed in project files.
Keep the manual snippet only as an explicit fallback when the proxy cannot
be used (for example a dev server the proxy cannot front). Existing Markit
script tags in project files are harmless but no longer required.

## 1. Locate Markit and register the project

Resolve `MARKIT_HOME` once:

```sh
MARKIT_HOME="${MARKIT_HOME:-$HOME/Documents/Tools/markit}"
```

Verify `$MARKIT_HOME/eq.js` exists. If not, ask the user where they
cloned Markit — do not clone or vendor it into the project.

Run:

```sh
node "${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js" init --project "$PWD"
```

Add `--origin <url>` only when the user gave a dev-server origin (for
example `http://localhost:5173`); `init` validates and stores it in the
state dir. Queued tasks apply automatically as soon as they are queued when
a drain command exists. To connect automatic draining to the user's coding
agent CLI, pass `--drain-cmd '<command>'`; any shell command works and is
persisted in the state dir. Without it, Markit uses `opencode` when
installed; if none is available, tasks stay queued and the user can ask an
agent to drain Markit. Ask the user which agent CLI they use if unsure —
never guess. `init` is idempotent — safe to re-run. It prints the project
id, the state dir (outside the project), the exact serve command, the
manual fallback snippet, and the tokenized gallery URL. The token is
generated once and stored in `project.json`; re-running `init` keeps it.
Existing snippets without a token stop working; re-run `init` or
`eq url --project "$PWD"` to print the new one.

## 2. Make the skills available

Copy these into the skills folder your agent loads (for example
`~/.config/opencode/skills/markit-*/SKILL.md`) if they are not already
available:

- `"${MARKIT_HOME:-$HOME/Documents/Tools/markit}/skill/drain/SKILL.md"` (`markit-drain`)
- `"${MARKIT_HOME:-$HOME/Documents/Tools/markit}/skill/start/SKILL.md"` (`markit-start`)
- `"${MARKIT_HOME:-$HOME/Documents/Tools/markit}/skill/versions/SKILL.md"` (`markit-versions`)

If you are unsure where skills load from, ask the user — never guess a
project-local skills folder into existence.

## 3. Start the bridge with the local dev proxy

Determine the existing dev server upstream URL/port (for example
`http://localhost:5173`), then start the bridge in the background:

```sh
node "${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js" serve --project "$PWD" --proxy <upstream-url> --proxy-port 7340
```

Reuse an existing usable bridge/proxy when one is already running for this
project. Use `serve --all` to serve every initialized project from one
bridge; `--proxy` requires `serve --project`. Do not write anything into
project files. The bridge prints the site proxy URL, the bridge URL, and
the tokenized gallery URL.

## 4. Open the real site

Open the proxy URL (`http://127.0.0.1:7340/`, not the raw dev server URL)
in the user's browser so the overlay is injected at runtime. The proxy
forwards assets, API calls, SSE, and WebSockets and adds the bridge script
to HTML responses. Open the page the user wants to edit, not the bridge
landing page. Open the versions gallery only when the user is reviewing
published versions.

Use `node "${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js" open --project "$PWD"`
to open or reuse the versions gallery tab. Queued tasks apply automatically
after queueing when a drain command is configured (`--drain-cmd` or
`EQ_DRAIN_CMD`); set `EQ_AUTO_DRAIN=0` to opt out. Without a drain command,
tasks remain queued and the user can ask the `markit-drain` agent skill to
drain them; the queue panel has no play button.

## 5. Manual fallback

Only when the proxy cannot be used, paste the printed one-line snippet
before `</body>` in the site's HTML entry:

```html
<script src="http://127.0.0.1:<port>/inject.js?project=<projectId>&token=<token>"></script>
```

Hand back the tokenized gallery URL:

```text
http://127.0.0.1:<port>/gallery?project=<projectId>&token=<token>
```

Do not edit project HTML yourself; give the user the manual snippet only
as an explicit fallback.

## 6. Report

Tell the user the opened page URL and that a small Markit ball plus a
Queue pill should appear at the bottom right. Click the ball to arm
picking, click an element for Edit / Delete / Text / Delete all, and click
the Queue pill to review tasks. Queued changes apply automatically when a
drain command is configured; otherwise ask the `markit-drain` skill to
drain them. Note that both the bridge and site server must stay running,
and that HTTPS pages or strict CSP can block the HTTP injection script.
