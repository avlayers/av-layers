import type { GeoPoint, UnitSystem } from '@av/client';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { formatAway, formatPlace, type SiteHit, type SiteResultGroup } from './site-search';

interface SiteSearchProps {
  readonly units: UnitSystem;
  readonly disabled: boolean;
  /** Starts loading the world's launches; resolves when a search may find more than before, false when they failed to load. */
  readonly onPrepare: () => Promise<boolean>;
  /** Results for `query`; for an empty one the saved, recent and nearby launches, or with `from` those nearest it. */
  readonly onFind: (query: string, from?: GeoPoint) => readonly SiteResultGroup[];
  /** The user's position, or null where the browser gives none. */
  readonly onLocate: () => Promise<GeoPoint | null>;
  readonly onOpen: (hit: SiteHit) => void;
}

const coords = (hit: SiteHit) => `${hit.lat.toFixed(4)}°, ${hit.lon.toFixed(4)}°`;

/**
 * The launch search: a rail button that opens a text box with its results below. Arrow keys move through the
 * rows, Enter opens the chosen one, Escape, Tab or a press outside closes the box. The typed text stays for the
 * next opening, selected. Before typing, the last row lists the launches nearest the user.
 */
export function SiteSearch({ units, disabled, onPrepare, onFind, onLocate, onOpen }: SiteSearchProps) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [active, setActive] = useState(0), [loaded, setLoaded] = useState(0);
  const [loading, setLoading] = useState(0), [failed, setFailed] = useState(false), [mine, setMine] = useState<GeoPoint | 'asked' | 'none' | null>(null);
  const box = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), opener = useRef<HTMLButtonElement>(null);
  /** Counts position requests and what ends them, so an answer applies only while its request is the latest. */
  const asked = useRef(0);
  const prepare = () => {
    setLoading(count => count + 1);
    const done = (ok: boolean) => { setLoading(count => count - 1); setLoaded(count => count + 1); setFailed(!ok); };
    void onPrepare().then(done, () => done(false));
  };
  const close = (refocus: boolean) => { setOpen(false); setActive(0); setMine(null); asked.current++; if (refocus) opener.current?.focus(); };
  const locate = () => {
    if (mine === 'asked') return;
    const request = ++asked.current;
    setMine('asked');
    const got = (point: GeoPoint | null) => { if (request === asked.current) { setMine(point ?? 'none'); setActive(0); } };
    void onLocate().then(got, () => got(null));
  };

  useLayoutEffect(() => {
    if (!open) return;
    input.current?.focus();
    input.current?.select();
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !box.current?.contains(event.target)) close(false); };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);

  // Searched again per keystroke and when more launches have loaded; other renders reuse the results.
  const typed = query.trim() !== '', from = !typed && mine && typeof mine === 'object' ? mine : undefined;
  const groups = useMemo(() => open ? onFind(query, from) : [], [open, query, loaded, from]), hits = groups.flatMap(group => group.hits);
  const nearMe = !typed && !from, rows = hits.length + (nearMe ? 1 : 0), chosen = Math.min(active, rows - 1);
  const pick = (index: number) => {
    const hit = hits[index];
    if (hit) { close(false); onOpen(hit); } else if (nearMe && index === hits.length) locate();
  };
  // A failed index is no empty result: it says so and offers to try again.
  const retry = !loading && failed && !hits.length;
  const status = retry ? "Couldn't load launches"
    : typed && !hits.length ? (loading ? 'Loading launches…' : 'No launch by that name')
    : from && !hits.length ? (loading ? 'Loading launches…' : 'No launch near you') : mine === 'none' && nearMe ? 'Location unavailable' : '';
  useEffect(() => { if (open) box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [open, chosen]);
  let row = 0;

  return (
    <div id="site-search" ref={box}>
      <button
        id="site-search-open" class="glass" ref={opener} type="button" aria-label="Search launches" aria-keyshortcuts="/" aria-expanded={open} disabled={disabled}
        onPointerEnter={prepare} onFocus={prepare} onClick={() => { prepare(); if (open) close(false); else setOpen(true); }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" />
        </svg>
      </button>
      {open ? (
        <div id="site-search-panel" class="glass">
          <input
            ref={input} type="search" role="combobox" aria-label="Search launches" aria-expanded="true" aria-controls="site-search-results"
            aria-activedescendant={rows ? `site-result-${chosen}` : undefined} autocomplete="off" spellcheck={false} enterkeyhint="go"
            placeholder="Launch or place" value={query}
            onInput={event => { setQuery((event.currentTarget as HTMLInputElement).value); setActive(0); setMine(null); asked.current++; }}
            onKeyDown={event => {
              if (event.isComposing) return;
              if (event.key === 'Escape') { event.preventDefault(); close(true); }
              else if (event.key === 'Tab') close(false);
              else if (event.key === 'Enter') { event.preventDefault(); pick(chosen); }
              else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (rows) setActive((chosen + (event.key === 'ArrowDown' ? 1 : rows - 1)) % rows);
              }
            }}
          />
          <div id="site-search-results" role="listbox" aria-label="Launches">
            {groups.map(group => (
              <div key={group.title} role="group" aria-label={group.title}>
                <p class="site-search-title" aria-hidden="true">{group.title}</p>
                {group.hits.map(hit => {
                  const index = row++, place = hit.name ? formatPlace(hit, units) : 'Open forecast';
                  return (
                    <button
                      key={index} id={`site-result-${index}`} type="button" role="option" tabIndex={-1} aria-selected={index === chosen}
                      class="site-result" onPointerMove={() => setActive(index)} onClick={() => pick(index)}
                    >
                      <span class="site-result-name">{hit.name || coords(hit)}{place ? <small>{place}</small> : null}</span>
                      <span class="site-result-away">{formatAway(hit, units)}</span>
                    </button>
                  );
                })}
              </div>
            ))}
            {nearMe ? (
              <button
                id={`site-result-${hits.length}`} type="button" role="option" tabIndex={-1} aria-selected={chosen === hits.length}
                class="site-result" onPointerDown={event => event.preventDefault()} onPointerMove={() => setActive(hits.length)} onClick={() => pick(hits.length)}
              >
                <span class="site-result-name">{mine === 'asked' ? 'Locating…' : 'Launches near me'}</span>
              </button>
            ) : null}
          </div>
          <p class="site-search-none" role="status" hidden={!status}>
            {status}{retry ? <button type="button" class="site-search-retry" onClick={() => { prepare(); input.current?.focus(); }}>Retry</button> : null}
          </p>
        </div>
      ) : null}
    </div>
  );
}
