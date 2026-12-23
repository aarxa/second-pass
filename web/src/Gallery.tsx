// Gallery: the shaders someone added (new ones are drafts until then), most recently added first,
// loaded a page at a time with the server's cursor. Hovering a card runs the real shader in it; the
// ones the agent wrote say so under the picture, with the judge's score, and link to their replay.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { RunSummary } from './agentRun';
import { FadeImg } from './FadeImg';
import { LiveShader } from './LiveShader';
import { SiteFooter, TopBar, usePageTitle } from './theme';

interface Item {
  id: string;
  title: string;
  forkedFrom: string | null;
  createdAt: string;
  updatedAt: string;
  thumbnailAt: string | null;
  publishedAt: string; // always set for gallery items
}

type Filter = 'all' | 'agent' | 'people';

/** A stable two-color gradient per shader for cards that don't have a thumbnail yet. */
function placeholder(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const a = h % 360, b = (a + 60 + (h >> 9) % 120) % 360;
  return `linear-gradient(135deg, hsl(${a} 55% 30%), hsl(${b} 55% 18%))`;
}

const PAGE = 24;

/** "Added Nov 19" (with the year once it isn't this year's). */
function added(iso: string): string {
  const d = new Date(iso);
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return `Added ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(thisYear ? {} : { year: 'numeric' }) })}`;
}

// Each shader's code, fetched once, for the live preview on hover. Gallery pieces are read-only, so the
// saved copy (scripts/snapshot-gallery.mjs) is the same code, and it's there even while the server sleeps.
const codeCache = new Map<string, Promise<string | null>>();
const json = <T,>(url: string) => fetch(url).then((r) => (r.ok ? (r.json() as Promise<T>) : Promise.reject(new Error(url))));
function codeFor(id: string): Promise<string | null> {
  if (!codeCache.has(id)) {
    codeCache.set(
      id,
      // a path with no saved copy gets the site's index.html, which isn't JSON: then ask the server
      json<{ code: string }>(`/snapshots/${id}.json`)
        .catch(() => json<{ code: string }>(`/api/shaders/${id}/code`))
        .then((j) => j?.code ?? null)
        .catch(() => null),
    );
  }
  return codeCache.get(id)!;
}

// The saved gallery list. A saved thumbnail is used only while the item's thumbnailAt still matches.
interface Saved { items: Item[]; savedAt: string }
const thumbUrl = (it: Item, saved: Map<string, string | null>) =>
  saved.get(it.id) === it.thumbnailAt ? `/snapshots/thumbs/${it.id}.webp` : `/api/shaders/${it.id}/thumbnail?v=${new Date(it.thumbnailAt!).getTime()}`;
// Only devices with a real pointer get hover previews, and only if motion is welcome.
const hoverPreviews = () =>
  window.matchMedia('(hover: hover) and (pointer: fine)').matches && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function Card({ it, thumb, run, forkedTitle }: { it: Item; thumb: string | null; run?: RunSummary; forkedTitle?: string }) {
  const navigate = useNavigate();
  const [hover, setHover] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [forking, setForking] = useState(false);
  const [forkFailed, setForkFailed] = useState('');

  useEffect(() => {
    if (!hover) return;
    let live = true;
    const t = window.setTimeout(() => codeFor(it.id).then((c) => live && setCode(c)), 150);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [hover, it.id]);

  const fork = async () => {
    setForking(true);
    setForkFailed('');
    const res = await fetch(`/api/shaders/${it.id}/fork`, { method: 'POST' }).catch(() => null);
    if (res?.ok) navigate(`/s/${((await res.json()) as { id: string }).id}`);
    else {
      setForking(false);
      setForkFailed(res?.status === 429 ? 'Too many forks; try later' : "Couldn't fork");
    }
  };

  const enter = () => hoverPreviews() && setHover(true);
  const leave = () => setHover(false);
  const score = run?.scores[run.scores.length - 1];
  return (
    <article className="card">
      <div className="thumb-wrap">
        <Link to={`/s/${it.id}`} className="thumb" style={{ background: placeholder(it.id) }} onPointerEnter={enter} onPointerLeave={leave} onFocus={enter} onBlur={leave}>
          {thumb && (
            // the saved copy, or the server's, whose ?v= is the thumbnail's version: the URL changes when
            // the image does, so the server can let the browser cache each version forever
            <FadeImg
              src={thumb}
              alt=""
              loading="lazy"
              decoding="async"
              width={320}
              height={180}
              onError={(e) => (e.currentTarget.style.display = 'none')}
            />
          )}
          {hover && code && <LiveShader code={code} label={it.title} />}
        </Link>
      </div>
      <div className="card-row">
        <div className="card-body">
          <Link to={`/s/${it.id}`} className="card-title">{it.title}</Link>
          <div className="card-meta">
            {run
              ? <Link to={`/agent/${run.id}`} title="Watch the agent's run">By the agent · {score}/10</Link>
              : added(it.publishedAt)}
            {it.forkedFrom && <> · forked from {forkedTitle ?? it.forkedFrom}</>}
          </div>
        </div>
        <button className="secondary small" onClick={fork} disabled={forking}>{forking ? 'Forking…' : 'Fork'}</button>
      </div>
      {forkFailed && <span className="error-text small card-error">{forkFailed}</span>}
    </article>
  );
}

export function Gallery() {
  const [items, setItems] = useState<Item[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [runOf, setRunOf] = useState<Map<string, RunSummary>>(new Map()); // gallery id -> the agent run that wrote it
  // The saved gallery (web/public/snapshots), shown until the server answers: id -> its saved thumbnail's version
  const [savedThumbs, setSavedThumbs] = useState<Map<string, string | null>>(new Map());
  const [fromSaved, setFromSaved] = useState(false); // the list on screen is the saved one
  const live = useRef(false); // the server has sent a list
  const started = useRef(false);
  usePageTitle('Gallery');

  const loadMore = useCallback(async function load(after: string | null, attempt = 1): Promise<void> {
    setLoading(true);
    setError(null);
    const slowTimer = window.setTimeout(() => setSlow(true), 3000);
    let retrying = false;
    try {
      const qs = new URLSearchParams({ limit: String(PAGE) });
      if (after) qs.set('cursor', after);
      const res = await fetch(`/api/shaders?${qs}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const page = (await res.json()) as { items: Item[]; nextCursor: string | null };
      live.current = true;
      setFromSaved(false);
      setItems((prev) => (after ? [...prev, ...page.items] : page.items)); // the first page replaces the saved list
      setCursor(page.nextCursor);
      setDone(page.nextCursor === null);
    } catch (e) {
      // Netlify gives up on a server that takes too long to wake, so the first request can fail while it's still
      // starting. With the saved gallery on screen, keep trying quietly for a couple of minutes instead.
      if (!after && !live.current && attempt < 8) {
        retrying = true;
        window.setTimeout(() => void load(null, attempt + 1), 8000);
      } else setError((e as Error).message);
    } finally {
      // while retrying, the timer is left to run, so a quick failure still brings up the waking note
      if (!retrying) {
        window.clearTimeout(slowTimer);
        setSlow(false);
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice in development
    started.current = true;
    void loadMore(null);
    // The saved gallery, a static file: on screen at once, until the server's list replaces it.
    fetch('/snapshots/gallery.json')
      .then((r) => (r.ok ? (r.json() as Promise<Saved>) : null))
      .then((saved) => {
        if (!saved?.items?.length || live.current) return; // the server answered first: nothing to do
        setSavedThumbs(new Map(saved.items.map((it) => [it.id, it.thumbnailAt])));
        setItems(saved.items);
        setDone(true);
        setFromSaved(true);
      })
      .catch(() => {}); // not there (or not JSON): wait for the server as before
    // Which gallery shaders the agent wrote: the runs list (a static file) links each run to its copy.
    fetch('/agent-runs/index.json')
      .then((r) => (r.ok ? (r.json() as Promise<RunSummary[]>) : []))
      .then((runs) => setRunOf(new Map(runs.flatMap((r) => (r.galleryId ? [[r.galleryId, r] as const] : [])))))
      .catch(() => {});
  }, [loadMore]);

  const titles = new Map(items.map((i) => [i.id, i.title]));
  const shown = items.filter((i) => filter === 'all' || (filter === 'agent') === runOf.has(i.id));
  const count = (f: Filter) => items.filter((i) => f === 'all' || (f === 'agent') === runOf.has(i.id)).length;
  const firstLoad = loading && items.length === 0;

  return (
    <div className="page doc gallery-page">
      <TopBar active="gallery" />
      <main className="wrap">
      <header className="page-head">
        <h1>Gallery</h1>
        <p>Shaders people and the agent have added. <span className="hover-only">Hover one to run it. </span>Open one to see the code, or fork it to make your own.</p>
      </header>
      <div className="tabs" role="group" aria-label="Show">
        {([['all', 'All'], ['agent', 'By the agent'], ['people', 'By people']] as [Filter, string][]).map(([f, label]) => (
          <button key={f} className={`tab${filter === f ? ' on' : ''}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {label}{items.length > 0 && <span>{count(f)}</span>}
          </button>
        ))}
      </div>
      {slow && (fromSaved ? (
        <p className="waking-line" role="status"><i className="spinner" aria-hidden="true" /> This is the saved gallery: open any shader to run it. Forking works once the free server is up, within a minute.</p>
      ) : (
        <p className="waking-line" role="status"><i className="spinner" aria-hidden="true" /> Waking the server… the free server sleeps when nobody has used it for a while. This takes up to a minute.</p>
      ))}
      <div className="gallery">
        {firstLoad && Array.from({ length: 6 }, (_, i) => <div key={i} className="card skeleton" aria-hidden="true"><div className="thumb" /><div className="bar" /><div className="bar short" /></div>)}
        {shown.map((it) => <Card key={it.id} it={it} thumb={it.thumbnailAt ? thumbUrl(it, savedThumbs) : null} run={runOf.get(it.id)} forkedTitle={it.forkedFrom ? titles.get(it.forkedFrom) : undefined} />)}
        {!loading && !error && items.length > 0 && shown.length === 0 && (
          <div className="muted">Nothing here yet for this filter.</div>
        )}
        {items.length === 0 && !loading && !error && (
          <div className="muted">Nothing here yet. Open a shader, give it a name, and choose Add to gallery.</div>
        )}
      </div>
      <div className="gallery-footer">
        {error && <span className="error-text">Couldn't load shaders ({error}). </span>}
        {!done && !firstLoad && (
          <button className="secondary" disabled={loading} onClick={() => loadMore(cursor)}>
            {loading ? 'Loading…' : error ? 'Try again' : 'Load more'}
          </button>
        )}
      </div>
      </main>
      <SiteFooter />
    </div>
  );
}
