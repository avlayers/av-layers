import type { RefObject } from 'preact';
import type { DisplayUnits, GeoPoint } from '@av/client';
import { windSpeedUnitLabel } from '@av/contracts/units';
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { register } from '../../app/dismiss-stack';
import { Glyph } from '../../ui/glyphs';
import { FIT_CROSS, FIT_OFF, FIT_ON, LAUNCH_GREEN, LAUNCH_INK, siteMarksVersion } from './launch-fit';
import { defaultName } from './saved-places';
import { formatAway, formatPlace, formatSurfaceWind, type SearchMarks, type SiteHit, type SiteResultGroup } from './site-search';

interface SiteSearchProps {
  readonly openRef?: RefObject<() => void>;
  readonly units: DisplayUnits;
  readonly disabled: boolean;
  /** Starts loading the world's launches; resolves when a search may find more than before, false when they failed to load. */
  readonly onPrepare: () => Promise<boolean>;
  /** Results for `query`; for an empty one the saved, recent and nearby launches, or with `from` those nearest it. */
  readonly onFind: (query: string, from?: GeoPoint) => readonly SiteResultGroup[];
  /** The map's launch marks, each row showing its launch's; null without marks. */
  readonly onMarks: () => SearchMarks | null;
  /** Answers with the user's position, and again when a fresh fix moves it; null where the browser gives none. */
  readonly onLocate: (answer: (at: GeoPoint | null) => void) => void;
  readonly onOpen: (hit: SiteHit) => void;
}

/** Each mark's style name and words: read after the name by screen readers, and the hover title. */
const MARKS: Record<number, { name: string; words: string }> = { [FIT_ON]: { name: 'on', words: 'Wind on' }, [FIT_CROSS]: { name: 'cross', words: 'Check' }, [FIT_OFF]: { name: 'off', words: 'Wind off' } };

const hitId = (hit: SiteHit) => `site-result-${hit.place ? 'place' : 'launch'}-${hit.lat}-${hit.lon}`;
const NEAR_ME = 'site-result-near';
const coords = (hit: SiteHit) => `${hit.lat.toFixed(4)}°, ${hit.lon.toFixed(4)}°`;

/**
 * The launch search: a rail button that opens a text box with its results below. Arrow keys move through the
 * rows, Enter opens the chosen one, Escape, Tab or a press outside closes the box. The typed text stays for the
 * next opening, selected. Before typing, the last row lists the launches nearest the user. Each launch shows the
 * map's wing with the map's green mark, or faded when off, for the hour on screen, and the first group holding a mark names that hour.
 */
export function SiteSearch({ openRef, units, disabled, onPrepare, onFind, onMarks, onLocate, onOpen }: SiteSearchProps) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [active, setActive] = useState<string | null>(null), [loaded, setLoaded] = useState(0);
  const [pressed, setPressed] = useState<readonly SiteResultGroup[] | null>(null);
  const [loading, setLoading] = useState(0), [failed, setFailed] = useState(false), [mine, setMine] = useState<GeoPoint | 'asked' | 'none' | null>(null);
  const box = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), opener = useRef<HTMLButtonElement>(null);
  /** Counts position requests and what ends them, so an answer applies only while its request is the latest. */
  const asked = useRef(0);
  const prepare = () => {
    setLoading(count => count + 1);
    const done = (ok: boolean) => { setLoading(count => count - 1); setLoaded(count => count + 1); setFailed(!ok); };
    void onPrepare().then(done, () => done(false));
  };
  const show = () => {
    if (disabled) return;
    if (open) { input.current?.focus(); return; }
    prepare();
    setOpen(true);
  };
  useImperativeHandle(openRef ?? null, () => show);
  const close = (refocus: boolean) => { setOpen(false); setPressed(null); setActive(null); setMine(null); asked.current++; if (refocus) opener.current?.focus(); };
  const locate = () => {
    if (mine === 'asked') return;
    const request = ++asked.current;
    setMine('asked');
    // A later answer (a fresh fix after the stored one) re-ranks the list and keeps the row under the finger.
    let first = true;
    onLocate(point => {
      if (request !== asked.current) return;
      setMine(point ?? 'none');
      if (first) setActive(null);
      first = false;
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    input.current?.focus();
    input.current?.select();
    // Modal: the press that closes the search does nothing else, as with a sheet.
    return box.current ? register(box.current, () => close(false), true) : undefined;
  }, [open]);

  // Searched again per keystroke and when more launches have loaded; other renders reuse the results.
  const typed = query.trim() !== '', from = !typed && mine && typeof mine === 'object' ? mine : undefined;
  // `loaded` re-runs the search when more launches arrive; `onFind` reads them.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const results = useMemo(() => open ? onFind(query, from) : [], [open, query, loaded, from, onFind]);
  const groups = pressed ?? results, hits = groups.flatMap(group => group.hits);
  // Keep a pointer target still until its click or cancellation, even if a fresh fix arrives.
  useLayoutEffect(() => {
    if (!pressed) return;
    let timer: number;
    const release = () => { timer = window.setTimeout(() => setPressed(null), 0); };
    window.addEventListener('pointerup', release, { once: true });
    window.addEventListener('pointercancel', release, { once: true });
    window.addEventListener('blur', release, { once: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('blur', release);
    };
  }, [pressed]);
  // Re-read when the map's marks change, only while open; a change never reruns the search.
  const marksVersion = open ? siteMarksVersion.value : 0;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `marksVersion` re-reads marks that `onMarks` holds outside React
  const marks = useMemo(() => open ? onMarks() : null, [open, marksVersion, onMarks]);
  const markOf = (hit: SiteHit) => hit.name && !hit.place && marks ? marks.mark(hit) : 0;
  const hazardOf = (hit: SiteHit) => hit.name && !hit.place ? marks?.hazard?.(hit) ?? null : null;
  const favourites = marks?.wind && groups.find(group => group.favourites);
  const hourGroup = favourites ?? (marks ? groups.find(group => group.hits.some(hit => markOf(hit) || hazardOf(hit))) : undefined);
  const period = marks?.gustWindowH;
  const windLabel = `SFC ${windSpeedUnitLabel(units)}${period == null ? '' : period ? ` · G ${period}h max` : ' · G instant'}`;
  const nearMe = !typed && !from, ids = hits.map(hitId);
  if (nearMe) ids.push(NEAR_ME);
  const rows = ids.length, chosen = active === null ? 0 : ids.indexOf(active);
  const pick = (index: number) => {
    const hit = hits[index];
    if (hit) { close(false); onOpen(hit); } else if (nearMe && index === hits.length) locate();
  };
  // A failed index says so and offers to try again, also beside the matches loaded map tiles still give.
  const lost = mine === 'none' && nearMe, retry = !loading && failed && !lost;
  const status = lost ? 'Location unavailable' : retry ? "Couldn't load launches"
    : typed && !hits.length ? (loading ? 'Loading launches…' : 'No launch or place found')
    : from && !hits.length ? (loading ? 'Loading launches…' : 'No launch near you') : '';
  useEffect(() => { if (open) box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [open, chosen]);

  return (
    <div id="site-search" class="site-search" ref={box}>
      <button
        id="site-search-open" class="site-search-open rail-button glass" ref={opener} type="button" aria-label="Search launches, towns, or coordinates" aria-keyshortcuts="/" aria-expanded={open} disabled={disabled}
        onPointerEnter={prepare} onFocus={prepare} onClick={open ? () => close(false) : show}
      >
        <Glyph id="search" width={18} height={18} />
      </button>
      {open ? (
        <div id="site-search-panel" class="site-search-panel pop-body">
          <input
            ref={input} type="search" role="combobox" aria-label="Search launches, towns, or coordinates" aria-expanded="true" aria-controls="site-search-results"
            aria-activedescendant={ids[chosen]} autocomplete="off" spellcheck={false} enterkeyhint="go"
            placeholder="Launch, town, or coordinates" value={query}
            onInput={event => { setQuery((event.currentTarget as HTMLInputElement).value); setActive(null); setMine(null); asked.current++; }}
            onKeyDown={event => {
              if (event.isComposing) return;
              if (event.key === 'Escape') { event.preventDefault(); close(true); }
              else if (event.key === 'Tab' && (event.shiftKey || !retry)) close(false);
              else if (event.key === 'Enter') { event.preventDefault(); pick(chosen); }
              else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const down = event.key === 'ArrowDown';
                const next = down ? chosen + 1 : (chosen <= 0 ? rows : chosen) - 1;
                if (rows) setActive(ids[next % rows]!);
              }
            }}
          />
          <div id="site-search-results" class="site-search-results" role="listbox" aria-label="Launches and places" style={{ '--swatch-bg': LAUNCH_GREEN, '--swatch-ink': LAUNCH_INK }}>
            {groups.map(group => (
              <div key={group.title} role="group" aria-label={group === hourGroup ? `${group.title}, ${marks!.hour}${group === favourites ? ', ' + windLabel : ''}` : group.title}>
                <p class="site-search-title" aria-hidden="true">
                  {group.title}{group === hourGroup ? <span class="site-search-hour"> · {marks!.hour}</span> : null}
                  {group === favourites ? <b><br />{windLabel}</b> : null}
                </p>
                {group.hits.map(hit => {
                  const id = hitId(hit), place = hit.name ? (hit.own && hit.name !== defaultName(hit) ? defaultName(hit) : formatPlace(hit, units)) : 'Open forecast', hazard = hazardOf(hit), warning = hazard === 'hazard' ? 'Hazard' : hazard === 'unknown' ? 'Unevaluated' : null, shown = warning ? undefined : MARKS[markOf(hit)];
                  return (
                    <button
                      key={id} id={id} type="button" role="option" tabIndex={-1} aria-selected={id === ids[chosen]}
                      class="site-result" onPointerDown={() => setPressed(groups)} onPointerMove={() => { if (!pressed) setActive(id); }} onClick={() => { close(false); onOpen(hit); }}
                    >
                      <span class="site-result-name">
                        {hit.name && !hit.place ? <span class="site-result-mark" data-mark={shown?.name} title={shown && `${shown.words} · ${marks!.hour}`} aria-hidden="true"><Glyph id={hit.own ? 'star' : 'launch'} width={12} height={12} /></span> : null}
                        {warning ? <span class="site-result-hazard" data-hazard={hazard} role="img" aria-label={warning} title={warning}>{hazard === 'hazard' ? <Glyph id="warn" width={12} height={12} /> : '?'}</span> : null}
                        {hit.name || coords(hit)}{shown ? <span class="sr-only">, {shown.words},</span> : null}<small>{place || '\u00a0'}</small>
                      </span>
                      <span class="site-result-away">
                        {group === favourites ? <b>{formatSurfaceWind(marks!.wind!(hit), units)}</b> : null}
                        <small>{formatAway(hit, units)}</small>
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
            {nearMe ? (
              <button
                id={NEAR_ME} type="button" role="option" tabIndex={-1} aria-selected={chosen === hits.length}
                class="site-result" onPointerDown={event => event.preventDefault()} onPointerMove={() => setActive(NEAR_ME)} onClick={() => pick(hits.length)}
              >
                <span class="site-result-name">{mine === 'asked' ? 'Locating…' : 'Launches near me'}</span>
              </button>
            ) : null}
          </div>
          <p class="site-search-none" role="status" hidden={!status}>
            {status}{retry ? <button type="button" class="site-search-retry" onKeyDown={event => { if (event.key === 'Tab' && !event.shiftKey) close(false); }} onClick={() => { prepare(); input.current?.focus(); }}>Retry</button> : null}
          </p>
        </div>
      ) : null}
    </div>
  );
}
