# Markit

Click an element on your dev site, type a note, queue it. An agent drains
the queue later and applies the edits in order. Also: publish standalone
HTML design variants, preview them in a gallery, and queue feedback or
"port this element into the real project" tasks from inside a preview.

Zero files are ever created or modified inside your target project. All
state lives outside it (see Storage).

## Preview

Markit in action — screenshots live in `docs/` (drop captures there and
uncomment the lines below):

<!-- ![Ball, queue pill and badge](docs/preview-queue.png) -->
<!-- ![Edit popup anchored under a picked element](docs/preview-pick.png) -->
<!-- ![Versions gallery with preview and apply](docs/preview-gallery.png) -->

Live feel: start the bridge (below), open the bookmarklet landing page,
then click the demo page's ball and queue your first edit.

## Code layout

Vibe coded: built with AI coding agents, in the open.

- `eq.js` — bridge server, CLI (`init`/`serve`/`drain`/`publish`/…),
  task store, versions gallery. Start here.
- `overlay.js` — the in-page UI (ball, pick popup, queue panel).
  Served verbatim at `/inject.js`, re-read from disk per request.
- `skill/` — agent skills: `markit` (drain), `markit-init` (project
  setup), `markit-versions` (generate + publish variants, open gallery).
- `test/eq.test.js` — `node --test`, built-ins only.

## Prerequisites

- Node >= 18 (built-in modules only; no `npm install`, no dependencies)

## Start the bridge (one per project)

```sh
node ~/Documents/Tools/markit/eq.js serve --project /absolute/path/to/project
```

Register the project first (recommended): `init` records it in markit's
state dir only — **nothing is written into the project** — and prints the
serve command plus bookmarklet URL:

```sh
node ~/Documents/Tools/markit/eq.js init --project /absolute/path/to/project --origin http://localhost:5173
```

`--origin` is optional; it remembers your dev-server origin in the state
dir. Then serve:

    node ~/Documents/Tools/markit/eq.js serve --project /absolute/path/to/project

Defaults: binds `127.0.0.1:7331` only (never `0.0.0.0`). Another port:
`--port 7332`. If the port is taken, the bridge exits with a clear error.

Open `http://127.0.0.1:7331/` and drag the **markit** link to your
bookmarks bar. The bookmarklet embeds the project id, so each project gets
its own bookmarklet (use a different `--port` per bridge if you run two).

Auto-appear (optional snippet install): adds one line to your project
HTML (committed to your repo — skip it for a zero-footprint install).
Add before `</body>` in the site's HTML entry and the ball shows on
every page load, no bookmarklet click needed:

```html
<script src="http://127.0.0.1:7331/inject.js?project=<projectId>"></script>
```

The bridge must be running for that project or the script simply
fails to load and the page is unaffected. Demo: the sibling
`../test-site/index.html` folder next to this tool uses this install.

## Queue edits from the page

1. On your dev page (`http://localhost:<port>`), click the bookmarklet.
   A small round ball button appears at the bottom-right (inside a shadow
   DOM host, so page CSS cannot restyle it), with a **Queue** pill showing
   the queued count to its left. Clicking the bookmarklet again removes
   the ball (toggle).
2. Click the ball to arm picking (click it again or press `Esc` to
   disarm). Hover highlights the element; click it. A small popup under
   the element contains only **Edit** and **Delete** options (the
   element fingerprint — unique `#id`, else an ancestor path with
   `:nth-of-type` segments — is captured silently for the task).
   Pressing `Esc` while the popup is open cancels the selection and
   goes back to picking.
3. In the popup, choose **Delete** — queues removal of the element
   immediately, no comment needed — or **Edit**, which expands the
   popup to just a text area: type a short note ("make the heading
   red") and press `Enter` to queue it (`Shift+Enter` for newline,
   `Esc` cancels back to picking). The popup closes, the count badge on the ball/pill
   updates, and you can pick the next element right away — no agent
   involved.
4. Click the **Queue** pill to open the task list above the ball.
   The play (apply queue) button there starts the agent drain (bridge spawns the
   command configured via `EQ_DRAIN_CMD`, see below; without one it
   copies a drain prompt to your clipboard to paste into your agent).
   Queued tasks can be edited or deleted there; failed tasks stay
   visible with the agent's reason. If the bridge is down, the count
   shows 0 and the card keeps your typed note and selection with an
   error; press `Enter` again once the bridge is back. Tasks
   persist across page reloads and bridge restarts.


## Drain the queue (agent side)

Tell your agent to drain the queue (the skill in `skill/SKILL.md` spells
out the procedure; link/copy it into your OpenCode skills folder):

```sh
EQ="node ~/Documents/Tools/markit/eq.js"
$EQ drain   --project "$PWD"                  # claim queued FIFO, print task blocks
$EQ done    <taskId> --project "$PWD" --note "applied"
$EQ fail    <taskId> --project "$PWD" --reason "build failed: ..."
$EQ reset   --project "$PWD"                  # claimed -> queued after an interrupted drain
$EQ status  --project "$PWD"                  # counts per status
$EQ list    --project "$PWD"                  # readable task table
```

One-click start: restart the bridge with a drain command configured
and the Queue panel's play button spawns it (cwd = project
root, `EQ_PROJECT`/`EQ_PROJECT_ID` in env; concurrent starts refused):

```sh
EQ_DRAIN_CMD='opencode run --auto "Drain the markit queue for this project"' \
  node ~/Documents/Tools/markit/eq.js serve --project "$PWD"
```

Any shell command works (your agent CLI of choice). Without
`EQ_DRAIN_CMD` the button copies a drain prompt to the clipboard
instead. Only configure this on a machine where you accept unattended
local edits: any local page that knows the project id and sends the
`X-EQ-Drain: start` header could trigger it.

Rules the skill enforces: one writer at a time, strict FIFO; each task's
element is re-verified against the current source (exact selector/id →
`data-*` → text → tag+classes); ambiguous or missing matches are marked
`failed` with a reason, never guessed.

## Versions

```sh
$EQ publish --project "$PWD" --file /tmp/opencode/variant-a.html --label "Variant A"
$EQ versions --project "$PWD"
```

`publish` copies a standalone HTML preview into the state dir (never the
project) and prints its version id. Write variants as single self-contained
HTML files (inline CSS/JS or CDN URLs) in a temp folder outside the
project — relative asset paths will not survive publishing.

Gallery: `http://127.0.0.1:7331/gallery?project=<projectId>` (linked from
the landing page). Version buttons at the top (icon + label) swap the
large preview; the newest version is selected first. The expand button
toggles fullscreen preview, and the download/apply button queues
applying the picked version to the project. Previews get the overlay
auto-injected, so picking inside a preview works exactly like picking on
the real site; tasks created there carry the `versionId` and the
`apply-version`/`edit` kind described above. Applying a version never
modifies the stored preview — the agent reads it and ports the element
into the real project.

## Agent skills

Three skills ship in `skill/` — copy the folders into your agent's
skills directory (e.g. `~/.config/opencode/skills/`):

- `skill/SKILL.md` (**markit**) — drains the queue: claim tasks FIFO,
  apply each edit/delete, mark done/fail. Used by the play button's
  drain command and whenever you tell your agent to process the queue.
- `skill/init/SKILL.md` (**markit-init**) — sets Markit up for a
  project: runs `eq init`, gitignores `.markit/` in git repos, installs
  the drain skill, and hands back the bridge + bookmarklet steps.
  Nothing lands in the project except that one `.gitignore` line.
- `skill/versions/SKILL.md` (**markit-versions**) — "make versions of
  X": generates standalone HTML variants, publishes them, opens the
  gallery, and you pick (apply button queues the port into the real
  project; element picks inside a preview queue edits).

## Storage

```
$XDG_STATE_HOME/markit/            (default ~/.local/state/markit/)
  <projectId>/                            first 16 hex chars of SHA-256 of the
                                          canonical (realpath) project path
    project.json                          { id, path }
    queue.json                            task array, written atomically
    versions/<versionId>/preview.html     published preview, verbatim
    versions/<versionId>/meta.json        id, label, createdAt, sourceFilename, note
```

Override the state root with `--state-dir <dir>` (the test suite does).
Serve projects by their canonical path: a symlinked alias resolves to the
same project id via `realpath` before hashing.

## Zero-footprint guarantee

Running serve → pick → queue → drain → done against a project creates or
modifies zero files inside that project, so no `.gitignore` entry is
needed. Verify any time:

```sh
git -C /path/to/project status --porcelain   # before
# ... full flow ...
git -C /path/to/project status --porcelain   # after: identical output
```

The automated suite (`node --test`) also asserts the project directory
stays empty through CLI drain and version publish flows, using a
`--state-dir` outside the project.

## Tests

```sh
node --test
```

Covers store CRUD/claim semantics, atomic persistence, CLI commands, the
HTTP API on an ephemeral port, publish/gallery/preview injection, and
`versionId`/`kind` persistence. No browser needed.

## Manual verification (maintainer)

The overlay is visual; verify it by hand against fixture pages kept
outside this repo:

1. Plain HTML fixture on `http://localhost`: click the bookmarklet (only
   the ball + Queue pill show), click the ball, pick (a) an element with
   a unique id, (b) one needing an `:nth-of-type` path, (c) one instance
   of a repeated component. Confirm each generated selector matches
   exactly the clicked element, queue 2 notes (badge/pill count rises),
   reload the page, confirm both persist and can be edited/deleted via
   the Queue pill.
2. Gallery: publish 2 variants, open the gallery, swap versions via the
   buttons, fullscreen a preview, apply a version, pick an element inside a preview;
   confirm queued tasks carry `versionId`
   and the right `kind`, and the stored preview is unchanged.
3. Apply-version smoke: drain an `apply-version` task, confirm the
   element lands in the real project source and the task shows `done`;
   then a bogus-selector task shows `failed` with its reason in the
   queue list.

## Known limitations

- `http://localhost` dev servers only. HTTPS pages block the
  `http://127.0.0.1` script/fetch (mixed content); strict page CSP may
  block injection too. A browser extension is the upgrade path for both.
- No React/Vue source mapping: identity is a DOM fingerprint. The agent
  re-verifies it against source at apply time and fails loudly on stale
  or ambiguous matches.
- Clicks inside iframes or shadow DOM land on the host element.
- One bridge serves one project; a second project needs a second bridge
  (`--port`) and its own bookmarklet.
- The bridge binds loopback only and the project id in the bookmarklet
  acts as a shared token. Any local page that learns it could call the
  API — acceptable local-dev risk, no auth in v1.
- Published previews run their scripts on the bridge origin (that is what
  lets the overlay pick inside them). Only publish previews you generated
  locally.
- No drag-to-reorder (creation order is the order), no screenshots, no
  automatic edits without an agent in the loop.
