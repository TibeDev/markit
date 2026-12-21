---
name: markit-versions
description: Make different versions/variants/alternatives of a UI piece the user asked for, replacing previously published versions, publish each as a standalone preview to Markit, open the versions gallery for the user, and let them pick. Use when the user says "make versions of X", "show me a few takes on X", or asks for design alternatives to choose from.
---

# Markit — versions gallery flow

Generate the variants, publish them to Markit's state dir (never into
the project), then open the gallery so the user can compare and pick.

## 1. Locate Markit and the project

Use `MARKIT_HOME` if set, else `~/Documents/Tools/markit`. Verify
`eq.js` exists there; if not, ask the user where Markit lives. Project
is `${EQ_PROJECT:-$PWD}`. If this project was never initialized, run the
`markit-init` skill first (or
`node "${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js" init --project "${EQ_PROJECT:-$PWD}"`
now) and note the project id from its output:
`markit initialized for <path> (<id>)`.

## 2. Classify style versus layout intent

Before generating variants, infer the variant axis from the user prompt:

- **Style cues:** colors, theme, look, vibe, typography, dark/light, bold/calm,
  visual direction.
- **Layout cues:** layout, arrangement, structure, grid, columns, rows,
  sidebar, stack, hero composition, alignment, reorder, responsive arrangement.

If the prompt clearly names one axis, proceed without asking:

- **Style variants:** keep the same content and DOM/layout structure; vary
  visual tokens and decoration.
- **Layout variants:** keep the same content and visual style/theme; vary
  structure, arrangement, placement, and composition.

If the prompt names both axes, generate both kinds as separate labeled
variants or sections as appropriate. If the intent is unclear or both axes
are equally plausible, ask one structured question with the options
`Styles`, `Layouts`, `Both`, and `Choose for me` (mark the recommended option
from the closest cue), then proceed. Never assume styles by default.

Labels should name the axis when helpful (for example `Style · Bold dark`,
`Layout · Split hero`).

## 3. Generate the variants

Default to 3 versions unless the user specified a count. Each version:

- one standalone HTML file, self-contained (inline `<style>`; CDN links
  acceptable, never relative asset paths — they will not survive
  publishing)
- same content and purpose as what the user asked for, following the intent
  axis chosen above: style variants keep layout stable, layout variants keep
  visual style stable
- short label naming the axis and direction when helpful (for example
  `Style · Calm light`, `Style · Bold dark`, `Layout · Split hero`)

Decide which viewport sizes the variants are meant to be reviewed at, and
build the HTML so it holds up at those widths (responsive CSS, no
overflow). For a normal page hero or landing piece that usually means
desktop and mobile; for a fixed widget pick the sizes that make sense.
Pass the same sizes for every variant in a section, for example:

```sh
--size "Desktop=1440x900" --size "Mobile=390x844"
```

A size is `Label=WIDTHxHEIGHT` in CSS pixels. The gallery shows them as
buttons (never a dropdown), with a `Full` button for the current
full-width preview.

If the user asks for versions of different sections or things (for
example a hero and a pricing card), keep them separate: give each
section/thing its own versions and pass `--section "<section name>"`
when publishing. The gallery groups variant buttons by section inside
its floating overlay panel; one shared preview fills the viewport. Labels
only need to be distinct within a section. Do not mix variants of
different sections into one group.

Write files outside the project, e.g. `/tmp/opencode/markit-variants/`.

## 4. Clear old versions and publish the new batch

First remove the versions published by previous runs, so the gallery shows
only this batch:

```sh
node "${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js" versions --clear --project "${EQ_PROJECT:-$PWD}"
```

Then publish each new version:

```sh
node "${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js" publish --project "${EQ_PROJECT:-$PWD}" --file /tmp/opencode/markit-variants/<file>.html --section "<section>" --label "<label>" --size "Desktop=1440x900" --size "Mobile=390x844"
```

Omit `--section` when the request is for one piece. Repeat the same
`--size` flags you chose for every variant in the section. Omit `--size`
only when no particular viewport matters (for example a small text
block).

`publish` copies the preview into the state dir and prints the version
id. Keep the label ↔ id list for your final message. Clearing and
publishing touch only the state dir, never project files; the stored
preview stays read-only afterwards.

## 5. Make sure the bridge is up, then open the gallery

Check `curl -s http://127.0.0.1:7331/` (or the project's port if known).
If the bridge is down, start it in the background:

```sh
node "${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js" serve --project "${EQ_PROJECT:-$PWD}"
```

Use `serve --all` instead to serve every initialized project from one bridge.
Resolve the current project's tokenized gallery URL and snippet without
re-running init:

```sh
node "${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js" url --project "${EQ_PROJECT:-$PWD}"
```

Then open the gallery for the user — this is the point of the flow:

```sh
node "${MARKIT_HOME:-$HOME/Documents/Tools/markit}/eq.js" open --project "${EQ_PROJECT:-$PWD}"
```

`eq open` checks whether a gallery tab is already connected and reuses it
instead of opening a new tab. An already open gallery tab polls the
version list and reloads itself when the new batch lands, so a second run
updates the existing tab. The `url` command prints the exact tokenized URL;
the root page at `http://127.0.0.1:7331/` also links each initialized
project's tokenized gallery. Snippets and gallery/preview URLs without a
token are rejected.

## 6. Ask for opinions

Right after opening the gallery, open the agent's structured question UI
(OpenCode: the `question` tool; otherwise the equivalent ask-user tool, or
plain chat) and ask the user's opinion about every version made in this
batch. Ask one question per version, labelled with its section when
sections were used (for example `Hero · Bold`), with short reaction
options such as `Like it`, `Mixed`, `Needs work`, and always
`Decline to answer`. The user can decline every question; if they do, stop
asking and finish without treating a declined answer as feedback or an
apply request. Applying still happens only through the gallery Apply
button or the queue.

## 7. Report

Print the gallery URL, the labels you published grouped by section (when
sections were used), and how picking works:
open the floating panel from the ball in the bottom right corner, click a
version button to preview, use the size buttons to switch between `Full`
and the prepared viewport sizes, the Apply button queues applying that
version to the project, and clicking elements inside a preview queues edit
tasks for the agent.
Queued tasks drain automatically when a drain command is configured (the
manual fallback is the `markit` skill) — say so plainly if the user expects
an instant change to the real project.
