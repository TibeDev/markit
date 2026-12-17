# Plan: inline text/duplicate actions and multi-project token bridge

## Goal

Implement feature 6 and feature 8 from the Markit feature list.

Feature 6: beside the existing Edit/Delete actions, users can edit an element's
text in place and duplicate an element, queueing structural tasks for the agent.

Feature 8: one Markit bridge serves several initialized projects, and every
project-scoped route uses a random per-project token instead of the predictable
project id as the shared secret.

Supporting research: `research/markit-speed.md` records how to make queue drain
and editing faster. That research is documentation only in this change.

## Scope and non-goals

In scope:

- Task actions `text` and `duplicate` in storage, queue UI, CLI drain output,
  and the `markit` skill.
- Overlay selection popup with inline text editing and duplicate action.
- Per-project random token stored in `project.json`.
- Token required for project pages, scripts, previews, and API routes.
- `serve --all` bridge mode and request routing by project id across projects.
- `init` and a small `url` CLI command print tokenized URLs/snippets.
- README and skill documentation updates.
- Tests for all above.

Out of scope:

- HTTPS browser extension or CSP bypass.
- Any speed implementation; only the research document.
- Changes to version publishing formats other than adding token to URLs.
- Backwards-compatible unauthenticated routes: old snippets without a token
  stop working after refresh; re-running `init` prints the tokenized snippet.

## Current repository findings

- `eq.js` owns task store, CLI, HTTP routes, and version storage. Queue writes
  are synchronous file writes under `withQueueLock` in `state/<projectId>/`.
- `overlay.js` is served at `/inject.js` and embeds project id from the script
  URL. All API calls are relative to `bridgeOrigin` and send no token.
- `web/gallery.js` is served at `/gallery.js`; it embeds `PID` from the gallery
  page and posts apply tasks without a token.
- `web/layout.js` renders landing and gallery pages from `web/*.html` + CSS.
- `project.json` currently stores `{ id, path, origin?, drainCmd? }`.
- Existing tests cover task CRUD, CLI, queue API, drain env, versions, gallery,
  and preview injection. Test helpers use `projectId` directly in URLs.

## Assumptions

- Tokens are 128-bit random values (`crypto.randomBytes(16).toString('hex')`,
  32 hex chars) generated lazily when `project.json` has no token.
- Token transport: `X-EQ-Token` request header for API/overlay fetches; `token`
  query parameter for browser pages, script tags, and preview URLs. Server
  accepts either header or query token on project routes.
- Project ids remain in URLs for routing/diagnostics; they are no longer a
  secret. Tokens are the auth secret.
- Multi-project discovery scans the state root's project directories, reading
  each `project.json`. Unknown project ids trigger one rescan so projects
  initialized after `serve --all` start work without restart.
- Overlay text editing is limited to elements with no element children (plain
  text elements) and text-like form controls (`input`/`textarea`/`select`).
  Nested-markup elements show an error and keep the existing Edit note path.
- Duplicate inserts a clone immediately after the original element in source.

## Feature 6 design

### Task model (`eq.js`)

- Extend allowed `action` values to `edit`, `delete`, `text`, `duplicate`.
- For `action === 'text'`, require `value` to be a string and store it on the
  task as `value` (max 5000 chars). Other actions store `value: null`.
- Include `value` in duplicate-task comparison so same note with different
  text does not collide.
- Queue listing/CLI drain prints action tags and, for text tasks, `New text:`
  (cleanLine escaped). The task JSON already returned by API includes `value`.
- `editTaskNote` continues to edit only the descriptive `note`; `value` is
  immutable after creation.

### Overlay (`overlay.js`, `web/overlay.css`)

- Selection popup keeps Edit/Delete and adds Text/Duplicate buttons (4-button
  2x2 grid in choice mode; enlarge `#sel.choice` width accordingly). Add icons.
- `Text` button:
  - If target is text-only element or text-like form control, enter inline edit
    mode on the selected element.
  - For normal elements: set `contenteditable="plaintext-only"` (fallback
    `true`), focus, select contents. For form controls: select value and listen
    for input; use value as new text.
  - `Enter` (without Shift) saves; `Escape` cancels; blur saves.
  - Guard document capture keydown/click handlers while editing.
  - Unchanged text cancels without queueing.
  - Save restores plain text/DOM value, closes selection popup, posts a task
    with `kind: 'edit'`, `action: 'text'`, `value: newText`,
    `note: 'Change text to "' + newText + '"'`, element fingerprint, url, and
    versionId when in a preview.
  - Unsupported elements (nested element children) show an error in the popup
    and do not modify the page.
- `Duplicate` button queues immediately with `action: 'duplicate'` and note
  `Duplicate this element` (same sentinel pattern as delete), closes selection
  popup, and refreshes queue.
- Queue panel task meta shows non-edit actions (`text`, `duplicate`, `delete`).
- All task requests share a helper that sends `X-EQ-Token`.

### Agent skill (`skill/SKILL.md`)

- Update action handling:
  - `action: "text"`: locate unique fingerprinted element; replace its text
    (or form control value) with `task.value`; verify; mark done. For a version
    preview task, regenerate the preview as a new version as usual.
  - `action: "duplicate"`: locate unique fingerprinted element; clone it and
    insert immediately after the original in project source; verify; mark done.
    Same version regeneration rule applies for preview feedback.
- Update CLI drain parsing notes if needed.

## Feature 8 design

### Token storage and auth (`eq.js`)

- `ensureProject(ctx)` loads existing `project.json`, preserves existing fields
  (`origin`, `drainCmd`, `token`), adds `token` when missing, and returns the
  metadata. Write only when fields changed; keep atomic writes.
- Add `tokenEquals(expected, supplied)` using constant-time compare.
- `createBridge` resolves project context(s) and token(s) at startup; each
  resolved context is `{ ctx, token, drainCmd, configuredOrigin }`.
- Auth helper reads `X-EQ-Token` header or `token` query parameter. On missing
  or wrong token, project-scoped routes return 403 (`missing token` /
  `invalid token`); unknown project returns 404.
- Require token for:
  - `/api/projects/:projectId/queue...`
  - `/api/projects/:projectId/versions`
  - `/api/projects/:projectId/drain` (alongside existing `X-EQ-Drain: start`)
  - `/versions/:versionId/preview` (project + token query or header)
  - `/gallery`, `/inject.js`
  - project landing URL (`/?project=<id>&token=<token>`)
- Public: `/gallery.js`, brand assets, `/` multi-project index (no token
  required, lists projects with tokenized gallery links), OPTIONS preflight.
- CORS: keep CORS for API responses and `/inject.js`; do not add
  `Access-Control-Allow-Origin: *` to HTML pages. Allow `X-EQ-Token` in
  `Access-Control-Allow-Headers`.
- Update `sendText`/`setCors` behavior so HTML pages are not exposed with wildcard
  CORS.

### URL and client propagation

- `init` prints snippet with `&token=` and tokenized gallery URL.
- New CLI `url --project <path> [--port 7331]` prints tokenized gallery URL and
  snippet for scripts/skills without re-running init.
- `overlay.js` parses `token` from script URL; sends `X-EQ-Token` on every API
  fetch (queue load/create/edit/delete, drain).
- `web/gallery.js` reads injected `TOKEN`, adds `X-EQ-Token` on apply POST and
  `&token=` to preview iframe URLs.
- `web/layout.js`:
  - renderLanding accepts token; snippet and gallery href include token.
  - renderGallery accepts token; injects `var TOKEN=...`; preview URLs via JS
    receive token from `srcFor`. Panel data unchanged otherwise.
  - Add `renderIndex` for multi-project root page: lists each project path/id
    and tokenized gallery link (local bridge only).
- `skill/init/SKILL.md` snippet now includes `token`; note `serve --all` option.
- `skill/versions/SKILL.md` and `skill/SKILL.md` gallery URL includes token;
  mention `eq url --project` to resolve current project's tokenized gallery
  URL. README examples and security notes updated.

### Multi-project bridge (`eq.js`)

- CLI: `serve [--project <path>] [--all] [--port 7331] [--state-dir <dir>]`.
  Exactly one of `--project` or `--all` is required; both or neither -> error
  with usage.
- `createBridge({ all: true, stateDir, port })`:
  - Builds registry from `stateRoot`: scan child dirs containing
    `project.json`, validate `{id,path}` and construct context with token.
  - `resolveProject(id)` returns registry entry; on miss rescans state root once
    to pick up projects initialized while bridge is running.
  - Each request handler extracts project id from route/query, resolves entry,
    and verifies token before dispatching.
- `serve --all` startup logs each discovered project's id, path, and tokenized
  gallery URL. New `init` calls during running bridge are discoverable lazily.
- Single-project `serve --project` continues to work with token auth.
- Drain spawn env keeps `EQ_PROJECT`, `EQ_PROJECT_ID`, `EQ_STATE_DIR`, `EQ_CLI`;
  optionally add `EQ_TOKEN`? Not needed for agent drain APIs; CLI uses project
  path/state dir. Avoid adding secrets to env unless needed.

### Tests (`test/eq.test.js`)

Update existing helpers to include token once token generation is in place.

Add tests:

1. Token generated on `init`, stable across repeated `init`, persisted in
   `project.json`, existing `origin`/`drainCmd` preserved.
2. Missing/wrong token rejected (403) on queue API, versions API, drain,
   gallery, inject, preview; correct token via header and query accepted.
3. CORS preflight includes `X-EQ-Token` in allowed headers; HTML pages do not
   carry wildcard CORS.
4. `init`/`url` output includes tokenized snippet and gallery URL.
5. New actions:
   - `createTask` accepts `text` with `value`, rejects text without value;
     accepts `duplicate`; invalid action rejected.
   - dedup distinguishes text tasks by `value`.
   - CLI drain prints text action/value and duplicate action.
   - queue API round-trip returns value.
6. Multi-project bridge:
   - two initialized projects under one state dir; `createBridge({all:true})`
     serves both by project id with separate tokens/queues.
   - token from project A rejected for project B.
   - project initialized after bridge start resolves via lazy rescan.
   - root index lists both projects.
7. Overlay/gallery source assertions updated for token header/query and new
   action buttons/requests.
8. Existing 25 tests continue passing after helper updates.

## Implementation phases

1. **Task model + CLI drain output + skill docs (feature 6 backend)**
   - Add action/value validation, dedup field, drain output lines.
   - Update `skill/SKILL.md` action handling.
   - Update/add unit tests for task validation, dedup, CLI output.
2. **Overlay inline text + duplicate actions (feature 6 UI)**
   - Add icons/buttons/CSS grid, inline edit state machine, duplicate queue
     helper, queue meta labeling.
   - Add source/behavior assertions where possible without browser.
3. **Token auth foundation (feature 8 part 1)**
   - `ensureProject` token + preserve metadata; auth helpers; CORS updates.
   - Require token on all project routes; update layout/overlay/gallery JS URL
     and header propagation.
   - Update CLI `init`, add `url`, update docs/skills.
   - Update existing tests to pass tokens; add auth tests.
4. **Multi-project bridge (feature 8 part 2)**
   - Add state project registry and lazy rescan, `serve --all`, request routing
     through resolved project entry, `renderIndex`.
   - Add multi-project tests.
5. **Research doc**
   - Write `research/markit-speed.md` with bottlenecks, prioritized options,
     measurement plan, and external sources.
6. **Verification**
   - Run `node --test test/eq.test.js` (and `node --test` if desired) until all
     pass. Check `git diff --check`.
   - Manual/browser verification is optional and requires user approval because
     it opens a UI; report visual checks as unrun if not approved.

## Risks and edge cases

- **Token breakage:** old snippets lack token; document that users re-run
  `init`/`url` to get the new snippet. `ensureProject` preserves tokens so
  repeated `init` does not rotate them.
- **Multi-project lazy rescan:** avoid unbounded scans per request; scan once
  per unknown project id and cache results.
- **Token leakage:** avoid putting tokens into logs beyond local CLI
  instructions; query token is unavoidable for page/script URLs. Remove CORS
  from HTML pages.
- **Inline text editing:** nested markup would be destroyed by textContent;
  restrict to safe elements and provide a clear popup error. Prevent page
  key/click handlers from firing during contenteditable editing.
- **Duplicate action:** clone insertion point can be ambiguous in source;
  skill must fail loudly if original fingerprint is not unique.
- **Concurrent token creation:** two processes could generate different tokens
  if project.json lacks token; use atomic write and re-read after write, or
  generate in `init` and lazily in bridge with re-read check.
- **Version previews:** tokenized preview iframe URLs and injected script URLs
  must both carry token or gallery previews break.

## Verification commands

```sh
node --test test/eq.test.js
git diff --check
```

Expected: all tests pass; no whitespace errors.
