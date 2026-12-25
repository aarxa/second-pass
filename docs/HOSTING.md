# Hosting: Netlify in front, the server behind, Neon underneath

| Piece | Where | Why there |
|---|---|---|
| The web app (pages, runs, replays, frames) | **Netlify** | Static files from a CDN: pages open instantly and never wait for the server to wake. |
| The server (`/api/*` and live editing over WebSockets) | **Render** for now (free tier) | Sleeps after ~15 idle minutes and takes ~50 s to wake. Only the editor and the gallery wait for it. **Cloud Run** later: it wakes in a second or two (below). |
| The database | **Neon** | docs/MOVE_DB.md. |

```
browser ──► Netlify CDN ── /, /agent, /agent/<run>, /gallery, /s/<id>, frames   (static, instant)
   │            └── /api/*  ──forwarded──► server (Render) ──► Neon (Postgres)
   └── wss://<server>/collab/<id> ────────► server            (live editing, direct)
```

Netlify can forward ordinary requests but not WebSockets, so the editor connects to the server
directly. Its address is baked into the site at build time as `VITE_COLLAB_URL` (netlify.toml).
The server checks nothing about where a WebSocket comes from, so connecting across sites just works.

The Docker image still serves the web app too, so the server's own URL remains a complete copy of
the site.

## Netlify (the site)
1. app.netlify.com → **Add new project → Import an existing project → GitHub → aarxa/second-pass**.
2. Leave the build settings as they are: Netlify reads them from `netlify.toml`.
3. Deploy. Optionally rename the site (Project configuration → Change project name), e.g.
   `second-pass` → `second-pass.netlify.app`.

Every merge to main rebuilds it, like Render.

### While the server wakes
Two things keep a sleeping server from showing as an empty page:
- **A saved copy of the gallery.** `npm run snapshot` writes into `web/public/snapshots/`:
  - `gallery.json`, the gallery list. The Gallery page shows it at once, with the saved thumbnails, and
    swaps in the server's list when it answers. If Netlify gives up on a server that's still waking, the
    page keeps trying quietly for about a minute instead of showing an error.
  - `thumbs/<id>.webp`, each thumbnail. A saved one is used only while the item's `thumbnailAt` still
    matches, so a newer picture on the server is never hidden.
  - `<id>.json`, each shader's code and title. The editor shows that copy read-only and runs it at once,
    then switches to the live document when the server answers. Hover previews in the gallery use it too.

  Gallery pieces are read-only, so the copies stay right; run it again and commit after adding a shader
  to the gallery or taking one out. Forking, new shaders and live editing still need the server.
- **An early wake-up.** The app calls `/api/health` as soon as any page opens, so the server is usually
  awake by the time someone reaches the editor or the gallery.
- **Kept awake during reviews.** A Netlify scheduled function, `netlify/functions/keep-awake.mts`,
  pings `/api/health` every 5 minutes until the date in `AWAKE_UNTIL`, then stops. Render's free plan
  gives 750 hours a month across all free services, so only keep the window open while it matters.
  (It began as a GitHub Actions schedule, but GitHub ran that only every few hours and Render
  answered some of its runs with 429.) Its log is under Logs → Functions in the Netlify project.

### Live agent runs with the site on Netlify
`--room` takes the editor link you are looking at; add `--collab` so the agent connects where the
editor does:
```bash
npm run agent -- --room https://<site>.netlify.app/s/<id> --collab wss://shaderlab.onrender.com/collab "a lava lamp"
```
(Or pass the server's own link to `--room` and leave out `--collab`: it serves the same page.)

## Later: the server on Google Cloud Run

Same Docker image, but it wakes in a second or two instead of ~50.

**Limits worth knowing**
- **One server instance at most** (`--max-instances 1`). Live rooms live in the server's memory, so
  everyone editing a shader must reach the same process. Load tests put one instance (1 CPU,
  512 MB) at about 1,000 editors (README, Performance).
- **What costs money.** Cloud Run bills while the server is handling something, and an open editor
  tab is an open WebSocket. The free tier covers about 50 hours a month of "someone has an editor
  open"; after that it is about 9 cents an hour. Background tabs drop their connection after
  5 minutes and reconnect when looked at, so a forgotten tab doesn't run up hours. Set a budget
  alert anyway.
- **WebSockets last up to an hour** (`--timeout 3600`); the editor reconnects on its own and
  catches up.

**1. Google Cloud (once)**
```bash
brew install --cask google-cloud-sdk
gcloud auth login
gcloud projects create <a-unique-id> --name "Second Pass"   # or use an existing project
gcloud config set project <that-id>
```
Link a billing account to the project (console → Billing); Cloud Run needs one even on the free
tier. Add a budget alert (Billing → Budgets & alerts), e.g. $5 a month.

**2. Store the database address as a secret.** In your own terminal (it never goes in a file, a chat
or your shell history), paste Neon's **direct** connection string when the cursor waits, and press
Enter:
```bash
read -rs DB && printf %s "$DB" | gcloud secrets create database-url --data-file=- && unset DB
```
To change it later, the same line with `gcloud secrets versions add database-url --data-file=-`.

**3. Deploy the server**
```bash
./scripts/deploy-cloud-run.sh
```
It turns on the APIs it needs, creates a service account that can read only that one secret,
builds the Dockerfile in Cloud Build and prints the server's URL (`https://second-pass-….run.app`).

**4. Point the site at it.** In `netlify.toml`, replace `shaderlab.onrender.com` with the Cloud Run
host in both places (`VITE_COLLAB_URL` and the `/api/*` redirect) and merge; Netlify rebuilds.
