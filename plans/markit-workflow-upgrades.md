# Plan: Markit editing, versions, and injection-free workflow upgrades

## Goal

Solve six Markit workflow problems in one cohesive batch:

1. Deletions are layout-aware so removing an element does not break the page.
2. The unused Duplicate button is replaced with Delete all, deleting every
   element with the same tag and class set anywhere in the page.
3. Queued tasks apply automatically with a debounced drain; no Run button.
4. `markit versions` reuses an already open gallery tab instead of opening a
   new browser tab every run.
5. Markit works without pasting a `<script>` line into the user's project,
   using a local dev proxy first. Other approaches are compared below.
6. `markit versions` infers style variants versus layout variants from the
   prompt and asks only when the intent is unclear.

## Scope and non-goals

In scope:

- Overlay selection popup changes: remove Duplicate, add Delete all with match
  count, remove the Queue panel play button.
- Layout context in element fingerprints and layout-safe delete/delete-all
  rules in the `markit-drain` skill.
- Debounced auto-drain in the bridge after new tasks are queued, with an env
  switch to disable it.
- Gallery presence tracking, `eq open` CLI, and gallery tab reuse in the
  `markit-versions` skill.
- Style-versus-layout variant classification in `markit-versions`.
- Local reverse proxy in the bridge CLI (`serve --proxy <upstream>`) that
  injects the overlay at runtime without touching project files.
- Tests, README, and skill documentation updates.

Out of scope:

- Browser extension implementation. It is documented as the next option if the
  proxy is not enough.
- HTTPS interception/certificate handling for upstream dev servers.
- Random fonts of Markit state or changes to the state directory layout.
- Removing backend support for `action: "duplicate"` from existing queues and
  tests; only the UI button is removed.
- Drag-to-reorder, React/Vue source mapping, or screenshot attachments.

## Current repository findings

- `eq.js` is a dependency-free Node bridge and CLI. `createBridge` routes
  `/api/projects/:projectId/queue`, `/versions`, `/drain`, `/gallery`,
  `/inject.js`, preview routes, and the project index. Drain spawns
  `entry.drainCmd` in `ctx.projectPath` with `X-EQ-Drain: start` and guards
  concurrent starts through `drainRunning`.
- `createTask` accepts `edit`, `delete`, `text`, and `duplicate`; it stores
  normalized fingerprints in `normalizeElement`.
- `overlay.js` renders a shadow-DOM UI. The selection popup has Edit, Delete,
  Text, and Duplicate buttons. Delete queues immediately with sentinel note
  `Delete this element`; Duplicate queues `Duplicate this element`. The queue
  panel has a play button (`#eq-apply`) that POSTs to `/drain`. Queue polling is
  every 3 seconds.
- `fingerprint(el, true)` attaches `visual` context (computed style, pseudo,
  styled descendants) but no parent/sibling layout context.
- `web/gallery.js` polls `/api/projects/:id/versions` every 1.5 seconds and
  reloads when the version list changes. `skill/versions/SKILL.md` opens the
  gallery with `xdg-open` on every run.
- `skill/drain/SKILL.md` removes `action: "delete"` elements directly without
  layout checks. It already has visual verification guidance for visual tasks.
- `skill/versions/SKILL.md` always asks for "clearly different visual
  direction per version", which biases runs toward style variants.
- `skill/start/SKILL.md` inserts the tokenized `/inject.js` script into the
  served HTML entry, which can end up in commits.
- Known limitations already name a browser extension as an upgrade path, but
  the user chose the local dev proxy direction first.
- Test suite is `node --test` with built-ins only; helpers create bridges on
  ephemeral ports and use tokenized requests.

## User decisions

- Injection-free direction: local dev proxy first.
- Delete-all matching rule: same tag and same class set anywhere on the page.
- Auto-apply behavior: debounced auto-start after queueing, with a disable
  switch.

## Design

### 1. Layout-safe deletion and Delete all

#### Overlay UI and matching (`overlay.js`, `web/overlay.css`)

- Replace the Duplicate button with a Delete all button
  (`#eq-act-delete-all`) in the same 2x2 action grid. Keep edit, text, and
  delete icons/labels; style Delete all as destructive alongside Delete.
- Remove the Duplicate icon usage and click handler from the overlay. Backend
  `duplicate` action support remains for old queued tasks and tests.
- On selection, compute the delete-all match set in the active document
  (`el.ownerDocument`, including preview iframes):
  - match key is the element's tag plus exact class set, order-insensitive;
  - selector candidate is `tag` plus escaped classes; filter candidates to
    elements whose sorted class set equals the selected element's sorted class
    set;
  - exclude the Markit shadow host and anything inside it;
  - count matches and set the button title/aria-label to include the count
    (for example `Delete all 4 matching elements`).
- Delete all sends `action: "delete-all"`, sentinel note
  `Delete all matching elements`, `match: { tag, classes: sortedClasses, count }`,
  plus the normal fingerprint, URL, and `versionId` when in a preview.
  Selecting an element with no classes still uses tag plus empty classes;
  the visible count warns how broad the match is.
- Delete remains `action: "delete"` with sentinel note `Delete this element`.

#### Layout snapshot (`overlay.js`, `eq.js`)

- Extend `fingerprint(el, true)` with a compact `layout` object:
  - `self`: display, position, float, margin, flex/grid placement,
    alignSelf/justifySelf, width/height when non-auto.
  - `parent`: selector, tag, classes, computed display, flexDirection,
    flexWrap, gridTemplateColumns, gridTemplateRows, gap, alignItems,
    justifyContent, position, childCount.
  - `siblings`: element sibling count and whether the target is the only child.
- Keep values bounded and normalized in `normalizeElement` with a whitelist,
  mirroring `normalizeVisual`. Missing/malformed `layout` is dropped, not
  rejected.

#### Task model (`eq.js`)

- Extend allowed actions to include `delete-all`.
- Normalize optional `match`:
  `{ tag: string, classes: string[], count: integer >= 0 }`.
  `delete-all` requires `match.tag` and an array `match.classes`.
- Include `match` in deduplication comparison for `delete-all`.
- CLI `drain` prints `Match: <tag>.<classes>` and the queued count when present;
  task JSON already exposes the field.
- `list` output remains compatible; action tag shows `delete-all`.

#### Agent behavior (`skill/drain/SKILL.md`)

- Add a "Layout-safe deletion" section and make it apply to both `delete` and
  `delete-all`:
  1. Locate the unique fingerprinted element first; fail loudly on ambiguity
     or missing match.
  2. Inspect the element, `layout` snapshot, and source CSS before removing:
     flex/grid children, explicit grid placement, only/last child, fixed or
     absolute positioning, spacing/gap/border contributions, and leftover
     empty layout wrappers.
  3. Remove the target and any directly owned empty layout artifact that
     existed only to position/spacing it. Adjust surrounding layout CSS when
     removal would leave an empty grid track, dangling separator, missing gap
     logic, or broken border radius/spacing. Never delete unrelated ancestors,
     siblings, or content.
  4. If the safe fix is ambiguous or requires changing unrelated layout
     structure, mark the task `fail` with the concrete reason instead of
     guessing.
  5. Verify the rendered page at the task URL when reachable using headless
     screenshots at desktop and, when the page is responsive, mobile widths;
     check the selected region for collapse, overlap, overflow, and unintended
     gaps. If unreachable, inspect the relevant DOM/CSS and report the limit.
- For `delete-all`: use `match.tag` and `match.classes` to find all source
  elements with the exact class set within the page/component scope. Apply
  the deletion once in shared source (template/map/component) when that is
  what produces the repeated instances, remove any now-empty container/grid
  wrapper, verify no matches remain, and apply the same layout verification.
  Fail if the match set is empty or ambiguous.
- Version-preview tasks still regenerate and publish a new preview; apply the
  same layout-safe rules to the preview source.

### 2. Debounced auto-apply without a Run button

#### Bridge (`eq.js`)

- Refactor drain spawning from the `/drain` route into a shared
  `startDrain(entry)` helper so manual and automatic starts share the same
  environment, concurrency guard, logging, and child cleanup.
- Add per-project auto-drain scheduling in `createBridge`:
  - After a queue POST creates a task, schedule a debounced auto-drain
    (default 800 ms idle delay) so rapid element picks batch into one drain.
  - Reset the timer when another task arrives before it fires.
  - Do not start when `EQ_AUTO_DRAIN=0`, when no `drainCmd` exists, or when a
    drain is already running for that project.
  - When a drain child exits and queued tasks remain, schedule another drain
    after the same debounce. Do not auto-retry claimed tasks.
  - Clear pending timers on server close; timers should not keep tests or the
    process alive unexpectedly.
- Allow `createBridge({ autoDrain: false, autoDrainDebounceMs })` overrides for
  tests. Keep `/api/projects/:id/drain` and `X-EQ-Drain` behavior for
  compatibility/manual invocation.
- Queue POST responses stay compatible (task object unchanged).

#### Overlay (`overlay.js`, `web/overlay.css`)

- Remove the header play button (`#eq-apply`), its play icon rules, CSS, and
  click handler. The queue panel header keeps Queue, connection status,
  refresh, and close.
- Keep existing claimed/running indicators and completion flash; they now
  react to automatic drain progress.
- Update panel copy/fallback: when no drain command exists, the task remains
  queued and the user can ask an agent to drain Markit; no play button or
  automatic clipboard prompt is required.
- Document `EQ_AUTO_DRAIN=0` as the opt-out.

### 3. Reuse an open versions gallery tab

#### Bridge presence (`eq.js`, `web/gallery.js`)

- Add an authenticated gallery event stream:
  `GET /api/projects/:id/gallery-events?token=<token>` returning
  `text/event-stream`. Keep the connection in a per-project set; send a
  comment heartbeat periodically; remove it on request close/error. This is
  reliable even when a background tab throttles timers.
- Add authenticated `GET /api/projects/:id/gallery-presence` returning
  `{ active: true|false }` based on open event streams for that project.
- In `gallery.js`, open an `EventSource` to `gallery-events` with the existing
  project id and token; close it on `pagehide`. Keep the existing 1.5-second
  versions polling so new batches reload the open tab without reopening it.

#### CLI open command (`eq.js`, `skill/versions/SKILL.md`)

- Add `eq open --project <path> [--port 7331] [--state-dir <dir>]`:
  - resolve project metadata/token;
  - query `gallery-presence` on the bridge;
  - if active, print that the gallery is already open and exit without
    launching a browser;
  - otherwise open the tokenized gallery URL with the platform browser command
    (`xdg-open`, `open`, or `cmd /c start`), detached;
  - support an `EQ_OPEN_CMD` override for tests/platforms, with the URL passed
    as an argument.
- Update `skill/versions/SKILL.md` to call `eq open --project ...` instead of
  raw `xdg-open`, and document that an already open gallery tab updates
  automatically.

### 4. Style versus layout intent for versions

Update `skill/versions/SKILL.md` with a classification step before generating
variants:

- Infer variant axis from the user prompt:
  - style cues: colors, theme, look, vibe, typography, dark/light, bold/calm,
    visual direction;
  - layout cues: layout, arrangement, structure, grid, columns, rows, sidebar,
    stack, hero composition, alignment, reorder, responsive arrangement.
- If clearly one axis, proceed without asking. Generate variants that keep
  the other axis stable:
  - style variants: same content and DOM/layout structure, different visual
    tokens and decoration;
  - layout variants: same content and visual style/theme, different
    structure, arrangement, placement, and composition.
- If the prompt names both axes, generate both kinds as separate labeled
  variants or sections as appropriate. If intent is unclear or both are
  equally plausible, ask one structured question with options `Styles`,
  `Layouts`, `Both`, and `Choose for me` (recommended option based on the
  closest cue), then proceed. Do not assume styles by default.
- Labels should name the axis when helpful (for example `Style · Bold dark`,
  `Layout · Split hero`).

### 5. Injection-free local dev proxy

#### Alternatives considered

- **Local dev reverse proxy (chosen first):** Markit serves a loopback proxy
  in front of the existing dev server, injects the tokenized overlay script
  into HTML responses at runtime, and forwards assets, API calls, SSE, and
  WebSockets. No project file edits and no browser extension. Works for plain
  HTML and most framework dev servers; page origin becomes the proxy loopback
  origin, which also avoids HTTPS mixed-content issues.
- **Browser extension:** Most seamless long-term for developers; requires
  installing and configuring an extension. Documented as the next upgrade
  path, not implemented in this batch.
- **Bookmarklet/DevTools snippet:** Zero install and zero repo changes, but
  manual per session and still exposed to page CSP/mixed-content limits.
- **Playwright/CDP-controlled browser:** Can inject without file edits, but
  opens a separate instrumented browser and is heavier.
- **Bundler/dev-server plugin:** Clean for specific frameworks, but requires
  per-project config files and framework-specific plugins, which reintroduces
  repo changes.

#### Proxy server (`proxy.js` wired from `eq.js`)

- Add `proxy.js` using only Node built-ins (`node:http`, `node:https`,
  `node:zlib`, `node:url`) exporting `createProxyServer(opts)`.
- Extend `eq serve --project <path>` with:
  - `--proxy <upstream-url>` (http or https upstream dev server origin);
  - `--proxy-port <port>` default `7340`;
  - reject `--proxy` with `serve --all`; validate upstream URL and ports.
  - Print both bridge URL and site proxy URL on startup, plus the tokenized
    gallery URL.
- Proxy behavior:
  - Listen on `127.0.0.1:<proxy-port>` only.
  - Forward method, path, query, headers, and request body to upstream. Set
    upstream `Host`; strip hop-by-hop headers; stream request and non-HTML
    responses without buffering.
  - Rewrite `Location` headers that point at the upstream origin back to the
    proxy origin.
  - For `text/html` responses, buffer/decompress (`gzip`, `deflate`, `br`)
    up to a safe size cap, inject
    `<script src="http://127.0.0.1:<bridgePort>/inject.js?project=<id>&token=<token>"></script>`
    before `</body>` (or append if absent), and strip `content-length` and
    `content-encoding`. Skip injection when the response already contains an
    `/inject.js` script tag. On oversize or body error, pass through unchanged.
  - Best-effort CSP adjustment: add the bridge loopback origin to `script-src`
    and `connect-src` directives (creating them when needed) so the injected
    script and API calls load; preserve other directives.
  - Forward WebSocket upgrade requests by piping the client socket to an
    upstream connection, including the original headers, so dev-server HMR
    works when supported by the upstream.
  - Return a clear 502 page when upstream is unreachable; never write files
    into the project.
- Update `skill/start/SKILL.md`:
  - Determine the existing dev server upstream URL/port.
  - Start `eq serve --project "$PWD" --proxy <upstream> --proxy-port 7340`
    (or reuse an existing bridge/proxy).
  - Open the proxy URL, not the raw dev server URL. Do not insert the script
    line into project files; keep the manual script snippet only as an
    explicit fallback when the proxy cannot be used.
  - Note existing Markit script tags are harmless but no longer required.
- Update README quick start, zero-footprint section, and known limitations
  (proxy solves injection line; HTTPS upstream/cert edge cases remain).

## Implementation phases

1. **Task model + overlay delete changes**
   - Add `layout` fingerprint context and normalization.
   - Add `delete-all` action + `match` normalization/dedup/CLI output.
   - Replace Duplicate UI with Delete all and match count.
   - Add CSS/icon adjustments; keep backend duplicate support.
   - Update drain skill delete/delete-all layout-safe rules.

2. **Auto-apply**
   - Refactor drain start helper and add debounced auto-drain, env disable,
     post-exit scheduling, timer cleanup, and bridge test overrides.
   - Remove overlay play button/CSS/handler and update copy.
   - Update README and start/drain skill notes about automatic apply.

3. **Versions gallery reuse and intent**
   - Add gallery SSE stream + presence endpoint and gallery client
     EventSource.
   - Add `eq open` CLI with browser launch and `EQ_OPEN_CMD` override.
   - Update versions skill open flow and style/layout classification.

4. **Injection-free proxy**
   - Add `proxy.js`, CLI flags, HTML injection, CSP/location rewrites,
     gzip/br handling, WebSocket upgrade pipe, and error handling.
   - Update start skill and README.

5. **Tests and docs**
   - Extend `test/eq.test.js` for task action/match, layout normalization,
     auto-drain debounce/disable/queued-after-exit, gallery presence and
     `eq open` skip/launch behavior, proxy HTML/assets/gzip/CSP/Location/502,
     and CLI flag validation.
   - Add source assertions for overlay/gallery UI changes where practical.
   - Update README sections: pick popup actions, auto-apply, gallery reuse,
     versions intent, proxy setup, zero-footprint statement, known
     limitations.

## Verification

- `node --test` passes.
- `git diff --check` passes.
- Manual verification without browser is optional; visual UI check requires
  user approval before opening any browser/app. If approved, verify:
  - pick popup shows Delete all with count and no Duplicate;
  - queue has no play button and claims tasks automatically after queueing;
  - second versions run does not open a new tab while gallery is open;
  - versions prompt with layout wording asks or produces layout variants;
  - proxied site loads overlay with no script tag in project files.

## Risks and edge cases

- **Delete-all breadth:** same tag and class set anywhere can match unintended
  components when classes are generic. The count is shown before queueing,
  match uses exact class sets, overlay host is excluded, and the agent fails
  when source matches are ambiguous or layout cannot be preserved.
- **Layout fixes:** automatic wrapper removal could remove meaningful empty
  elements. Skill requires failing on ambiguity and verifying rendered layout.
- **Auto-drain concurrency:** debounce plus `drainRunning` guard prevents
  overlapping agent runs; new tasks during a run trigger one follow-up drain
  only when queued tasks remain. Disable with `EQ_AUTO_DRAIN=0`.
- **Gallery presence:** SSE connection closes on page navigate/close; stale
  connections are cleaned on close/error. Tokens remain required on the stream
  and presence endpoints.
- **Proxy compatibility:** HMR WebSockets, cookies/domain attributes, CSP
  variants, redirects, compressed HTML, and streaming responses need explicit
  handling. HTML injection is capped; non-HTML streams untouched. Upstream
  origin rewrite may affect dev servers with strict host/origin checks.
- **Security:** proxy and bridge bind loopback only; token auth stays required;
  proxy strips hop-by-hop headers and only injects the local bridge script.
