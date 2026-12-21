---
name: markit
description: Drain the markit task queue for this project (user-picked DOM edits and published version previews) one task at a time, in FIFO order. Use when the user says to drain/process the queue, apply queued element edits, or work through click-to-edit tasks.
---

# Markit — drain procedure

The queue lives outside the project. Never write queue state, previews, or
tool files into the target project.

The bridge sets `EQ_CLI`, `EQ_PROJECT` and `EQ_STATE_DIR` for spawned
drains. Run commands from the project root; each example resolves the
same defaults inline when those variables are absent. If `EQ_STATE_DIR`
is not set and the bridge used a custom state dir, add
`--state-dir <dir>`.

The bridge starts a drain automatically as soon as tasks are queued, so an
agent often runs without a manual step. `EQ_AUTO_DRAIN=0`
disables automatic starts; the manual drain below still works. If no drain
command is configured, tasks stay `queued` until an agent runs the drain.

## Drain

1. Run:
   ```sh
   node "${EQ_CLI:-${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js}" drain --project "${EQ_PROJECT:-$PWD}"
   ```
   It claims every `queued` task in FIFO order and prints markdown task
   blocks (note, URL, full element fingerprint, action tag, and `New text:`
   for `text` tasks). If it prints "No queued tasks to claim.", stop and
   say so.
2. Work the claimed tasks strictly in the printed order, one at a time.
   Single-writer rule: exactly one writer at a time, sequential only.
   A later task touching the same file must be applied against the
   already-edited file and re-verified there — never edit from parallel
   or stale copies.
3. For each task, locate the source element using the fingerprint hints,
   in this order:
   1. exact `selector` / `#id`
   2. `data-*` attributes (`attrs`)
   3. `text` snippet
   4. `tag` + `classes`, then `path` / `rect` as a sanity check
4. Confirm the match is unique in the source. If it is ambiguous or not
   found, stop on that task: run
   ```sh
   node "${EQ_CLI:-${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js}" fail <taskId> --project "${EQ_PROJECT:-$PWD}" --reason "<why>"
   ```
   and move to the next task. Never guess at a match.
5. Apply the task: for `action: "edit"` apply the note; for `action: "text"`,
   `action: "duplicate"`, and `action: "delete"` see below. Then immediately mark the task:
   ```sh
   node "${EQ_CLI:-${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js}" done <taskId> --project "${EQ_PROJECT:-$PWD}" --note "<short result>"
   ```
   on success, or the `fail` command from step 4 on failure. Only then
   move to the next task.

`action` handling (orthogonal to `kind`):

- `action: "edit"` (default): apply the note/comment as below.
- `action: "delete"`: remove the fingerprinted element from the source.
  The note is the sentinel `Delete this element` — it carries no agent
  instruction. Still verify the fingerprint match is unique first
  (steps 3–4); then follow the layout-safe deletion rules below.
- `action: "delete-all"`: remove every source element matching the task's
  `match` tag and exact class set. The drain output prints
  `Match: <tag>.<classes> (count: <n>)`, and the task JSON has
  `match: { tag, classes, count }`. The note is the sentinel
  `Delete all matching elements`. Follow the layout-safe deletion rules
  below.
- `action: "text"`: locate the unique fingerprinted element (steps 3–4),
  then replace its text content (or form control `value` for
  `input`/`textarea`/`select`) with `task.value` (the `New text:` line in
  drain output, also present in the task JSON). Verify the new text, then
  mark done. The note is the sentinel `Change text to "<value>"`. Never
  destroy nested markup; if the element has nested element children or the
  match is ambiguous/missing, `fail` loudly instead of guessing.
- `action: "duplicate"`: locate the unique fingerprinted element (steps
  3–4), clone it, and insert the clone immediately after the original in
  the project source. Verify the clone, then mark done. The note is the
  sentinel `Duplicate this element`. If the fingerprint is ambiguous or
  missing, `fail` loudly, never guess. (Kept for old queued tasks and
  backend compatibility; the overlay no longer has a Duplicate button.)

### Layout-safe deletion (`delete` and `delete-all`)

1. Locate the unique fingerprinted element first (steps 3–4). For
   `delete-all`, use `match.tag` and `match.classes` to find every source
   element with the same tag and exact class set within the page or
   component scope. Apply the deletion once in the shared source
   (template, map, or component) when that is what produces repeated
   instances, and remove any now-empty container or grid wrapper. Verify no
   matches remain. Fail loudly if the match set is empty or ambiguous.
2. Inspect the element, its `layout` snapshot in the fingerprint, and the
   source CSS before removing. Check flex/grid children, explicit grid
   placement, only/last child, fixed or absolute positioning,
   spacing/gap/border contributions, and leftover empty layout wrappers.
3. Remove the target and any directly owned empty layout artifact that
   existed only to position or space it. Adjust surrounding layout CSS when
   removal would leave an empty grid track, dangling separator, missing gap
   logic, or broken border radius/spacing. Never delete unrelated
   ancestors, siblings, or content.
4. If the safe fix is ambiguous or requires changing unrelated layout
   structure, mark the task `fail` with the concrete reason instead of
   guessing.
5. Verify the rendered page at the task URL when reachable using headless
   screenshots at desktop and, when the page is responsive, mobile widths.
   Check the selected region for collapse, overlap, overflow, and
   unintended gaps. If unreachable, inspect the relevant DOM/CSS and report
   the limit.

Version-preview tasks still regenerate and publish a new preview; apply
the same layout-safe rules to the preview source. The same rule applies
to `text` and `duplicate` tasks on a version preview.

`kind` handling (still applies on top of `action` in version context):

- `edit` with no `versionId`: a normal edit on the real site. Apply the
  note to the project source.
- `edit` with a `versionId`: feedback on that published preview.
  Regenerate the preview as a new standalone HTML file (see Versions)
  and publish it as a new version. Keep the original version's section
  (`--section`) if it had one. Do not edit the stored preview.
- `apply-version` with an element: port the fingerprinted element
  (structure and styles) from the stored preview into the real project
  source. Verify uniqueness in the project source as usual.
- `apply-version` with no element (gallery Apply button): port the
  whole stored preview (`versionId`) into the real project, adapted to
  the project stack/source. The stored preview is read-only source
  material — never modify it. Then mark done.

If a drain was interrupted, run
`node "${EQ_CLI:-${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js}" reset --project "${EQ_PROJECT:-$PWD}"`
to return `claimed` tasks to `queued` so they can be drained again.

## Versions (design variants)

When the user asks for versions/iterations of a screen or section:

1. Write each variant as one self-contained HTML file under a temp path
   OUTSIDE the project (for example `/tmp/opencode/<name>.html`). Inline
   CSS/JS or use CDN URLs — relative asset paths break once published.
2. Publish each variant:
   `node "${EQ_CLI:-${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js}" publish --project "${EQ_PROJECT:-$PWD}" --file <html> --section "<section>" --label "<short label>"`
   It prints the version id. When the user asks for versions of different
   sections or things, publish each section's variants with its own
   `--section` name so the gallery groups them; omit `--section` for a
   single piece.
3. Open the gallery and tell the user the URL from the running bridge, e.g.
   `http://127.0.0.1:7331/gallery?project=<projectId>&token=<token>`.
   Resolve the current project's tokenized gallery URL and snippet with
   `node "${EQ_CLI:-${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js}" url --project "${EQ_PROJECT:-$PWD}"`
   (the root page at `http://127.0.0.1:7331/` lists initialized projects
   with tokenized gallery links).
   Then open the agent's structured question UI (OpenCode: `question`
   tool) and ask the user's opinion on every version made in the batch,
   one question per version, always including a `Decline to answer`
   option. If the user declines, skip the opinions and finish. See
   `markit-versions` for the full opinion prompt steps.
   In the gallery the user can preview each version (fullscreen button),
   click elements inside a preview to queue feedback (`edit`) tasks, or
   use the Apply button to queue a whole-version `apply-version` task.
