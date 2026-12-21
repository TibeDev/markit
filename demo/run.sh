#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="${MARKIT_DEMO_DIR:-/tmp/opencode/markit-demo}"
SITE="$WORK/site"
STATE="$WORK/state"
DEV_PORT="${MARKIT_DEMO_PORT:-5188}"
BRIDGE_PORT="${MARKIT_BRIDGE_PORT:-7331}"
PROXY_PORT="${MARKIT_PROXY_PORT:-7340}"

if [ "${1:-}" = "--reset" ]; then
  rm -rf "$WORK"
fi
mkdir -p "$WORK"
if [ ! -d "$SITE" ]; then
  cp -R "$ROOT/demo/site" "$SITE"
fi

INIT_ARGS=(init --project "$SITE" --state-dir "$STATE" --origin "http://127.0.0.1:$DEV_PORT" --port "$BRIDGE_PORT")
if [ -n "${EQ_DRAIN_CMD+x}" ]; then
  if [ -n "$EQ_DRAIN_CMD" ]; then
    INIT_ARGS+=(--drain-cmd "$EQ_DRAIN_CMD")
  fi
elif command -v opencode >/dev/null 2>&1; then
  INIT_ARGS+=(--drain-cmd "opencode run --auto \"Read and follow the Markit drain skill at $ROOT/skill/drain/SKILL.md, then drain the Markit queue for this project.\"")
fi
node "$ROOT/eq.js" "${INIT_ARGS[@]}"

DEV_PID=""
BRIDGE_PID=""
cleanup() {
  trap - EXIT INT TERM
  if [ -n "$BRIDGE_PID" ]; then kill "$BRIDGE_PID" 2>/dev/null || true; fi
  if [ -n "$DEV_PID" ]; then kill "$DEV_PID" 2>/dev/null || true; fi
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

node "$ROOT/demo/server.js" --root "$SITE" --port "$DEV_PORT" &
DEV_PID=$!
node "$ROOT/eq.js" serve --project "$SITE" --state-dir "$STATE" --port "$BRIDGE_PORT" --proxy "http://127.0.0.1:$DEV_PORT" --proxy-port "$PROXY_PORT" &
BRIDGE_PID=$!

ready=0
for _ in $(seq 1 50); do
  if node -e "fetch('http://127.0.0.1:$PROXY_PORT/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"; then
    ready=1
    break
  fi
  if ! kill -0 "$DEV_PID" 2>/dev/null || ! kill -0 "$BRIDGE_PID" 2>/dev/null; then
    break
  fi
  sleep 0.1
done
if [ "$ready" -ne 1 ]; then
  echo "Demo did not become ready. Check ports $DEV_PORT, $BRIDGE_PORT, and $PROXY_PORT." >&2
  exit 1
fi

echo
echo "Markit demo ready"
echo "  Site proxy: http://127.0.0.1:$PROXY_PORT/"
echo "  Dev server: http://127.0.0.1:$DEV_PORT/"
echo "  Site copy:  $SITE"
echo "  State dir:  $STATE"
node "$ROOT/eq.js" url --project "$SITE" --state-dir "$STATE" --port "$BRIDGE_PORT" | sed 's/^/  /'
echo "  Press Ctrl-C to stop. See demo/README.md for the test checklist."
echo

wait "$BRIDGE_PID"
