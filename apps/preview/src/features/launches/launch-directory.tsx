import type { UnitSystem } from '@av/client';
import type { WindgramTheme } from '@av/windgram';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { MapTheme } from '../../themes/registry';
import { Glyph } from '../../ui/glyphs';
import { spotKey, type SavedPlace } from '../sites/saved-places';
import type { Site, SiteCatalog } from '../sites/site-catalog';
import { prepareSearch, searchSites } from '../sites/site-search';
import { catalogSlugIndex, type SiteSlugIndex } from '../sites/site-slug';
import { DisplaySettingsPopover } from './display-settings';
import { launchDirectoryUrl, launchPageUrl, mapUrlForLaunch } from './launch-route';

interface LaunchDirectoryProps {
  readonly catalog: SiteCatalog;
  readonly savedPlaces: readonly SavedPlace[];
  readonly initialCountry: string | null;
  readonly initialQuery: string;
  readonly theme: MapTheme;
  readonly wgTheme: WindgramTheme;
  readonly units: UnitSystem;
  readonly onThemeChange: (theme: MapTheme) => void;
  readonly onWgThemeChange: (theme: WindgramTheme) => void;
  readonly onUnitsChange: (units: UnitSystem) => void;
  readonly onNavigate: (url: string) => void;
}

const PAGE_SIZE = 60;

const REGION_NAMES = (() => {
  try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch { return null; }
})();

function countryLabel(code: string): string {
  try { return REGION_NAMES?.of(code) ?? code; } catch { return code; }
}

function formatElevation(metres: number, units: UnitSystem): string {
  return units === 'imperial'
    ? `${Math.round(metres * 3.28084).toLocaleString()} ft`
    : `${Math.round(metres).toLocaleString()} m`;
}

function mapHomeHref(theme: MapTheme, units: UnitSystem): string {
  const params = new URLSearchParams();
  params.set('theme', theme);
  params.set('units', units);
  return `/?${params.toString()}`;
}

export function LaunchDirectory({
  catalog,
  savedPlaces,
  initialCountry,
  initialQuery,
  theme,
  wgTheme,
  units,
  onThemeChange,
  onWgThemeChange,
  onUnitsChange,
  onNavigate
}: LaunchDirectoryProps) {
  const [loaded, setLoaded] = useState(catalog.worldLoaded);
  const [failed, setFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [country, setCountry] = useState(initialCountry ?? 'US');
  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const pendingFocusRef = useRef<{ readonly scope: string; readonly index: number } | null>(null);

  useEffect(() => {
    document.title = 'Launches · Windmark';
  }, []);

  useEffect(() => {
    if (catalog.worldLoaded) { setLoaded(true); setFailed(false); return; }
    let active = true;
    setFailed(false);
    catalog.loadWorld().then(() => {
      if (!active) return;
      if (catalog.worldLoaded) setLoaded(true);
      else setFailed(true);
    });
    return () => { active = false; };
  }, [catalog, loadAttempt]);

  useEffect(() => {
    setCountry(initialCountry ?? 'US');
    setSelectedRegion(null);
  }, [initialCountry]);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  // Focus search on `/`
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  // Debounced URL sync for `?q=` and `?country=`
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const nextUrl = launchDirectoryUrl({ country, query, theme, wgTheme, units });
      if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
        try { window.history.replaceState(null, '', nextUrl); } catch { /* rate-limited */ }
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [country, query, theme, units, wgTheme]);

  const savedKeySet = useMemo(() => new Set(savedPlaces.map(spotKey)), [savedPlaces]);
  const slugIndex: SiteSlugIndex | null = useMemo(() => (loaded ? catalogSlugIndex(catalog) : null), [catalog, loaded]);
  const allSites = useMemo(() => (loaded ? catalog.named() : []), [catalog, loaded]);
  const allPlaces = useMemo(() => (loaded ? catalog.places() : []), [catalog, loaded]);

  // Pre-warm search folding after first paint so the first keystroke avoids synchronous NFKD folding
  useEffect(() => {
    if (!loaded || !allSites.length) return;
    const warm = () => {
      prepareSearch(allSites);
      if (allPlaces.length) prepareSearch(allPlaces);
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(warm, { timeout: 2000 });
      return () => window.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(warm, 300);
    return () => window.clearTimeout(id);
  }, [allPlaces, allSites, loaded]);

  const countries = useMemo(() => {
    const counts = new Map<string, number>();
    for (const site of allSites) {
      if (!site.country) continue;
      counts.set(site.country, (counts.get(site.country) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([code, count]) => ({ code, count, label: countryLabel(code) }))
      .sort((a, b) => (a.code === 'US' ? -1 : b.code === 'US' ? 1 : a.label.localeCompare(b.label)));
  }, [allSites]);

  const activeCountry = useMemo(() => {
    if (!countries.length) return country;
    return countries.some(item => item.code === country) ? country : countries[0]!.code;
  }, [countries, country]);

  const activeCountryMeta = useMemo(
    () => countries.find(item => item.code === activeCountry) ?? null,
    [activeCountry, countries]
  );

  const searchResults = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed || !loaded) return null;
    return searchSites(allSites, allPlaces, trimmed, { lat: 0, lon: 0 }).flatMap(group => group.hits).filter(hit => !hit.place && hit.name).slice(0, PAGE_SIZE);
  }, [allPlaces, allSites, loaded, query]);

  const regionGroups = useMemo(() => {
    if (searchResults || !loaded) return [];
    const grouped = new Map<string, Site[]>();
    for (const site of allSites) {
      if (site.country !== activeCountry) continue;
      const key = site.regionEnglish || site.region || countryLabel(activeCountry);
      const list = grouped.get(key) ?? [];
      list.push(site);
      grouped.set(key, list);
    }
    return [...grouped.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([region, sites]) => ({
        region,
        sites: [...sites].sort((a, b) => (a.english || a.name).localeCompare(b.english || b.name))
      }));
  }, [activeCountry, allSites, loaded, searchResults]);

  const visibleGroups = useMemo(
    () => (selectedRegion ? regionGroups.filter(group => group.region === selectedRegion) : regionGroups),
    [regionGroups, selectedRegion]
  );

  const pageScope = `${activeCountry}\0${selectedRegion ?? ''}`;
  const [pageState, setPageState] = useState<{ readonly scope: string; readonly limit: number }>(() => ({
    scope: pageScope,
    limit: PAGE_SIZE
  }));
  const visibleLimit = pageState.scope === pageScope ? pageState.limit : PAGE_SIZE;

  useEffect(() => {
    setPageState(prev => (prev.scope === pageScope ? prev : { scope: pageScope, limit: PAGE_SIZE }));
  }, [pageScope]);

  const { pagedGroups, renderedCount, totalVisibleCount } = useMemo(() => {
    let total = 0;
    for (const group of visibleGroups) total += group.sites.length;
    const groups: { readonly region: string; readonly total: number; readonly sites: readonly Site[] }[] = [];
    let rendered = 0;
    for (const group of visibleGroups) {
      const room = visibleLimit - rendered;
      if (room <= 0) break;
      const sites = group.sites.length <= room ? group.sites : group.sites.slice(0, room);
      groups.push({ region: group.region, total: group.sites.length, sites });
      rendered += sites.length;
    }
    return { pagedGroups: groups, renderedCount: rendered, totalVisibleCount: total };
  }, [visibleGroups, visibleLimit]);

  const remainingCount = Math.max(0, totalVisibleCount - renderedCount);

  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    if (pending.scope !== pageScope || searchResults) {
      pendingFocusRef.current = null;
      return;
    }
    if (renderedCount > pending.index) {
      pendingFocusRef.current = null;
      const links = mainRef.current?.querySelectorAll<HTMLAnchorElement>('[data-directory-group] .launch-card-link');
      links?.[pending.index]?.focus({ preventScroll: true });
    }
  }, [pageScope, renderedCount, searchResults]);

  const onShowMore = () => {
    pendingFocusRef.current = { scope: pageScope, index: renderedCount };
    setPageState(prev => ({
      scope: pageScope,
      limit: (prev.scope === pageScope ? prev.limit : PAGE_SIZE) + PAGE_SIZE
    }));
  };

  const linkOpts = { theme, wgTheme, units } as const;
  const openLaunch = (event: MouseEvent, url: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(url);
  };

  const onCountryChange = (next: string) => {
    setCountry(next);
    setSelectedRegion(null);
    setQuery('');
  };

  const renderCard = (
    site: { readonly name: string; readonly english?: string; readonly lat: number; readonly lon: number; readonly altitude?: number; readonly region?: string; readonly regionEnglish?: string; readonly country?: string },
    showLocation: boolean
  ) => {
    const slug = slugIndex?.slugFor(site) ?? site;
    const href = launchPageUrl(slug, linkOpts);
    const mapHref = mapUrlForLaunch(site, { model: 'auto', reference: 'agl', theme, units });
    const title = site.english || site.name;
    const isSaved = savedKeySet.has(spotKey(site));
    const location = showLocation ? [site.regionEnglish || site.region, site.country].filter(Boolean).join(', ') : '';
    const alt = site.altitude ? formatElevation(site.altitude, units) : null;
    return (
      <article key={`${site.lat},${site.lon}`} class="launch-card">
        <a class="launch-card-link" href={href} onClick={event => openLaunch(event, href)}>
          <span class="launch-card-top">
            <span class="launch-card-name">{title}</span>
            {isSaved ? <Glyph id="star" width={12} height={12} class="launch-card-star" /> : null}
          </span>
          {alt || location ? (
            <span class="launch-card-meta">
              {alt ? (
                <span class="launch-card-alt">
                  <Glyph id="terrain" width={12} height={8} />
                  <span>{alt}</span>
                </span>
              ) : null}
              {location ? <span class="launch-card-loc">{location}</span> : null}
            </span>
          ) : null}
        </a>
        <a class="launch-card-map" href={mapHref} aria-label={`Map ${title}`} title="Open on map">
          <Glyph id="map" width={13} height={13} />
          <span>Map</span>
        </a>
      </article>
    );
  };

  const countrySummary = activeCountryMeta
    ? `${activeCountryMeta.count.toLocaleString()} ${activeCountryMeta.count === 1 ? 'launch' : 'launches'}${regionGroups.length > 1 ? ` · ${regionGroups.length} regions` : ''}`
    : null;

  return (
    <>
      <nav class="launch-sticky-bar glass" aria-label="Directory controls">
        <div class="launch-sticky-inner">
          <div class="launch-sticky-left">
            <Glyph id="launch" width={18} height={18} />
            <span class="launch-sticky-name">Launches</span>
            {allSites.length > 0 ? <span class="launches-count">{allSites.length.toLocaleString()}</span> : null}
          </div>

          <div class="launch-sticky-right">
            <DisplaySettingsPopover
              theme={theme}
              wgTheme={wgTheme}
              units={units}
              onThemeChange={onThemeChange}
              onWgThemeChange={onWgThemeChange}
              onUnitsChange={onUnitsChange}
            />
            <a class="launch-btn launch-map-btn" href={mapHomeHref(theme, units)} title="Open map">
              <Glyph id="map" width={15} height={15} />
              <span>Map</span>
            </a>
          </div>
        </div>
      </nav>

      <main ref={mainRef} class="launches-main">
        <section class="launches-hero">
          <div class="launches-hero-head">
            <div class="launches-hero-title">
              <h1 class="launches-h1">{searchResults ? 'Search launches' : activeCountryMeta?.label ?? 'Launches'}</h1>
              {!searchResults && countrySummary ? <span class="launches-hero-stat">{countrySummary}</span> : null}
            </div>
            <label class="launches-select-wrap">
              <span class="sr-only">Country</span>
              <select
                class="launches-select"
                aria-label="Country"
                value={activeCountry}
                disabled={!countries.length}
                onChange={event => onCountryChange((event.currentTarget as HTMLSelectElement).value)}
              >
                {countries.map(item => (
                  <option key={item.code} value={item.code}>{`${item.label} (${item.count})`}</option>
                ))}
              </select>
            </label>
          </div>

          <div class="launches-search-wrap">
            <Glyph id="search" width={16} height={16} />
            <input
              ref={searchInputRef}
              type="search"
              class="launches-search"
              aria-label="Search launches"
              aria-keyshortcuts="/"
              placeholder="Search launch, town or region"
              value={query}
              onInput={event => setQuery((event.currentTarget as HTMLInputElement).value)}
            />
            {query ? (
              <button
                type="button"
                class="launches-search-clear"
                aria-label="Clear search"
                onClick={() => { setQuery(''); searchInputRef.current?.focus(); }}
              >
                <Glyph id="close" width={10} height={10} />
              </button>
            ) : null}
          </div>

          {!searchResults && regionGroups.length > 1 ? (
            <div class="launches-region-bar" role="group" aria-label="Filter by region">
              <button
                type="button"
                class="launches-region-pill"
                aria-pressed={selectedRegion === null ? 'true' : 'false'}
                onClick={() => setSelectedRegion(null)}
              >
                <span>All</span>
              </button>
              {regionGroups.map(group => (
                <button
                  key={group.region}
                  type="button"
                  class="launches-region-pill"
                  aria-pressed={selectedRegion === group.region ? 'true' : 'false'}
                  onClick={() => setSelectedRegion(prev => (prev === group.region ? null : group.region))}
                >
                  <span>{group.region}</span>
                  <span class="launches-region-count">{group.sites.length}</span>
                </button>
              ))}
            </div>
          ) : null}
        </section>

        {savedPlaces.length > 0 && !searchResults ? (
          <section class="launches-group" aria-label="Saved places">
            <h2 class="launches-group-title">
              <span>Saved</span>
              <span class="launches-count">{savedPlaces.length}</span>
            </h2>
            <div class="launches-grid">
              {savedPlaces.map(place => {
                const enriched = loaded ? catalog.at(place) : null;
                return renderCard(enriched ?? place, true);
              })}
            </div>
          </section>
        ) : null}

        {failed ? (
          <div class="launches-error-row" role="alert">
            <span>Launch index failed to load</span>
            <button type="button" class="launch-chip" onClick={() => setLoadAttempt(n => n + 1)}>Retry</button>
          </div>
        ) : !loaded ? (
          <p class="launches-status" role="status">Loading launches…</p>
        ) : searchResults ? (
          <section class="launches-group" aria-label="Search results">
            <h2 class="launches-group-title">
              <span>Results</span>
              <span class="launches-count">{searchResults.length}</span>
            </h2>
            {searchResults.length === 0 ? (
              <p class="launches-status">No matching launches</p>
            ) : (
              <div class="launches-grid">
                {searchResults.map(site => renderCard(site, true))}
              </div>
            )}
          </section>
        ) : (
          <>
            {pagedGroups.map(group => (
              <section key={group.region} class="launches-group" data-directory-group="">
                <h2 class="launches-group-title">
                  <span>{group.region}</span>
                  <span class="launches-count">{group.total}</span>
                </h2>
                <div class="launches-grid">
                  {group.sites.map(site => renderCard(site, false))}
                </div>
              </section>
            ))}
            {remainingCount > 0 ? (
              <div class="launches-more-row">
                <button type="button" class="launch-chip launches-more-btn" onClick={onShowMore}>
                  <span>Show more</span>
                  <span class="launches-count">{`+${remainingCount.toLocaleString()}`}</span>
                </button>
              </div>
            ) : null}
          </>
        )}
      </main>
    </>
  );
}
