# Markit

Click an element on your dev site, type a note, queue it. An agent drains
the queue and applies the edits in order.

Markit also publishes standalone HTML design variants. Preview them in a
gallery, then queue feedback — or port a variant into the real project —
from inside a preview.

Nothing is ever created or modified inside your project. All state lives
outside it. See [Storage](#storage).

Vibe coded with AI coding agents, in the open.

## Preview

![Picking an element inside a fullscreen version preview](docs/preview-pick.png)

Click the ball, pick an element, click **Edit**, type a note, press
`Enter`. The task lands in the queue.

![Versions gallery with preview, fullscreen and apply](docs/preview-gallery.png)

Versions in the gallery. Pick inside a preview, or apply a whole version
to the project.

## Code layout

- `eq.js` — bridge server, CLI, task store, versions gallery. Start here.
- `overlay.js` — the in-page UI: ball, pick popup, queue panel. Served at
  `/inject.js`, re-read from disk on every request.
- `skill/` — agent skills: drain, project setup, making versions.
- `test/eq.test.js` — `node --test`, built-ins only.

## Start

Needs Node >= 18. No dependencies, no `npm install`.

Register the project first. `init` writes to Markit's state dir only —
nothing goes into your project — and prints the next commands:

```sh
node ~/Documents/Tools/markit/eq.js init --project /absolute/path/to/project --origin http://localhost:5173
```

`--origin` is optional. It remembers your dev-server origin.

Then start the bridge, one per project:

```sh
node ~/Documents/Tools/markit/eq.js serve --project /absolute/path/to/project
```

The bridge binds `127.0.0.1:7331` only. Use `--port 7332` for a second
bridge. If the port is taken, the bridge exits with an error.

Open `http://127.0.0.1:7331/` and drag the **markit** link to your
bookmarks bar. Each project gets its own bookmarklet, because the project
id is embedded in it.

### Auto-appear (optional)

Add one line before `</body>` in your site's HTML entry and the ball
shows on every page load, no bookmarklet click needed:

```html
<script src="http://127.0.0.1:7331/inject.js?project=<projectId>"></script>
```

This line is committed to your repo. Skip it for a zero-footprint
install. If the bridge is down, the script fails to load and the page is
unaffected. The demo site next to this tool (`../test-site/`) uses this
install.

## Queue edits from the page

1. On your dev page, click the bookmarklet. A ball appears at the
   bottom-right, with a **Queue** pill showing the queued count. Click
   the bookmarklet again to remove it. The ball lives in a shadow DOM
   host, so page CSS cannot restyle it.
2. Click the ball to arm picking. Click it again, or press `Esc`, to
   disarm. Hover highlights an element. Click it, and a popup appears
   under it with two options: **Edit** and **Delete**. Markit captures a
   fingerprint of the element silently — a unique `#id`, or a path with
   `:nth-of-type` segments. With the popup open, `Esc` cancels and goes
   back to picking.
3. **Delete** queues removal of the element at once, no comment needed.
   **Edit** opens a text area. Type a short note ("make the heading
   red") and press `Enter` to queue it. `Shift+Enter` adds a newline.
   `Esc` cancels back to picking. You can pick the next element right
   away — no agent involved yet.
4. Click the **Queue** pill to open the task list. The play button starts
   the agent drain (see below). Edit or delete queued tasks there.
   Failed tasks stay visible with the agent's reason.

If the bridge is down, the count shows 0 and your typed note and
selection are kept, with an error. Press `Enter` again once the bridge
is back. Tasks persist across page reloads and bridge restarts.

## Drain the queue

Tell your agent to drain the queue. The skill in `skill/SKILL.md` spells
out the procedure. Copy or link it into your agent's skills folder.

```sh
EQ="node ~/Documents/Tools/markit/eq.js"
$EQ drain   --project "$PWD"                  # claim queued tasks in order
$EQ done    <taskId> --project "$PWD" --note "applied"
$EQ fail    <taskId> --project "$PWD" --reason "build failed: ..."
$EQ reset   --project "$PWD"                  # claimed -> queued, after an interrupted drain
$EQ status  --project "$PWD"                  # counts per status
$EQ list    --project "$PWD"                  # readable task table
```

One-click start: restart the bridge with a drain command set, and the
queue panel's play button runs it (working directory = project root,
`EQ_PROJECT` and `EQ_PROJECT_ID` in env, concurrent starts refused):

```sh
EQ_DRAIN_CMD='opencode run --auto "Drain the markit queue for this project"' \
  node ~/Documents/Tools/markit/eq.js serve --project "$PWD"
```

Any shell command works. Without `EQ_DRAIN_CMD`, the play button copies
a drain prompt to your clipboard instead.

Only set a drain command if you accept unattended local edits. Any
local page that knows the project id and sends `X-EQ-Drain: start` could
trigger it.

The skill enforces three rules: one writer at a time, strict order, and
re-verify every element against current source (exact selector or id,
then `data-*`, then text, then tag and classes). Ambiguous or missing
matches are marked `failed` with a reason. Never guessed.

## Versions

```sh
$EQ publish --project "$PWD" --file /tmp/opencode/variant-a.html --label "Variant A"
$EQ versions --project "$PWD"
```

`publish` copies a standalone HTML preview into the state dir, never
into your project, and prints its version id. Write variants as single
self-contained HTML files in a temp folder outside the project. Relative
asset paths will not survive publishing.

Gallery: `http://127.0.0.1:7331/gallery?project=<projectId>`, linked
from the landing page. Version buttons swap the preview. The newest
version is selected first. The expand button goes fullscreen. The
download button queues applying the picked version to your project.

Previews get the overlay too, so picking inside a preview works like
picking on the real site. Those tasks carry the `versionId`. Applying a
version never changes the stored preview. The agent reads it and ports
the element into your project.

## Agent skills

Three skills ship in `skill/`. Copy the folders into your agent's skills
directory, for example `~/.config/opencode/skills/`.

- `skill/SKILL.md` (**markit**) — drains the queue: claim tasks in
  order, apply each, mark done or failed.
- `skill/init/SKILL.md` (**markit-init**) — sets Markit up for a
  project: runs `eq init`, adds `.markit/` to `.gitignore` in git repos,
  installs the drain skill. Nothing lands in the project except that one
  `.gitignore` line.
- `skill/versions/SKILL.md` (**markit-versions**) — "make versions of
  X": generates standalone HTML variants, publishes them, opens the
  gallery. You pick. The apply button queues the port into the real
  project. Element picks inside a preview queue edits.

## Storage

```
$XDG_STATE_HOME/markit/            (default ~/.local/state/markit/)
  <projectId>/                            first 16 hex chars of SHA-256 of the
                                          canonical project path
    project.json                          { id, path, origin? }
    queue.json                            task array, written atomically
    versions/<versionId>/preview.html     published preview, verbatim
    versions/<versionId>/meta.json        id, label, createdAt, sourceFilename, note
```

Override the root with `--state-dir <dir>`. Serve projects by canonical
path: a symlinked alias resolves to the same project id.

## Zero-footprint guarantee

Serve, pick, queue, drain, done — zero files created or modified inside
your project. No `.gitignore` entry needed. Check any time:

```sh
git -C /path/to/project status --porcelain   # before
# ... full flow ...
git -C /path/to/project status --porcelain   # after: identical output
```

The test suite asserts the same: the project directory stays untouched
through CLI drain and version publish.

## Tests

```sh
node --test
```

Covers the task store, CLI commands, the HTTP API, and
publish/gallery/preview injection. No browser needed.

## Manual verification

The overlay is visual, so check it by hand against a fixture page
outside this repo:

1. Click the bookmarklet. Only the ball and Queue pill should show.
   Click the ball and pick: an element with a unique id, one that needs
   an `:nth-of-type` path, and one instance of a repeated component.
   Each generated selector should match exactly the clicked element.
   Queue two notes, reload, and confirm both persist and can be edited
   or deleted from the Queue pill.
2. Publish two variants. Open the gallery, swap versions, go
   fullscreen, apply a version, pick an element inside a preview.
   Tasks should carry `versionId` and the right `kind`. The stored
   preview should be unchanged.
3. Drain an apply-version task and a bogus-selector task. The first
   should land in your project source and show `done`. The second
   should show `failed` with its reason in the queue list.

## Known limitations

- `http://localhost` dev servers only. HTTPS pages block the
  `http://127.0.0.1` script and fetch calls. Strict page CSP may block
  injection too. A browser extension is the upgrade path.
- No React or Vue source mapping. Identity is a DOM fingerprint. The
  agent re-verifies it at apply time and fails loudly on stale or
  ambiguous matches.
- Clicks inside iframes or shadow DOM land on the host element.
- One bridge serves one project. A second project needs a second bridge
  and its own bookmarklet.
- The bridge binds loopback only. The project id in the bookmarklet acts
  as a shared token, so any local page that learns it could call the
  API. Acceptable local-dev risk, no auth in v1.
- Published previews run their scripts on the bridge origin. That is
  what lets the overlay pick inside them. Only publish previews you
  generated locally.
- No drag-to-reorder, no screenshots, no automatic edits without an
  agent in the loop.
