# Making Markit faster: queue drain and editing

Status: research notes; no speed changes implemented yet.

## Current latency sources (from repository)

1. **Overlay polling:** `overlay.js` calls `loadQueue()` every 3 seconds
   (`setInterval(loadQueue, 3000)`). Queue counts, claimed status, and failed
   reasons can lag by up to 3 seconds. Multiple open tabs/pages each poll.
2. **Drain spawns a fresh agent process per click:** `eq.js` default drain
   command is `opencode run --auto "Drain the markit queue for this project"`.
   Each drain pays CLI startup, server/session setup, tool/config load, and a
   cold model request before the first edit.
3. **Queue file lock blocks the event loop:** `withQueueLock` retries with
   `sleepSync(20)` using `Atomics.wait` up to 10 seconds. If a CLI writer holds
   the lock while the bridge handles an overlay poll/edit, the bridge request
   stalls instead of yielding to the event loop.
4. **Synchronous disk work on every poll:** `loadQueue` calls `ensureProject`
   and reads `project.json` + `queue.json`; `loadQueue` is called every 3s per
   client plus after every click/edit.
5. **Every task is a model round-trip:** the agent handles each queued task
   sequentially (single-writer rule). Startup/context discovery is repeated
   between drains instead of reusing a warm session with cached instructions.

## Recommendations, highest impact first

### 1. Push queue changes over SSE instead of 3-second polling

Add `/api/projects/:projectId/events` (Server-Sent Events) and emit events on
queue create/claim/done/fail/delete/reset and drain start/exit. The overlay and
gallery use one `EventSource` per page; fall back to current polling only when
SSE is unavailable.

- SSE is one-way server→client over plain HTTP, has automatic browser
  reconnection, and is enough for queue updates (MDN: Using server-sent
  events).
- Expected edit feedback latency: current worst case ~3000 ms poll delay becomes
  near-instant push.
- Keep the token auth check on the SSE endpoint; `EventSource` cannot send
  custom headers, so use the `token` query parameter for that endpoint.
- Multiple tabs are limited to ~6 HTTP/1.1 SSE connections per origin; the local
  bridge is HTTP/1.1, so keep a single stream per page and note the limit, or
  use HTTP/2 later. For local dev one or two tabs is typical.

### 2. Reuse a warm agent session instead of cold-starting per drain

OpenCode has a shared background server and session control:

- `opencode run --continue` continues the last session; `opencode run --session
  <id>` continues a specific session (OpenCode CLI docs).
- The OpenCode server API exposes session prompt endpoints and streaming/event
  endpoints (`POST /api/session/{sessionID}/prompt`, `GET /api/event`,
  experimental wait/stream routes; OpenCode API reference).
- Keeping one long-lived bridge-owned agent session per project (or at least
  passing `--session` on consecutive drains) skips repeated CLI cold startup
  and keeps the system prompt/tool definitions stable.

Design options:

- **Low change:** store last session id per project; drain command uses
  `opencode run --continue --auto "..."` when available. Reuses conversation
  history and prompt cache but still pays CLI startup.
- **Better:** bridge talks to a warm OpenCode server (`opencode serve` or shared
  background service) and calls the session prompt API directly, streaming
  progress back to the overlay over SSE. No CLI process spawn per drain.
- **Resource caveat:** long sessions grow context; rotate/compact after a task
  count or context-token threshold. Do not keep multiple concurrent drain
  sessions for one project.

### 3. Keep prompts cache-friendly and stable

Prompt caching reduces processing time and input cost for repetitive prompts
with consistent prefixes (Anthropic: prompt caching; AWS: prompt caching
patterns).

- Put stable content first: system/agent instructions, skill text, tool
  definitions, static formatting rules.
- Keep timestamps, task ids, random values, and the changing task block at the
  end; a timestamp near the start invalidates the whole cached prefix.
- Reuse the same session/model/config between tasks; changing tools, model,
  speed/thinking config, or mutating earlier history breaks cache hits.
- Cache lifetime is short by default (Anthropic 5 minutes, refreshed on use).
  Bursts of edits within a drain benefit most; a warm session keeps this active.
- Use provider cache usage fields (`cache_read_input_tokens`,
  `cache_creation_input_tokens`) to verify hit rate rather than assuming.
- External source caveat: caching affects input processing latency, not output
  token generation; reasoning/output latency still dominates long edits.

### 4. Remove bridge event-loop stalls

- Replace `sleepSync`/`Atomics.wait` polling lock with an async retry
  (`await sleep(20)`) or an in-process promise mutex for bridge requests, while
  keeping a file lock only for cross-process CLI writers. Never block the HTTP
  event loop while waiting on the lock.
- Cache `project.json` metadata in memory (invalidate on change) and avoid
  `ensureProject` writes on every poll.
- Coalesce `loadQueue` calls after rapid clicks; keep optimistic overlay state
  (show the task immediately, reconcile from server response/event).

### 5. Batch and fast-path simple tasks

- Claiming all queued tasks at once is already done; preserve that and send the
  whole batch to one agent turn where safe to amortize startup/context.
- Simple deterministic actions (`delete`, `text`, `duplicate`) can use a
  lower-latency model or direct source patch when the fingerprint resolves
  uniquely and framework syntax is simple; escalate ambiguous cases to the main
  agent. Measure failure rate before enabling a fast path.
- Optional auto-start drain on first queue write (debounced, still gated by
  existing drain command/auth) removes the click-to-start gap. Keep explicit
  `X-EQ-Drain` opt-in for safety.

## Measurement plan

Before/after each change, record timestamps in task data and bridge logs:

- `queuedAt` → `claimedAt` (bridge + agent startup delay)
- `claimedAt` → `doneAt` per task and per batch (agent edit duration)
- overlay click → local task visible (UI feedback latency)
- poll/SSE event delivery delay; number of polling requests per session
- agent process startup ms; prompt cache hit rate when available
- failure/retry rate and edit correctness on the manual fixture flow

Targets to validate with real edits:

- UI feedback under 100 ms locally (optimistic/SSE), no 3-second stale poll.
- Batch drain startup overhead measured separately from model time; reduce
  startup significantly via warm session.
- No event-loop stalls > 50 ms from queue locking under concurrent CLI/API
  writes.

## Sources

- MDN, Using server-sent events:
  https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events
- OpenCode CLI docs (`opencode run`, `--continue`, `--session`, shared
  background service): https://opencode.ai/docs/cli/commands/
- OpenCode CLI intro / background service:
  https://opencode.ai/docs/cli/
- OpenCode Server API (`/api/session`, prompt, event stream):
  https://opencode.ai/docs/server/
- Anthropic, Prompt caching:
  https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- AWS Machine Learning Blog, Prompt caching patterns for agents:
  https://aws.amazon.com/blogs/machine-learning/groundhog-day-for-ai-agents-prompt-caching-patterns-for-using-openai-models-on-amazon-bedrock/
- Ably, WebSockets vs Server-Sent Events:
  https://ably.com/blog/websockets-vs-sse
