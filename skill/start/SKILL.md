---
name: markit-start
description: Set up Markit for the current project, start the bridge and local site, and open the real page in the browser with the click-to-edit overlay ready. Use when the user asks to set up Markit, start Markit, open the editor, or get their page ready for picking elements to queue edits.
---

# Markit — setup and open editing

Get the user's actual site open with the Markit overlay loaded. Do not open
the bridge landing page as the editing surface; it is only a static
setup/status page for the project id and injection snippet.

## 1. Locate Markit and register the project

Resolve Markit once:

```sh
MARKIT_HOME="${MARKIT_HOME:-$HOME/Documents/Tools/markit}"
```

Verify `$MARKIT_HOME/eq.js` exists. If not, ask the user where Markit lives.
Do not vendor Markit into the project.

Run:

```sh
node "$MARKIT_HOME/eq.js" init --project "$PWD"
```

Add `--origin <url>` only when the site is served from an origin the
bridge would not accept by default (loopback origins such as
`http://localhost:5173` and `http://127.0.0.1:8000` work by default). Add
`--drain-cmd '<command>'` only when you know which agent CLI runs queue
drains; otherwise let `init` use its `opencode` default or clipboard
fallback. `init` is idempotent and prints the project id, serve command,
snippet, and gallery URL. State stays outside the project.

## 2. Ensure the bridge is running

Check whether a Markit bridge on port `7331` already serves this project:

```sh
curl -fsS http://127.0.0.1:7331/
```

Reuse it when the response is a Markit page and lists this project id. If
the port is busy with something else, or another single-project bridge is
using it, pick a free port and use it everywhere below.

If no usable bridge is running, start one in the background with the
project's port:

```sh
node "$MARKIT_HOME/eq.js" serve --project "$PWD" --port 7331
```

Use the environment's background runner so the command does not block the
session, and wait until the bridge responds. Then resolve the tokenized
snippet and gallery URL for the chosen port:

```sh
node "$MARKIT_HOME/eq.js" url --project "$PWD" --port <port>
```

## 3. Put the injection line in the served HTML

Markit only needs one script line before `</body>`:

```html
<script src="http://127.0.0.1:<port>/inject.js?project=<projectId>&token=<token>"></script>
```

Find the HTML entry that serves the page the user wants to edit. If an
existing `inject.js?project=<projectId>` line is already present, keep one
instance and update its port and token to match the output above. If none
is present, insert the exact line immediately before `</body>` (or at the
end when there is no closing body tag). Touch nothing else in the file.

If the entry file is ambiguous (for example several HTML pages or a
generated template), do not guess: give the user the exact line and the
file or template where it belongs, then continue to open the page if it is
already wired.

## 4. Serve and open the real site

Use the project's existing dev server when one is configured or already
running (check `package.json` scripts and common framework defaults). For a
plain static site, start a local HTTP server in the background from the
project root, for example:

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Choose a free loopback port if that one is taken. Verify the served HTML
contains the injection line and that the bridge returns the script with
HTTP 200:

```sh
curl -fsS http://127.0.0.1:<sitePort>/ | grep -F 'inject.js?project='
curl -fsS -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:<port>/inject.js?project=<projectId>&token=<token>'
```

Open the site URL in the user's browser (for example `xdg-open <url>` on
Linux, `open <url>` on macOS). Open the page containing the overlay, not the
bridge landing page. Open the versions gallery only when the user is
reviewing published versions.

## 5. Report

Tell the user the opened page URL and that a small Markit ball plus a
Queue pill should appear at the bottom right. Click the ball to arm
picking, click an element for Edit / Delete / Text / Duplicate, and click
the Queue pill to review tasks. Say that queued changes apply when the
queue drains (the play button or asking the agent to drain Markit). Note
that both the bridge and site server must stay running, and that HTTPS
pages or strict CSP can block the HTTP injection script.
