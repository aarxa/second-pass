#!/usr/bin/env node
// Saves a copy of the gallery into web/public/snapshots/:
//   gallery.json     the gallery list, as the server sends it
//   <id>.json        each gallery shader's code and title
//   thumbs/<id>.webp each gallery shader's thumbnail
//
// The site is static on Netlify, but the server behind it sleeps on its free tier and takes up to a
// minute to wake. With saved copies, the Gallery page lists every shader with its picture at once,
// and the editor shows a gallery shader's code and runs it, then both switch to the server's live
// versions when it answers. Gallery pieces are read-only, so the copies stay accurate; run this again
// after adding a shader to the gallery or taking one out.
//
//   npm run snapshot                                # from the live site
//   SNAPSHOT_FROM=http://localhost:8787 npm run snapshot

import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FROM = (process.env.SNAPSHOT_FROM ?? 'https://second-pass.netlify.app').replace(/\/$/, '');
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'public', 'snapshots');
const THUMBS = path.join(OUT, 'thumbs');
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

async function getBytes(url, attempts = 12) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      if (res.status === 404) return null;
      throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (i >= attempts) throw new Error(`${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }
}

const items = [];
for (let cursor = null; ; ) {
  const qs = new URLSearchParams({ limit: '50' });
  if (cursor) qs.set('cursor', cursor);
  const page = await getJson(`${FROM}/api/shaders?${qs}`);
  for (const it of page.items) if (ID_RE.test(it.id)) items.push(it);
  if (!page.nextCursor) break;
  cursor = page.nextCursor;
}
const ids = items.map((it) => it.id);

await mkdir(THUMBS, { recursive: true });
// Copies of shaders that have left the gallery are removed.
for (const f of await readdir(OUT)) {
  const id = f.slice(0, -5);
  if (f.endsWith('.json') && ID_RE.test(id) && !ids.includes(id)) await rm(path.join(OUT, f));
}
for (const f of await readdir(THUMBS)) {
  if (!ids.includes(f.replace(/\.webp$/, ''))) await rm(path.join(THUMBS, f));
}

const savedAt = new Date().toISOString();
for (const id of ids) {
  const src = await getJson(`${FROM}/api/shaders/${id}/code`);
  if (!src || typeof src.code !== 'string') continue;
  await writeFile(path.join(OUT, `${id}.json`), JSON.stringify({ id, title: src.title ?? '', code: src.code, savedAt }) + '\n');
  console.log(`saved ${id}  ${src.title ?? ''}`);
}
// Thumbnails: a gallery item records when its picture last changed (thumbnailAt), and the copy is
// only used while that still matches, so a newer picture on the server is never hidden.
for (const it of items) {
  if (!it.thumbnailAt) continue;
  const img = await getBytes(`${FROM}/api/shaders/${it.id}/thumbnail?v=${new Date(it.thumbnailAt).getTime()}`);
  if (img) await writeFile(path.join(THUMBS, `${it.id}.webp`), img);
}

await writeFile(path.join(OUT, 'gallery.json'), JSON.stringify({ items, savedAt }) + '\n');
console.log(`${ids.length} gallery shaders, with thumbnails, → web/public/snapshots`);
