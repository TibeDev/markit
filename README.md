<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-amber.svg">
    <img src="brand/logo.svg" alt="Markit" width="360">
  </picture>
</p>

# Markit

Point at an element on your dev site. Queue the edit, text change, deletion,
or delete all matching elements. Let your coding agent apply it.

Markit puts a tiny overlay on your local dev page. Click any element, add a
note, edit its text in place, or mark it for deletion, and the task lands in a
local queue. Your coding agent drains the queue in order, re-verifies every
selector, and applies the change. Tasks drain automatically as soon as they are
queued when a drain command is configured.

Markit also publishes standalone HTML design variants to a gallery. Preview
each variant full-viewport from a floating panel, pick an element inside a
preview, or queue applying a variant to your project.

State lives outside your project. The local dev proxy injects the overlay at
runtime, so no `<script>` line or other file change is needed in your project.
See [Storage](#storage) and [Quick start](#quick-start).

Vibe coded with AI coding agents, in the open.

## Preview

Pick elements on your dev site, manage the queue from the overlay, and
review generated variants in the gallery.

![Picking a heading on a dev site with Markit active](docs/preview-pick.png)

| Queue panel | Versions gallery |
| --- | --- |
| ![Queue panel with queued edits, edit and delete actions](docs/preview-queue.png) | ![Versions gallery showing three variants and the apply button](docs/preview-gallery.png) |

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

To configure automatic draining, add `--drain-cmd '<command>'` to `init`.
Any agent CLI or shell command works, for example
`--drain-cmd 'claude -p "Drain the markit queue for this project"'`. See
[Drain command](#drain-command).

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

### 3. Proxy your dev server (injection-free)

Start the bridge in front of your existing dev server:

```sh
node ~/Documents/Tools/markit/eq.js serve \
  --project /absolute/path/to/project \
  --proxy http://localhost:5173 \
  --proxy-port 7340
```

Open the proxy URL (`http://127.0.0.1:7340/`), not the raw dev server URL.
The proxy listens on loopback only, forwards assets, API calls, SSE, and
WebSockets to the upstream, and injects the tokenized overlay script into
HTML responses at runtime. Navigation, gzip/br HTML, CSP, redirects, and HMR
WebSockets are handled. Nothing is written into the project.

The bridge prints the bridge URL, the site proxy URL, and the tokenized
gallery URL. Use `--proxy-port` to pick another proxy port. `--proxy` cannot
be combined with `serve --all`.

**Manual fallback.** If the proxy cannot be used, paste the one-line snippet
printed by `init` before `</body>` in your site's HTML entry:

```html
<script src="http://127.0.0.1:7331/inject.js?project=<projectId>&token=<token>"></script>
```

Each project gets its own random token, stored in `project.json` outside the
project. The token is required on project pages, scripts, previews, and API
routes. Old snippets without a token stop working after refresh; re-run
`init` or `eq url --project "$PWD"` to get the new snippet. Existing Markit
script tags in project files are harmless but no longer required. If the
bridge is down, the script fails to load and your page is unaffected.

## How queueing works

1. **Pick.** A ball appears at the bottom-right, next to a **Queue** pill
   showing the task count. It lives in a shadow DOM host, so page CSS cannot
   restyle it. Click the ball to arm picking. Click it again, or press `Esc`,
   to disarm. Hover highlights the element and shows its selector.
2. **Choose.** Click an element. A popup opens with **Edit**, **Delete**,
   **Text**, and **Delete all**. Markit fingerprints the element silently: a
   unique `#id`, or a path with `:nth-of-type` segments. With the popup open,
   `Esc` cancels back to picking.
3. **Queue.** **Delete** queues removal at once, with no comment needed.
   **Delete all** queues removing every element with the same tag and exact
   class set anywhere on the page; the button's label includes the match
   count before queueing. **Text** edits the element's text in place on
   plain-text elements and text-like form controls: `Enter` saves, `Esc`
   cancels, blur saves; nested markup is rejected with a popup error. **Edit**
   opens a text area: type a short note and press `Enter` to queue it.
   `Shift+Enter` adds a newline; `Esc` cancels back to picking. You can pick
   the next element right away. No agent is involved yet.
4. **Review.** Click the **Queue** pill to open the task list. Edit or delete
   queued tasks there; task meta tags show `text`, `delete`, and `delete-all`
   actions. Tasks apply automatically as soon as they are queued when a drain
   command is configured; without one they stay queued for the `markit`
   skill. Failed tasks stay visible with the agent's reason.

If the bridge is down, the count shows 0. Your typed note and selection are
kept, and an error is shown. Press `Enter` again once the bridge is back.
Tasks persist across page reloads and bridge restarts.

## Drain command

When a drain command is configured, the bridge starts it automatically as
soon as a task is queued. Tasks queued while a drain is running stay queued
and start automatically when the running drain exits (claimed tasks are not
auto-retried). Concurrent starts are refused.

The command runs with the project root as its working directory and sees:

- `EQ_CLI`: absolute path to `eq.js`
- `EQ_PROJECT`: canonical project path
- `EQ_PROJECT_ID`: project id
- `EQ_STATE_DIR`: Markit state dir

The drain command resolves in this order:

1. `EQ_DRAIN_CMD` environment variable, when set. An empty value disables
   auto-launch.
2. The command saved by `init --drain-cmd '<command>'` in `project.json`.
3. `opencode run --auto "Drain the markit queue for this project"`, when
   `opencode` is on your `PATH`.

If none is available, tasks stay queued and the user can ask an agent to
drain Markit with the `markit-drain` skill. Set `EQ_AUTO_DRAIN=0` to disable
automatic draining entirely (manual `eq drain` still works).

Set or override the command:

```sh
# Persist a command for one project
node ~/Documents/Tools/markit/eq.js init \
  --project "$PWD" \
  --drain-cmd 'claude -p "Drain the markit queue for this project"'

# Override per bridge
EQ_DRAIN_CMD='opencode run --auto "Drain the markit queue for this project"' \
  node ~/Documents/Tools/markit/eq.js serve --project "$PWD"

# Disable automatic draining for this bridge
EQ_AUTO_DRAIN=0 node ~/Documents/Tools/markit/eq.js serve --project "$PWD"

# Disable auto-launch; tasks stay queued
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
$EQ open    --project "$PWD"                  # open gallery, or reuse the open tab
$EQ drain   --project "$PWD"                  # claim queued tasks in order
$EQ done    <taskId> --project "$PWD" --note "applied"
$EQ fail    <taskId> --project "$PWD" --reason "build failed: ..."
$EQ reset   --project "$PWD"                  # claimed -> queued, after an interrupted drain
$EQ status  --project "$PWD"                  # counts per status
$EQ list    --project "$PWD"                  # readable task table
```

Drain output prints action tags, `Match: <tag>.<classes> (count: <n>)` for
`delete-all` tasks, and `New text:` for `text` tasks. The skill applies
`action: "text"` by replacing the matched element's text or form control
value with the task's `value`. Layout-safe deletion rules in the skill cover
both `delete` and `delete-all` elements, including extra layout context in
the fingerprint. The backend still accepts `action: "duplicate"` from old
queued tasks.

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
`http://127.0.0.1:7331/gallery?project=<projectId>&token=<token>`, or let
`eq open --project <path>` open it. `eq open` checks gallery presence and
reuses an already open gallery tab instead of opening a new tab every run;
an open tab polls the version list and reloads itself when a new batch
publishes. The `markit-versions` skill classifies the prompt as style
variants, layout variants, or both, and asks only when the intent is
unclear. `eq url --project <path>` prints the tokenized URL and snippet; the
root page at `http://127.0.0.1:7331/` lists projects with tokenized gallery
links.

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
| **markit-drain** | `skill/drain/SKILL.md` | Drains the queue. Claims tasks in order, applies each with layout-safe delete rules, marks done or failed. |
| **markit-start** | `skill/start/SKILL.md` | Sets Markit up for a project: runs `eq init`, starts the bridge with the local dev proxy, and hands back the proxy URL. Nothing lands in the project. |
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

With the local dev proxy, serve, proxy, pick, queue, drain, done: zero files
inside your project change. No `<script>` tag, `.gitignore` entry, or config
file is needed. Check any time:

```sh
git -C /path/to/project status --porcelain   # before
# ... full flow ...
git -C /path/to/project status --porcelain   # after: identical output
```

If you use the manual fallback snippet instead of the proxy, the one-line
script tag in your site HTML is the only project change.

The test suite asserts the same: the project directory stays untouched
through CLI drain and version publish.

## Development

- `brand/`: logo SVGs and favicons used in this README and the bridge pages.
- `eq.js`: bridge server, CLI, task store, versions gallery. Start here.
- `proxy.js`: loopback dev proxy that injects the overlay into HTML responses.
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
  script and fetch calls; the local proxy puts the page on a loopback origin
  and avoids mixed-content issues, but HTTPS upstream interception and
  certificate edge cases are not handled. Strict page CSP may still block
  injection; the proxy makes a best-effort CSP adjustment. A browser
  extension is the next upgrade path if the proxy is not enough.
- Proxy compatibility: HMR WebSockets, cookies/domain attributes, CSP
  variants, redirects, compressed HTML, and streaming responses are handled
  on a best-effort basis. Dev servers with strict host/origin checks may
  reject the rewritten upstream origin.
- No React or Vue source mapping. Identity is a DOM fingerprint. The agent
  re-verifies it at apply time and fails loudly on stale or ambiguous matches.
- Delete all matches the same tag and exact class set anywhere on the page;
  the popup shows the match count before queueing. Generic classes can match
  broad components, so the agent fails when source matches are ambiguous.
- Clicks inside iframes or shadow DOM land on the host element.
- One bridge serves one project with `serve --project`, or many with
  `serve --all`. Each project has its own random token; old snippets without
  a token stop working after refresh.
- The bridge and dev proxy bind loopback only. The project id routes requests;
  the per-project random token is the shared secret in snippets, gallery
  pages, previews, and API calls (`X-EQ-Token` or `token` query). HTML pages
  are not exposed with wildcard CORS. Any local page that learns the token
  could call the API; acceptable local-dev risk.
- Published previews run their scripts on the bridge origin. That is what
  lets the overlay pick inside them. Only publish previews you generated
  locally.
- No drag-to-reorder, no automatic edits without an agent in the loop, and no
  visual screenshots attached to queued tasks.
