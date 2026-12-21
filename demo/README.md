# Markit demo

Small static site plus a dev server that exercises all six workflow changes.
It runs from a copy under `/tmp/opencode/markit-demo`, so demo edits do not
touch the repository.

## Start

```sh
./demo/run.sh
```

Optional isolated resets:

```sh
./demo/run.sh --reset
MARKIT_DEMO_PORT=5199 MARKIT_BRIDGE_PORT=7332 MARKIT_PROXY_PORT=7341 ./demo/run.sh
```

The script:

1. Copies `demo/site/` to `/tmp/opencode/markit-demo/site` if absent.
2. Initializes Markit state in `/tmp/opencode/markit-demo/state`.
3. Starts `demo/server.js` on `127.0.0.1:5188`. The server sends gzip HTML/CSS
   and a strict CSP header, so the proxy must handle both.
4. Starts `eq.js serve --proxy` on bridge `127.0.0.1:7331` and proxy
   `127.0.0.1:7340`.
5. Configures auto-drain with `opencode run --auto` reading
   `skill/drain/SKILL.md`. Override with `EQ_DRAIN_CMD='...'` if needed.

Open the **proxy** URL: <http://127.0.0.1:7340/>. Stop with Ctrl-C.

## Test checklist

### 1. Injection-free proxy

- Open <http://127.0.0.1:7340/>. The Markit overlay appears.
- Confirm source copy has no script tag:

  ```sh
  rg -n "inject\\.js" /tmp/opencode/markit-demo/site || echo "no script tag"
  ```

- Page is gzip-compressed with a strict CSP from the dev server. If assets,
  styles, overlay, or API calls load, proxy rewriting worked.

### 2. Auto-apply without Run button

- Click any text, choose Edit or Text, add a change, and queue it.
- Queue panel has no play button. `opencode` starts draining immediately.
- Reload the page (the static server does not hot-reload) to see the edit.

Test the opt-out:

```sh
EQ_AUTO_DRAIN=0 ./demo/run.sh
```

Queue a task; it stays queued with no play button. Drain manually with:

```sh
node eq.js drain --project /tmp/opencode/markit-demo/site --state-dir /tmp/opencode/markit-demo/state
```

### 3. Layout-safe delete

- Click the right hero panel (`Today` card), choose **Delete**.
- Let auto-drain finish, then reload.
- Expected: panel is gone and the hero grid collapses or rebalances; no
  empty right column.

### 4. Delete all

- Reset if needed (`./demo/run.sh --reset`).
- Click any of the three feature cards. The popup should have **Delete all**
  instead of Duplicate, with a title/count of 3 matching elements.
- Queue Delete all, let auto-drain finish, then reload.
- Expected: all three `article.feature.card` cards are gone, with no dead
  grid wrapper or broken section spacing.

### 5. Versions gallery tab reuse

Ask an agent to follow `skill/versions/SKILL.md` with:

```sh
EQ_PROJECT=/tmp/opencode/markit-demo/site
EQ_STATE_DIR=/tmp/opencode/markit-demo/state
```

Or run the open command manually twice:

```sh
node eq.js open --project /tmp/opencode/markit-demo/site --state-dir /tmp/opencode/markit-demo/state
node eq.js open --project /tmp/opencode/markit-demo/site --state-dir /tmp/opencode/markit-demo/state
```

- First call opens the tokenized gallery tab.
- Second call prints `Gallery already open` and does not open another tab.
- Republishing versions updates the existing gallery tab.

### 6. Style versus layout intent

Use these prompts with the versions skill:

- **Style:** `Make versions of the hero: darker and more editorial.`
  Expected: labels like `Style · ...`; layout/DOM structure stays the same.
- **Layout:** `Make versions of the hero with different layouts: centered
  hero, sidebar hero, stacked cards.` Expected: labels like `Layout · ...`;
  visual style stays the same.
- **Ambiguous:** `Make versions of the hero.` Expected: agent asks
  `Styles / Layouts / Both / Choose for me` instead of assuming styles.

## Clean up

```sh
rm -rf /tmp/opencode/markit-demo
```
