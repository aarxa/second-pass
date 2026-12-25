# Second Pass

A collaborative GLSL shader playground with an AI agent that checks its own work. Open a link, write a
fragment shader, see it render live, and share the link: everyone on it edits the same code at the same
time, Google-Docs style, with each person's cursor and name visible. Or ask the agent: it writes a
shader, renders it, has a vision model judge the frames against your request, and takes another pass
until it's right.

[![An agent run, replayed: the agent types a synthwave shader, a vision model scores its frames 6/10, and its second pass scores 8/10](docs/media/agent-replay.webp)](https://second-pass.netlify.app/agent/synthwave)

*An agent run, replayed at 2×. The agent writes a shader for "a synthwave sunset", renders frames, and a vision
model scores them 6/10 against the brief. It revises from the judge's notes, and its second pass scores 8/10.*

The name is a graphics pun: a render *pass*, and another try until the shader *passes*.

**Live: https://second-pass.netlify.app** · **Watch the agent work: https://second-pass.netlify.app/agent**
· **Gallery: https://second-pass.netlify.app/gallery**

![Five shaders from the gallery: a black hole, a Mandelbrot dive, an aurora, a jellyfish and a synthwave sunset](docs/media/gallery-strip.jpg)

Pages, runs, replays and the gallery's shaders are static files on Netlify and open instantly. Starting a
new shader, forking and live editing go through a free server on Render that sleeps when idle, so the first
of those after ~15 quiet minutes can take up to a minute to connect. How the pieces are hosted: [docs/HOSTING.md](docs/HOSTING.md).

Measured on the live deployment (Render, Oregon; client in San Jose): an edit typed by one user shows
up for another in **42 ms at p50, 114 ms at p95** over `wss://` (30 edits, one network round trip
through the server).

## Performance (load tested)
Simulated editors (real `y-websocket` clients, rooms of 10, each typing 5 keys/s and moving its cursor)
against the production image limited to **1 CPU and 512 MB**, with Postgres. Latency is edit on one
client → received by the others. Walkthrough of every finding: [docs/M5_EXPLAINED.md](docs/M5_EXPLAINED.md).

| Concurrent editors | Before | After |
|---:|---|---|
| 250 | p99 31 ms, CPU 70% | **p99 2.3 ms**, CPU 24% |
| 500 | p99 3,294 ms (event loop 2.4 s behind) | **p99 20 ms**, CPU 50% |
| 1,000 | p99 3,746 ms, 178 connections failed | **p99 168 ms**, CPU 88% |
| 2,000 offered | out-of-memory crash | 1,000 admitted at **p99 142 ms**, rest get `503 Retry-After` |

What changed, each found by measuring:
- **Cursor echo:** the stock y-websocket client re-sent every presence update it received, 11 inbound
  messages per keystroke (growing with N² per room). The client now sends only its own state: 2 per keystroke.
- **Write coalescing:** a CPU profile showed ~80% of busy time in `writev` and 1% in Yjs. Sockets are now
  corked per event-loop turn, so each gets one system call per batch instead of one per message.
- **Admission control:** past capacity the server refuses new connections quickly instead of slowing everyone
  down until it runs out of memory (`MAX_CONNECTIONS`).
- **Connection lifecycle:** ping/pong heartbeat drops half-open connections, which used to hang shutdown until
  SIGKILL (losing the last second of edits). Slow readers are cut off at 4 MB of queued data.

Prometheus metrics at `GET /metrics` (connections, rooms, messages, bytes, persist time, event-loop lag).
Reproduce: `docker compose -f docker-compose.yml -f docker-compose.load.yml up -d --build`, then
`cd server && npm run load -- --rooms 100 --editors 10`.

## Features
- **Live preview**: WebGL2, Shadertoy-style `mainImage(out vec4, in vec2)` with `iTime`, `iResolution`,
  `iMouse`. Recompiles 250 ms after you stop typing; on a compile error the last working version keeps
  running and the errors are shown inline on the right lines.
- **Real-time collaboration**: concurrent edits merge through a CRDT (Yjs), so there are no locks and
  no "someone else is editing" conflicts. Presence shows who is in the room and where their cursor is.
- **Persistence**: documents are stored in Postgres as compact CRDT snapshots and survive restarts.
- **Titles, forks, gallery**: titles sync live; Fork copies the current code (including unsaved live
  edits) into a new shader linked to its original; `/gallery` lists the shaders someone named and
  added (new ones are drafts, seen only by people with the link), most recently added first, with
  cursor pagination. Schema changes go through numbered migrations. Walkthrough: docs/M2_EXPLAINED.md.
- **When the database fails**: a save that fails keeps the edits in memory and is retried; a room that
  can't be loaded asks the client to reconnect instead of staying broken; an unreachable database at
  connect time gets a 503, and nothing crashes the server. **Creating shaders is rate-limited** (each new
  shader or fork is a database row): 30 an hour per client and 600 an hour in total, with `Retry-After`.
- **Locked gallery pieces**: adding a shader to the gallery locks it. The server drops edits to it (not
  just the page), every open editor switches to read-only, and visitors fork it to change it. There are
  no accounts: adding returns a random owner key that only that browser keeps (the server stores a
  hash), and that key or the site owner's `ADMIN_TOKEN` (saved in the browser at `/admin`) takes it out.
- **Thumbnails**: the editor of whoever is typing captures its live preview (320×180 WebP, JPEG on Safari)
  a few seconds after a successful compile and uploads it. The server checks the real format from the
  file's bytes, size and dimension limits, and a per-shader write rate, then serves versioned URLs that
  browsers cache forever. Walkthrough: docs/THUMBNAILS_EXPLAINED.md.

## The shader agent
Give it a request (text or a sketch) and it writes a shader, compiles it in headless Chrome with the
same wrapper as the editor, renders frames at 0, 2, 5 and 8 seconds, and has a vision model score them
against the request. Below 7/10 it revises, seeing its own frames and the judge's critique. It can work
in a live room as a collaborator (`--room`), typing each draft in while people watch or edit alongside.
- **Replays** at [/agent](https://second-pass.netlify.app/agent): saved runs played back step by step,
  served as static files so they cost nothing.
- **Benchmark**: 30 requests in three modes (one shot, compile fixing, the full visual loop), each final
  shader scored the same way, plus a blind rating page to measure how far the judge agrees with a person.
- **Runs so far** (Opus 5.5 writing and judging): a black hole scored 8 on the first pass for $0.15, a
  synthwave sunset went 6 → 8 for $0.19, a jellyfish scored 8 for $0.15, and a lotus went 6 → 8 for
  $0.53. A cost experiment: a lava lamp went 6 → 7 for $0.30 with Opus writing, and 5 → 7 for $0.05 with
  Haiku writing.

Walkthrough of every decision: [docs/M7_EXPLAINED.md](docs/M7_EXPLAINED.md).

## Architecture
```
 browser (React + CodeMirror 6 + WebGL2)          server (Node + Fastify + ws)            Postgres
 ┌───────────────────────────────┐   WebSocket   ┌──────────────────────────────┐      ┌──────────┐
 │ Y.Doc  ◄── y-codemirror ──► editor │ ◄──────────► │ RoomManager: one Room per shader │ ───► │ shaders  │
 │   │                           │  Yjs sync +   │  • live Y.Doc + Awareness    │ debounced  (id, ydoc_state,
 │   └─► ShaderRenderer (WebGL2) │  awareness    │  • relays updates, persists  │ snapshots  timestamps)
 └───────────────────────────────┘   protocol    │  • unloads idle rooms        │      └──────────┘
          HTTP: POST /api/shaders, GET /api/shaders (gallery), GET /api/shaders/:id,
                POST /api/shaders/:id/fork, PUT|DELETE /api/shaders/:id/gallery,
                PUT|GET /api/shaders/:id/thumbnail, GET /api/health
```
- `server/src/collab.ts`: the sync server. Implements the Yjs sync + awareness wire protocol directly
  (it interoperates with the standard `y-websocket` client), tracks which presence ids each socket
  owns so users disappear when they disconnect, queues messages that arrive while a room is still
  loading from the database, and debounces saves (at most one write per room per second).
- `server/src/store.ts`: `Store` interface with `MemoryStore` (tests, quick local runs) and `PgStore`.
- `web/src/renderer.ts`: WebGL2 renderer, driver-log parsing into editor diagnostics.
- `web/src/Editor.tsx`: wires the Y.Doc to CodeMirror, presence, and the renderer.

## Run it
```bash
npm install
npm run dev                      # server on :8787 (in-memory storage), web on :5173
```
With Postgres:
```bash
docker compose up -d db          # Postgres on localhost:5433
DATABASE_URL=postgres://shaderlab:shaderlab@localhost:5433/shaderlab npm run dev -w server
```
Everything in containers: `docker compose up --build`, then open http://localhost:8787.

## Tests
```bash
npm test                                                     # collaboration tests, in-memory store
TEST_DATABASE_URL=postgres://shaderlab:shaderlab@localhost:5433/shaderlab npm test   # + Postgres
```
The collaboration tests drive real `y-websocket` clients against a real server: two-client sync,
concurrent edits converging, persistence after everyone leaves, presence cleanup on disconnect, and two
race conditions (messages arriving during a slow room load, and disconnecting mid-load). Lifecycle tests
cover the heartbeat, shutdown with a silent client, saving unsaved edits on shutdown, back-pressure, and
admission control. CI runs
typecheck, tests against a Postgres service container, and the production build.

## Roadmap
See [MILESTONES.md](MILESTONES.md).
