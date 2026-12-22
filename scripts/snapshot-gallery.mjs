#!/usr/bin/env node
// Saves a copy of every gallery shader's code and title into web/public/snapshots/<id>.json.
//
// The site is static on Netlify, but the server behind it sleeps on its free tier and takes up to a
// minute to wake. With a saved copy, the editor shows a gallery shader's code and runs it at once,
// then switches to the live document when the server answers. Gallery pieces are read-only, so a
// copy stays accurate; run this again after adding or changing one.
//
//   npm run snapshot                                # from the live site
//   SNAPSHOT_FROM=http://localhost:8787 npm run snapshot

import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FROM = (process.env.SNAPSHOT_FROM ?? 'https://second-pass.netlify.app').replace(/\/$/, '');
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'public', 'snapshots');
const ID_RE = /^[23456789A-HJ-NP-Za-km-z]{10}$/; // the server's shader ids

// The first request may land on a sleeping server, so keep trying for a couple of minutes.
async function getJson(url, attempts = 12) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' } });
      if (res.ok) return await res.json();
      if (res.status === 404) return null;
      throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (i >= attempts) throw new Error(`${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }
}

const ids = [];
for (let cursor = null; ; ) {
  const qs = new URLSearchParams({ limit: '50' });
  if (cursor) qs.set('cursor', cursor);
  const page = await getJson(`${FROM}/api/shaders?${qs}`);
  for (const it of page.items) if (ID_RE.test(it.id)) ids.push(it.id);
  if (!page.nextCursor) break;
  cursor = page.nextCursor;
}

await mkdir(OUT, { recursive: true });
// Copies of shaders that have left the gallery are removed.
for (const f of await readdir(OUT)) {
  if (f.endsWith('.json') && !ids.includes(f.slice(0, -5))) await rm(path.join(OUT, f));
}

const savedAt = new Date().toISOString();
for (const id of ids) {
  const src = await getJson(`${FROM}/api/shaders/${id}/code`);
  if (!src || typeof src.code !== 'string') continue;
  await writeFile(path.join(OUT, `${id}.json`), JSON.stringify({ id, title: src.title ?? '', code: src.code, savedAt }) + '\n');
  console.log(`saved ${id}  ${src.title ?? ''}`);
}
console.log(`${ids.length} gallery shaders → web/public/snapshots`);
