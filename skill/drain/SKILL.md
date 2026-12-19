---
name: markit-drain
description: Drain the Markit task queue for this project (user-picked DOM edits and published version previews) one task at a time, in FIFO order. Use when the user says to drain/process the queue, apply queued element edits, or work through click-to-edit tasks, or when Markit's play button launches a drain prompt.
---

# Markit — drain procedure

The queue lives outside the project. Never write queue state, previews, or
tool files into the target project.

The bridge sets `EQ_CLI`, `EQ_PROJECT` and `EQ_STATE_DIR` for spawned
drains. Run commands from the project root; each example resolves the
same defaults inline when those variables are absent. If `EQ_STATE_DIR`
is not set and the bridge used a custom state dir, add
`--state-dir <dir>`.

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
  (steps 3–4); if ambiguous or missing, `fail` loudly, never guess.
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
  missing, `fail` loudly, never guess.

`kind` handling (still applies on top of `action` in version context):

- `edit` with no `versionId`: a normal edit on the real site. Apply the
  note to the project source.
- `edit` with a `versionId`: feedback on that published preview.
  Regenerate the preview as a new standalone HTML file (use
  `markit-versions` for publishing rules) and publish it as a new version.
  Keep the original version's section (`--section`) if it had one. Do not
  edit the stored preview. The same rule applies to `text` and `duplicate`
  tasks on a version preview.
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

## Visual/design tasks

Task fingerprints include `visual`: computed style hints captured in the
browser. `visual.style` describes the selected element, `visual.pseudo`
covers its `::before`/`::after`, and `visual.descendants` lists up to 30
visible descendants that have a background, border, radius, outline,
shadow, filter, or opacity. Use these to understand the rendered design,
not only the selector.

Treat the note as the visible outcome the user wants. A request to remove
"borders" may involve a white surface card built from `background`,
`border-radius`, spacing, or shadow after its CSS border is already 0. A
request to remove a "gradient" may mean layered `box-shadow`, a blurred
pseudo-element, `filter`, or `background-image`. For a note aimed at a
broad container, inspect the styled descendants and target the child
surfaces that create the visible boxes or effects.

Before marking a visual task done, inspect the rendered page at the task
URL when reachable (open it in a browser or take a screenshot; for local
pages `chromium --headless --screenshot=... --window-size=... <url>` works).
Use `element.rect` to locate the selected region; older tasks may have
`rect` `0,0`, so fall back to the selector. Compare before and after, and
verify the user-visible result, not just one CSS property. If the page is
unreachable, inspect the relevant DOM and CSS in context and state that
limit. If the request remains ambiguous after inspecting, mark the task
`fail` with the concrete choice needed instead of guessing or reporting
that a property was already removed.

## Design variants

When the user asks for versions, variants, or alternatives of a screen or
section, load the `markit-versions` skill instead. Tasks that carry a
`versionId` or `apply-version` still follow the version rules above.
