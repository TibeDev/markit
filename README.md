<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-amber.svg">
    <img src="brand/logo.svg" alt="Markit" width="360">
  </picture>
</p>

# Markit

Point at an element on your dev site. Queue the edit, text change, deletion,
or delete all matching elements. Let your coding agent apply it.

Markit adds a click-to-edit overlay to your local dev page, queues changes
outside your project, and lets your agent apply them in order. No `<script>`
tag or project change is needed.

![Picking a heading on a dev site with Markit active](docs/preview-pick.png)

## What you get

- **Zero footprint.** The local dev proxy injects the overlay at runtime;
  project files stay untouched.
- **Fast edits.** Pick an element to edit, change text in place, delete it, or
  delete all elements with the same tag and class set.
- **Layout-safe deletes.** Task fingerprints include layout context so the
  agent checks surrounding CSS before removing an element.
- **Automatic apply.** Queued tasks drain immediately when configured. Set
  `EQ_AUTO_DRAIN=0` to opt out.
- **Design versions.** Publish standalone HTML variants, review them in a
  gallery, and apply one back to your project.

| Queue panel | Versions gallery |
| --- | --- |
| ![Queue panel](docs/preview-queue.png) | ![Versions gallery](docs/preview-gallery.png) |

## Quick start

Needs Node >= 18. No dependencies.

```sh
# 1. Register the project (state stays outside the repo)
node ~/Documents/Tools/markit/eq.js init \
  --project /absolute/path/to/project \
  --origin http://localhost:5173 \
  --drain-cmd 'claude -p "Drain the markit queue for this project"'

# 2. Serve the bridge and proxy your existing dev server
node ~/Documents/Tools/markit/eq.js serve \
  --project /absolute/path/to/project \
  --proxy http://localhost:5173 \
  --proxy-port 7340
```

Open `http://127.0.0.1:7340/`, not the raw dev server. The loopback proxy
forwards assets, API calls, SSE, and WebSockets, and injects the overlay into
HTML responses. `--origin` is optional for loopback dev servers. Without
`--drain-cmd`, Markit uses `opencode` when available.

`serve --all` serves every initialized project from one bridge (`--proxy`
requires `--project`). If the proxy cannot be used, paste the snippet from
`init` before `</body>`:

```html
<script src="http://127.0.0.1:7331/inject.js?project=<projectId>&token=<token>"></script>
```

Each project gets a random token in `project.json`. Re-run `init` or
`eq url --project "$PWD"` to print the current snippet.

## How it works

1. **Pick.** Click the bottom-right ball to arm picking. Click again or press
   `Esc` to disarm.
2. **Choose.** Click an element. The popup offers **Edit**, **Delete**,
   **Text**, and **Delete all**. Delete all shows its match count before
   queueing.
3. **Queue.** Press `Enter` to queue. Tasks persist across reloads and bridge
   restarts.
4. **Review.** Open the **Queue** pill to edit or delete queued tasks. A drain
   starts automatically when a task is queued and a drain command is set.

If the bridge is down, the overlay keeps your selection and shows an error.
Without a drain command, tasks stay queued until the `markit-drain` skill
applies them.

## Drain configuration

Drains run in the project root with `EQ_CLI`, `EQ_PROJECT`, `EQ_PROJECT_ID`,
and `EQ_STATE_DIR` set. Resolution order: `EQ_DRAIN_CMD`, then `init
--drain-cmd`, then `opencode` on `PATH`.

```sh
# Disable automatic draining
EQ_AUTO_DRAIN=0 node ~/Documents/Tools/markit/eq.js serve --project "$PWD"

# Override the command for one bridge
EQ_DRAIN_CMD='my-agent drain' node ~/Documents/Tools/markit/eq.js serve --project "$PWD"
```

Only set a drain command if you accept unattended local edits: any local page
that knows the project token could trigger it.

## CLI and versions

```sh
EQ="node ~/Documents/Tools/markit/eq.js"
$EQ url    --project "$PWD"  # tokenized gallery URL and snippet
$EQ open   --project "$PWD"  # open gallery, or reuse the open tab
$EQ status --project "$PWD"  # task counts
$EQ list   --project "$PWD"  # task table
$EQ drain  --project "$PWD"  # claim queued tasks in order
$EQ done   <taskId> --project "$PWD" --note "applied"
$EQ fail   <taskId> --project "$PWD" --reason "why"
$EQ reset  --project "$PWD"  # claimed -> queued after an interrupted drain

$EQ versions --clear --project "$PWD"
$EQ publish --project "$PWD" --file /tmp/opencode/variant-a.html --label "Variant A"
$EQ publish --project "$PWD" --file /tmp/opencode/hero-bold.html \
  --section "Hero" --label "Bold" \
  --size "Desktop=1440x900" --size "Mobile=390x844"
$EQ versions --project "$PWD"
```

`publish` copies a self-contained HTML preview into the state dir, never your
project. `--section` groups gallery buttons; `--size` adds viewport buttons.
`eq open` reuses an open gallery tab, and that tab reloads when a new batch is
published. Previews include the overlay: picking inside one queues edits for
that `versionId`. Applying never changes the stored preview.

The `markit-versions` skill infers style versus layout variants from the
prompt and asks only when intent is unclear.

## Agent skills

Copy the skill folders into your agent's skills directory, for example
`~/.config/opencode/skills/`.

| Skill | File | Purpose |
| --- | --- | --- |
| **markit-drain** | `skill/drain/SKILL.md` | Drains tasks in order with verification and layout-safe delete rules. |
| **markit-start** | `skill/start/SKILL.md` | Registers the project, starts bridge and proxy, opens the site. |
| **markit-versions** | `skill/versions/SKILL.md` | Generates and publishes versions, then asks for your opinion. |

Fingerprints include `layout` context and `visual` style hints (computed
styles, pseudo-elements, styled descendants) so agents preserve layout and map
visual requests to what is rendered.

## Development and storage

State lives under `$XDG_STATE_HOME/markit/<projectId>/` (default
`~/.local/state/markit/`), override with `--state-dir` or `EQ_STATE_DIR`.
Files: `project.json`, `queue.json`, and `versions/<versionId>/`.

- `eq.js`: bridge, CLI, task store, and versions.
- `proxy.js`: loopback dev proxy for runtime overlay injection.
- `overlay.js`, `web/`: in-page overlay, gallery client, and styles.
- `test/eq.test.js`: built-in test suite.

```sh
node --test
```

Covers the task store, CLI, HTTP API, proxy, and version publishing. Manual
checks should use a dev page outside this repo.

## Known limitations

- Plain `http` dev servers only. HTTPS upstream interception is not handled,
  and strict CSP may still block injection; the proxy adjusts CSP best-effort.
- Proxy HMR WebSockets, cookies/domain attributes, redirects, compressed HTML,
  and streaming are best-effort. Strict host/origin checks may reject the
  rewritten upstream origin.
- No React or Vue source mapping. Element identity is a DOM fingerprint; the
  agent re-verifies it and fails on stale or ambiguous matches.
- Delete all matches the same tag and exact class set anywhere on the page.
  Generic classes can match broad components; the popup shows the match count.
- Clicks inside iframes or shadow DOM land on the host element.
- Published previews run scripts on the bridge origin. Only publish previews
  you generated locally.
- Bridge and proxy bind loopback only and use a per-project token. Any local
  page that learns the token could call the API.
- No drag-to-reorder, automatic edits without an agent, or task screenshots.

Vibe coded with AI coding agents, in the open. MIT licensed — see [`LICENSE`](LICENSE).
