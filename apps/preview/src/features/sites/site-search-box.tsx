import type { UnitSystem } from '@av/client';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { countryName, formatAway, type SiteHit, type SiteResultGroup } from './site-search';

interface SiteSearchProps {
  readonly units: UnitSystem;
  readonly disabled: boolean;
  /** Starts loading the world's launches; resolves when a search may find more than before. */
  readonly onPrepare: () => Promise<void>;
  readonly onFind: (query: string) => readonly SiteResultGroup[];
  readonly onOpen: (hit: SiteHit) => void;
}

const coords = (hit: SiteHit) => `${hit.lat.toFixed(4)}°, ${hit.lon.toFixed(4)}°`;

/**
 * The launch search: a rail button that opens a text box with its results below. Arrow keys move through the
 * results, Enter opens the chosen one, Escape, Tab or a press outside closes the box.
 */
export function SiteSearch({ units, disabled, onPrepare, onFind, onOpen }: SiteSearchProps) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [active, setActive] = useState(0), [loaded, setLoaded] = useState(0);
  const box = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), opener = useRef<HTMLButtonElement>(null);
  const prepare = () => { void onPrepare().then(() => setLoaded(count => count + 1)); };
  const close = (refocus: boolean) => { setOpen(false); setQuery(''); setActive(0); if (refocus) opener.current?.focus(); };

  useLayoutEffect(() => {
    if (!open) return;
    input.current?.focus();
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !box.current?.contains(event.target)) close(false); };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);

  // Searched again per keystroke and when more launches have loaded; other renders reuse the results.
  const groups = useMemo(() => open ? onFind(query) : [], [open, query, loaded]), hits = groups.flatMap(group => group.hits);
  const chosen = Math.min(active, hits.length - 1);
  const pick = (hit: SiteHit | undefined) => { if (hit) { close(false); onOpen(hit); } };
  let row = 0;

  return (
    <div id="site-search" ref={box}>
      <button
        id="site-search-open" ref={opener} type="button" aria-label="Search launches" aria-keyshortcuts="/" aria-expanded={open} disabled={disabled}
        onPointerEnter={prepare} onFocus={prepare} onClick={() => { prepare(); if (open) close(false); else setOpen(true); }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" />
        </svg>
      </button>
      {open ? (
        <div id="site-search-panel">
          <input
            ref={input} type="search" role="combobox" aria-label="Search launches" aria-expanded="true" aria-controls="site-search-results"
            aria-activedescendant={hits.length ? `site-result-${chosen}` : undefined} autocomplete="off" spellcheck={false} enterkeyhint="go"
            placeholder="Search launches or paste coordinates" value={query}
            onInput={event => { setQuery((event.currentTarget as HTMLInputElement).value); setActive(0); }}
            onKeyDown={event => {
              if (event.isComposing) return;
              if (event.key === 'Escape') { event.preventDefault(); close(true); }
              else if (event.key === 'Tab') close(false);
              else if (event.key === 'Enter') { event.preventDefault(); pick(hits[chosen]); }
              else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (hits.length) setActive((chosen + (event.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length);
              }
            }}
          />
          <div id="site-search-results" role="listbox" aria-label="Launches">
            {groups.map(group => (
              <div key={group.title} role="group" aria-label={group.title}>
                <p class="site-search-title" aria-hidden="true">{group.title}</p>
                {group.hits.map(hit => {
                  const index = row++, place = hit.name ? (hit.country ? countryName(hit.country) : '') : 'Open the forecast here';
                  return (
                    <button
                      key={index} id={`site-result-${index}`} type="button" role="option" tabIndex={-1} aria-selected={index === chosen}
                      class="site-result" onPointerMove={() => setActive(index)} onClick={() => pick(hit)}
                    >
                      <span class="site-result-name">{hit.name || coords(hit)}{place ? <small>{place}</small> : null}</span>
                      <span class="site-result-away">{formatAway(hit, units)}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <p class="site-search-none" role="status" hidden={!query.trim() || hits.length > 0}>No launch by that name</p>
        </div>
      ) : null}
    </div>
  );
}
