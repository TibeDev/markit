<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-amber.svg">
    <img src="brand/logo.svg" alt="Markit" width="360">
  </picture>
</p>

# Markit

Point at an element on your dev site. Queue the edit, text change, duplicate,
or deletion. Let your coding agent apply it.

Markit puts a tiny overlay on your local dev page. Click any element, add a
note, edit its text in place, duplicate it, or mark it for deletion, and the
task lands in a local queue. Your coding agent drains the queue in order,
re-verifies every selector, and applies the change.

Markit also publishes standalone HTML design variants to a gallery. Preview
each variant full-viewport from a floating panel, pick an element inside a
preview, or queue applying a variant to your project.

State lives outside your project. The only project change is one `<script>`
line pasted into your site. See [Storage](#storage).

Vibe coded with AI coding agents, in the open.

## Preview

Pick elements on your dev site, manage the queue from the overlay, and
review generated variants in the gallery.

![Picking a heading on a dev site with Markit active](docs/preview-pick.png)

| Queue panel | Versions gallery |
| --- | --- |
| ![Queue panel with queued edits, edit and delete actions, and the play button](docs/preview-queue.png) | ![Versions gallery showing three variants and the apply button](docs/preview-gallery.png) |

## Quick start

Needs Node >= 18. No dependencies, no `npm install`.

### 1. Register your project

`init` writes to Markit's state dir only. Nothing goes into your project.

```sh
node ~/Documents/Tools/markit/eq.js init \
  --project /absolute/path/to/project \
  --origin http://localhost:5173
```

`--origin` is optional. The bridge accepts loopback origins by default; set
this when your dev server uses another origin.

To configure the queue panel's play button, add
`--drain-cmd '<command>'` to `init`. Any agent CLI or shell command works,
for example `--drain-cmd 'claude -p "Drain the markit queue for this project"'`.
See [Drain command](#drain-command).

### 2. Start the bridge

Serve one project:

```sh
node ~/Documents/Tools/markit/eq.js serve \
  --project /absolute/path/to/project
```

Or serve every initialized project from one bridge:

```sh
node ~/Documents/Tools/markit/eq.js serve --all
```

`serve` requires exactly one of `--project <path>` or `--all`. The bridge
binds `127.0.0.1:7331` only. Use `--port 7332` for a second bridge. If the
port is taken, the bridge exits with an error. `serve --all` discovers
projects lazily: projects initialized while it runs work without a restart.
The root page at `http://127.0.0.1:7331/` lists every project with its
tokenized gallery link.

### 3. Paste one line into your site

Add this before `</body>` in your site's HTML entry. `init` prints the exact
tokenized line, and `eq url --project <path>` prints it again without
re-running init:

```html
<script src="http://127.0.0.1:7331/inject.js?project=<projectId>&token=<token>"></script>
```

Each project gets its own random token, stored in `project.json` outside the
project. The token is required on project pages, scripts, previews, and API
routes. Old snippets without a token stop working after refresh; re-run
`init` or `eq url --project "$PWD"` to get the new snippet. This line is
committed to your repo. If the bridge is down, the script fails to load and
your page is unaffected. The demo site next to this tool (`../test-site/`)
uses this install.

## How queueing works

1. **Pick.** A ball appears at the bottom-right, next to a **Queue** pill
   showing the task count. It lives in a shadow DOM host, so page CSS cannot
   restyle it. Click the ball to arm picking. Click it again, or press `Esc`,
   to disarm. Hover highlights the element and shows its selector.
2. **Choose.** Click an element. A popup opens with **Edit**, **Delete**,
   **Text**, and **Duplicate**. Markit fingerprints the element silently: a
   unique `#id`, or a path with `:nth-of-type` segments. With the popup open,
   `Esc` cancels back to picking.
3. **Queue.** **Delete** queues removal at once, with no comment needed.
   **Text** edits the element's text in place on plain-text elements and
   text-like form controls: `Enter` saves, `Esc` cancels, blur saves; nested
   markup is rejected with a popup error. **Duplicate** queues cloning the
   element immediately after itself. **Edit** opens a text area: type a short
   note and press `Enter` to queue it. `Shift+Enter` adds a newline; `Esc`
   cancels back to picking. You can pick the next element right away. No
   agent is involved yet.
4. **Review.** Click the **Queue** pill to open the task list. Edit or delete
   queued tasks there; task meta tags show `text`, `duplicate`, and `delete`
   actions. The play button starts the agent drain. Failed tasks stay visible
   with the agent's reason.

If the bridge is down, the count shows 0. Your typed note and selection are
kept, and an error is shown. Press `Enter` again once the bridge is back.
Tasks persist across page reloads and bridge restarts.

## Drain command

The queue panel's play button runs a shell command with the project root as
its working directory. The spawned command sees:

- `EQ_CLI`: absolute path to `eq.js`
- `EQ_PROJECT`: canonical project path
- `EQ_PROJECT_ID`: project id
- `EQ_STATE_DIR`: Markit state dir

Concurrent starts are refused.

The play button resolves its command in this order:

1. `EQ_DRAIN_CMD` environment variable, when set. An empty value disables
   auto-launch.
2. The command saved by `init --drain-cmd '<command>'` in `project.json`.
3. `opencode run --auto "Drain the markit queue for this project"`, when
   `opencode` is on your `PATH`.

If none is available, the play button copies a drain prompt to your
clipboard instead.

Set or override the command:

```sh
# Persist a command for one project
node ~/Documents/Tools/markit/eq.js init \
  --project "$PWD" \
  --drain-cmd 'claude -p "Drain the markit queue for this project"'

# Override per bridge
EQ_DRAIN_CMD='opencode run --auto "Drain the markit queue for this project"' \
  node ~/Documents/Tools/markit/eq.js serve --project "$PWD"

# Disable auto-launch; copy the prompt only
EQ_DRAIN_CMD='' node ~/Documents/Tools/markit/eq.js serve --project "$PWD"
```

Only set a drain command if you accept unattended local edits: any local page
that knows the project token could trigger it.

## Agent commands

Tell your agent to drain the queue. The skill in `skill/drain/SKILL.md` spells out
the procedure. Copy or link it into your agent's skills folder.

```sh
EQ="node ~/Documents/Tools/markit/eq.js"
$EQ url     --project "$PWD"                  # tokenized gallery URL + snippet
$EQ drain   --project "$PWD"                  # claim queued tasks in order
$EQ done    <taskId> --project "$PWD" --note "applied"
$EQ fail    <taskId> --project "$PWD" --reason "build failed: ..."
$EQ reset   --project "$PWD"                  # claimed -> queued, after an interrupted drain
$EQ status  --project "$PWD"                  # counts per status
$EQ list    --project "$PWD"                  # readable task table
```

Drain output prints action tags and `New text:` for `text` tasks. The skill
applies `action: "text"` by replacing the matched element's text or form
control value with the task's `value`, and `action: "duplicate"` by cloning
the matched element immediately after itself.

The skill enforces three rules:

1. One writer at a time.
2. Strict queue order.
3. Re-verify every element against current source: exact selector or id,
   then `data-*`, then text, then tag and classes. Ambiguous or missing
   matches are marked `failed` with a reason. Never guessed.

Each task also records a compact `visual` snapshot from the browser:
computed style hints for the selected element and its pseudo-elements,
plus up to 30 visible descendants that have backgrounds, borders, radii,
outlines, shadows, filters, or opacity. Style requests like "remove
borders" or "remove gradients" can be mapped to what is visibly rendered
instead of only literal CSS property names.

## Versions

```sh
$EQ versions --clear --project "$PWD"
$EQ publish --project "$PWD" --file /tmp/opencode/variant-a.html --label "Variant A"
$EQ publish --project "$PWD" --file /tmp/opencode/hero-bold.html --section "Hero" --label "Bold" \
  --size "Desktop=1440x900" --size "Mobile=390x844"
$EQ versions --project "$PWD"
```

`--section` is optional. Use it when the user asks for versions of
different sections or things: the gallery groups the version buttons by
section inside its overlay panel instead of one flat list. Omit it for a
single piece.

`--size` is optional and repeatable. Pass `Label=WIDTHxHEIGHT` in CSS
pixels for each viewport the variant was made to be reviewed at, for
example `--size "Desktop=1440x900" --size "Mobile=390x844"`. The gallery
shows those sizes as buttons next to the variant buttons (no dropdown)
and scales the preview to fit while keeping the iframe viewport at the
exact prepared width. `Full` keeps the fluid full-viewport preview.

`versions --clear` removes previously published versions from the state
dir. The `markit-versions` skill runs it before each new batch, so the
gallery only shows the latest run. `publish` copies a standalone HTML
preview into the state dir, never into your project, and prints its
version id. Write variants as single
self-contained HTML files in a temp folder outside the project. Relative
asset paths will not survive publishing.

Open the gallery at
`http://127.0.0.1:7331/gallery?project=<projectId>&token=<token>`. `eq url
--project <path>` prints the tokenized URL and snippet; the root page at
`http://127.0.0.1:7331/` lists projects with tokenized gallery links.

- The preview fills the viewport like the real site. A small ball in the
  bottom right corner opens the floating versions panel; the ball or Escape
  closes it.
- Version buttons are grouped by section and swap the full-viewport
  preview. The newest version is selected first.
- Size buttons switch the preview between `Full` and each prepared
  viewport size (`Desktop · 1440×900`, `Mobile · 390×844`).
- The Apply button queues applying the picked version to your project.

Previews get the overlay too, so picking inside a preview works like picking
on the real site. Those tasks carry the `versionId`. Applying a version never
changes the stored preview. The agent reads the preview and ports the element
into your project.

## Agent skills

Three skills ship in `skill/`. Copy the folders into your agent's skills
directory, for example `~/.config/opencode/skills/`.

| Skill | File | What it does |
| --- | --- | --- |
| **markit-drain** | `skill/drain/SKILL.md` | Drains the queue. Claims tasks in order, applies each, marks done or failed. |
| **markit-start** | `skill/start/SKILL.md` | Sets Markit up for a project: runs `eq init`, starts or reuses the bridge and local site server, adds the one-line injection script to the served HTML, and opens the real page with the editing overlay. |
| **markit-versions** | `skill/versions/SKILL.md` | "Make versions of X": clears old versions, generates standalone HTML variants, publishes the new batch, opens the gallery, and asks the user's opinion on each version through the agent's question UI. You pick. The apply button queues the port into the real project. Element picks inside a preview queue edits. |

## Storage

```text
$XDG_STATE_HOME/markit/            (default ~/.local/state/markit/)
  <projectId>/                      first 16 hex chars of SHA-256 of the
                                    canonical project path
    project.json                    { id, path, token, origin?, drainCmd? }
    queue.json                      task array, written atomically
    versions/<versionId>/preview.html   published preview, verbatim
    versions/<versionId>/meta.json      id, label, section, sizes, createdAt, sourceFilename, note
```

Override the root with `--state-dir <dir>` or `EQ_STATE_DIR`. Spawned drain
commands get the same state dir in `EQ_STATE_DIR`. Serve projects by
canonical path: a symlinked alias resolves to the same project id.

### Zero footprint

Apart from the one-line script tag you paste into your site HTML, serve,
pick, queue, drain, done: zero files inside your project change. No
`.gitignore` entry needed. Check any time:

```sh
git -C /path/to/project status --porcelain   # before
# ... full flow ...
git -C /path/to/project status --porcelain   # after: identical output
```

The test suite asserts the same: the project directory stays untouched
through CLI drain and version publish.

## Development

- `brand/`: logo SVGs and favicons used in this README and the bridge pages.
- `eq.js`: bridge server, CLI, task store, versions gallery. Start here.
- `overlay.js`: the in-page UI (ball, pick popup, queue panel). Served at
  `/inject.js`, re-read from disk on every request.
- `web/`: shared theme, page CSS, HTML templates, `layout.js` renderer,
  and `gallery.js` client script.
- `skill/`: agent skills for draining, starting, and versions.
- `test/eq.test.js`: `node --test`, built-ins only.
- `LICENSE`: MIT.

### Tests

```sh
node --test
```

Covers the task store, CLI commands, the HTTP API, and
publish/gallery/preview injection. No browser needed.

### Manual verification

The overlay is visual. Check it by hand against a fixture page outside this
repo:

1. Load your dev page. Only the ball and Queue pill should show. Pick three
   elements: one with a unique id, one that needs an `:nth-of-type` path, one
   from a repeated component. Each selector should match exactly the clicked
   element. Queue two notes, reload, and confirm both persist.
2. Publish two variants. Swap them in the gallery, apply one,
   and pick an element inside a preview. Tasks should carry `versionId`. The
   stored preview stays unchanged.
3. Drain an apply-version task and a bogus-selector task. Expect `done` for
   the first and `failed` with a reason for the second.

## Known limitations

- Plain `http` dev servers only. Loopback origins work by default; other
  origins need `init --origin`. HTTPS pages block the `http://127.0.0.1`
  script and fetch calls. Strict page CSP may block injection too. A browser
  extension is the upgrade path.
- No React or Vue source mapping. Identity is a DOM fingerprint. The agent
  re-verifies it at apply time and fails loudly on stale or ambiguous matches.
- Clicks inside iframes or shadow DOM land on the host element.
- One bridge serves one project with `serve --project`, or many with
  `serve --all`. Each project has its own random token; old snippets without
  a token stop working after refresh.
- The bridge binds loopback only. The project id routes requests; the
  per-project random token is the shared secret in snippets, gallery pages,
  previews, and API calls (`X-EQ-Token` or `token` query). HTML pages are not
  exposed with wildcard CORS. Any local page that learns the token could call
  the API; acceptable local-dev risk.
- Published previews run their scripts on the bridge origin. That is what
  lets the overlay pick inside them. Only publish previews you generated
  locally.
- No drag-to-reorder, no automatic edits without an agent in the loop, and no
  visual screenshots attached to queued tasks.
