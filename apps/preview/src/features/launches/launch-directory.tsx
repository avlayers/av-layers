import { AUTO_MODEL_ID, formatAltitude, formatNumber, formatZoneTime, shortTimeZoneNameAt, type UnitSystem } from '@av/client';
import type { WindgramTheme } from '@av/windgram';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { MapTheme } from '../../themes/registry';
import { Glyph } from '../../ui/glyphs';
import { modelDisplayName } from '../navigation/query-model';
import { spotKey, UNSAVED_PLACES, type SavedPlace } from '../sites/saved-places';
import type { Site, SiteCatalog } from '../sites/site-catalog';
import { directorySites, fold, prepareSearch } from '../sites/site-search';
import { catalogSlugIndex, formatSpotSlug, type SiteSlugIndex } from '../sites/site-slug';
import { DisplaySettingsPopover } from './display-settings';
import { appendLaunchParams } from './launch-link';
import { launchDirectoryUrl, launchPageUrl, mapUrlForLaunch, syncBrowserPath, type LaunchRoute } from './launch-route';

export interface DirectoryReturn {
  readonly query: string;
  readonly privateName: string;
  readonly selection?: { scope: string; limit: number; row: string; scroll: number };
}

interface LaunchDirectoryProps {
  readonly catalog: SiteCatalog;
  readonly sessionOnly?: boolean;
  readonly savedPlaces: readonly SavedPlace[];
  readonly route: LaunchRoute;
  readonly theme: MapTheme;
  readonly wgTheme: WindgramTheme;
  readonly units: UnitSystem;
  readonly onThemeChange: (theme: MapTheme) => void;
  readonly onWgThemeChange: (theme: WindgramTheme) => void;
  readonly onUnitsChange: (units: UnitSystem) => void;
  readonly resume?: DirectoryReturn | null;
  readonly onFilter?: (query: string, privateName: string, scope: string) => void;
  readonly onNavigate: (url: string, origin: DirectoryReturn) => void;
}

const PAGE_SIZE = 60, SEARCH_PAGE_SIZE = 24;
// A pin may be named with symbols alone.
const savedKey = (text: string) => fold(text) || text.trim();

const REGION_NAMES = (() => {
  try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch { return null; }
})();

function countryLabel(code: string): string {
  try { return REGION_NAMES?.of(code) ?? code; } catch { return code; }
}

function mapHomeHref(route: LaunchRoute, theme: MapTheme): string {
  const params = new URLSearchParams();
  appendLaunchParams(params, { ...route, span: null, wgTheme: null });
  params.set('theme', theme);
  return `/?${params.toString()}`;
}

export function LaunchDirectory({
  catalog,
  savedPlaces,
  sessionOnly,
  route,
  theme,
  wgTheme,
  units,
  onThemeChange,
  onWgThemeChange,
  onUnitsChange,
  resume,
  onFilter,
  onNavigate
}: LaunchDirectoryProps) {
  const { country: initialCountry, region: initialRegion } = route;
  const initialQuery = resume?.query ?? route.query;
  const [loaded, setLoaded] = useState(catalog.worldLoaded);
  const [failed, setFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [country, setCountry] = useState(initialCountry ?? 'US');
  const [selectedRegion, setSelectedRegion] = useState<string | null>(initialRegion);
  const [query, setQuery] = useState(initialQuery);
  const [zones, setZones] = useState<typeof import('@av/client/timezone') | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const pendingFocusRef = useRef<{ readonly scope: string; readonly index: number } | null>(null);

  useEffect(() => {
    document.title = 'Launches · AV Layers';
  }, []);

  useEffect(() => {
    if (!route.validTime || zones) return;
    let active = true;
    void import('@av/client/timezone').then(module => { if (active) setZones(module); }, () => {});
    return () => { active = false; };
  }, [route.validTime, zones]);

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

  useLayoutEffect(() => {
    setCountry(initialCountry ?? 'US');
    setSelectedRegion(initialRegion);
  }, [initialCountry, initialRegion]);

  useLayoutEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  // Focus search on `/`
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== '/' || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const linkOpts = { ...route, model: route.model ?? AUTO_MODEL_ID, theme, wgTheme };
  const part = savedKey(query);
  const savedMatches = useMemo(() => part ? savedPlaces.filter(place => savedKey(place.name).includes(part)) : savedPlaces, [part, savedPlaces]);
  // Retain the whole private name after unstar. A typed prefix may also start a public search.
  const previous = useRef(resume?.privateName ?? '');
  const contains = (name: string) => part.includes(savedKey(name)) || query.includes(name);
  const prior = previous.current;
  const privateName = part && (savedMatches[0]?.name ?? savedPlaces.find(place => contains(place.name))?.name
    ?? (prior && (savedKey(prior).includes(part) || contains(prior)) ? prior : ''));
  useLayoutEffect(() => { previous.current = privateName; }, [privateName]);
  const directoryUrl = launchDirectoryUrl({ ...linkOpts, country, region: selectedRegion, query: privateName ? '' : query });
  useEffect(() => {
    const timer = window.setTimeout(() => syncBrowserPath(directoryUrl), 250);
    return () => window.clearTimeout(timer);
  }, [directoryUrl]);

  const savedKeySet = useMemo(() => new Set(savedPlaces.map(spotKey)), [savedPlaces]);
  const slugIndex: SiteSlugIndex | null = useMemo(() => (loaded ? catalogSlugIndex(catalog) : null), [catalog, loaded]);
  const allSites = useMemo(() => (loaded ? catalog.named() : []), [catalog, loaded]);
  const allPlaces = useMemo(() => (loaded ? catalog.places() : []), [catalog, loaded]);

  // Fold names after first paint to keep the work off the first keystroke.
  useEffect(() => {
    if (!loaded || !allSites.length) return;
    const warm = () => {
      prepareSearch(allSites, countryLabel);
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
    const local: Site[] = [], worldwide: Site[] = [];
    const saved = new Set(savedMatches.map(spotKey));
    for (const site of directorySites(allSites, allPlaces, trimmed, activeCountry, countryLabel)) {
      if (saved.size && saved.has(spotKey(site))) continue;
      (site.country === activeCountry ? local : worldwide).push(site);
    }
    return [
      { region: countryLabel(activeCountry), sites: local },
      { region: worldwide[0]?.name === '' ? 'Coordinates' : 'Worldwide', sites: worldwide }
    ].filter(group => group.sites.length);
  }, [activeCountry, allPlaces, allSites, loaded, query, savedMatches]);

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
    () => searchResults ?? (selectedRegion ? regionGroups.filter(group => group.region === selectedRegion) : regionGroups),
    [regionGroups, searchResults, selectedRegion]
  );

  const pageSize = query.trim() ? SEARCH_PAGE_SIZE : PAGE_SIZE;
  const pageScope = `${activeCountry}\0${selectedRegion ?? ''}\0${query.trim()}`;
  useLayoutEffect(() => { onFilter?.(query, privateName, pageScope); }, [onFilter, query, privateName, pageScope]);
  const selection = resume?.selection?.scope === pageScope ? resume.selection : undefined;
  const [pageState, setPageState] = useState({ scope: pageScope, limit: selection?.limit ?? pageSize });
  const visibleLimit = pageState.scope === pageScope ? pageState.limit : pageSize;

  useEffect(() => {
    setPageState(prev => prev.scope === pageScope ? prev : { scope: pageScope, limit: pageSize });
  }, [pageScope, pageSize]);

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
    if (pending.scope !== pageScope) {
      pendingFocusRef.current = null;
      return;
    }
    if (renderedCount > pending.index) {
      pendingFocusRef.current = null;
      const links = mainRef.current?.querySelectorAll<HTMLAnchorElement>('[data-directory-group] .launch-card-link');
      links?.[pending.index]?.focus({ preventScroll: true });
    }
  }, [pageScope, renderedCount]);

  const origin = useRef(selection);
  useLayoutEffect(() => {
    if (!origin.current || (!loaded && !failed)) return;
    const { row, scroll } = origin.current;
    origin.current = undefined;
    const link = mainRef.current?.querySelector<HTMLAnchorElement>(`[data-row="${row}"]`);
    if (!link) return;
    link.focus({ preventScroll: true });
    window.scrollTo(0, scroll);
  }, [failed, loaded]);

  const onShowMore = () => {
    pendingFocusRef.current = { scope: pageScope, index: renderedCount };
    setPageState({ scope: pageScope, limit: visibleLimit + pageSize });
  };

  const openLaunch = (event: MouseEvent, url: string, row: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    syncBrowserPath(directoryUrl);
    onNavigate(url, { query, privateName, selection: { scope: pageScope, limit: visibleLimit, row, scroll: window.scrollY } });
  };

  const onCountryChange = (next: string) => {
    setCountry(next);
    setSelectedRegion(null);
  };

  const validMs = route.validTime && Date.parse(route.validTime);
  const zone = (site?: Site) => site && zones ? zones.resolveSiteTimeZone(site.lat, site.lon).timeZone : 'UTC';
  const primaryZone = zone(pagedGroups[0]?.sites[0] ?? savedPlaces[0]);
  const stamp = (tz: string) => typeof validMs === 'number' && <time dateTime={route.validTime!}>
    {formatZoneTime(validMs, tz, 'local')} {shortTimeZoneNameAt(validMs, tz)}
  </time>;
  const renderCard = (site: Site, showLocation: boolean, savedName?: string) => {
    const row = (savedName ? 'saved-' : '') + spotKey(site);
    const slug = site.name ? slugIndex?.slugFor(site) ?? site : site;
    const href = launchPageUrl(slug, linkOpts);
    const mapHref = route.mapUnavailable ? undefined : mapUrlForLaunch(site, linkOpts);
    const title = site.english || site.name || formatSpotSlug(site);
    const isSaved = savedKeySet.has(spotKey(site));
    const location = showLocation ? [site.regionEnglish || site.region, site.country].filter(Boolean).join(', ') : '';
    const alt = site.altitude ? formatAltitude(site.altitude, units) : null;
    const local = route.validTime && zone(site);
    return (
      <article key={`${site.lat},${site.lon}`} class="launch-card">
        <a class="launch-card-link" href={href} data-row={row} onClick={event => openLaunch(event, href, row)}>
          <span class="launch-card-top">
            <span class="launch-card-name">{savedName && savedName !== title ? `${savedName} · ${title}` : title}</span>
            {isSaved ? <Glyph id="star" width={12} height={12} class="launch-card-star" /> : null}
          </span>
          {local && local !== primaryZone && <span class="launch-card-meta">{stamp(local)}</span>}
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
        <a class="launch-card-map" href={mapHref} aria-label={`Map ${title}`}
          aria-disabled={route.mapUnavailable || undefined} title={route.mapUnavailable ? 'Map unavailable' : 'Open on map'}>
          <Glyph id="map" width={13} height={13} />
          <span>Map</span>
        </a>
      </article>
    );
  };

  const countrySummary = activeCountryMeta
    ? `${formatNumber(activeCountryMeta.count)} ${activeCountryMeta.count === 1 ? 'launch' : 'launches'}${regionGroups.length > 1 ? ` · ${regionGroups.length} regions` : ''}`
    : null;

  return (
    <>
      <nav class="launch-sticky-bar glass" aria-label="Directory controls">
        <div class="launch-sticky-inner">
          <div class="launch-sticky-left">
            <Glyph id="launch" width={18} height={18} />
            <span class="launch-sticky-name">Launches</span>
            {allSites.length > 0 ? <span class="launches-count">{formatNumber(allSites.length)}</span> : null}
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
            <a class="launch-btn launch-map-btn" href={route.mapUnavailable ? undefined : mapHomeHref(route, theme)}
              aria-disabled={route.mapUnavailable || undefined} title={route.mapUnavailable ? 'Map unavailable' : 'Open map'}>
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

          {route.validTime && <div class="launch-meta" aria-label="Forecast time">
            <strong>{stamp(primaryZone)}</strong>
            <span>{modelDisplayName(linkOpts.model)}</span>
          </div>}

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

          {savedMatches.length > 0 ? (
            <section class="launches-group" aria-label="Saved places">
              <h2 class="launches-group-title">
                <span>{sessionOnly ? UNSAVED_PLACES : 'Saved'}</span>
                <span class="launches-count">{savedMatches.length}</span>
              </h2>
              <div class="launches-grid">
                {savedMatches.map(place => {
                  const enriched = loaded ? catalog.at(place) : null;
                  return renderCard(enriched ?? place, true, place.name);
                })}
              </div>
            </section>
          ) : null}

          {!searchResults && regionGroups.length > 1 ? (
            <select class="launches-select launches-region-bar" aria-label="Region" value={selectedRegion ?? ''}
              onChange={event => setSelectedRegion(event.currentTarget.value || null)}>
              <option value="">All regions</option>
              {regionGroups.map(({ region, sites }) => (
                <option key={region} value={region}>{`${region} (${sites.length})`}</option>
              ))}
            </select>
          ) : null}
        </section>

        {failed ? (
          <div class="launches-error-row" role="alert">
            <span>Launch index failed to load</span>
            <button type="button" class="launch-chip" onClick={() => setLoadAttempt(n => n + 1)}>Retry</button>
          </div>
        ) : !loaded ? (
          <p class="launches-status" role="status">Loading launches…</p>
        ) : searchResults && !searchResults.length && !savedMatches.length ? (
          <p class="launches-status">No matching launches</p>
        ) : (
          <>
            {pagedGroups.map(group => (
              <section key={group.region} class="launches-group" data-directory-group="">
                <h2 class="launches-group-title">
                  <span>{group.region}</span>
                  <span class="launches-count">{group.total}</span>
                </h2>
                <div class="launches-grid">
                  {group.sites.map(site => renderCard(site, !!searchResults))}
                </div>
              </section>
            ))}
            {remainingCount > 0 ? (
              <div class="launches-more-row">
                <button type="button" class="launch-chip launches-more-btn" onClick={onShowMore}>
                  <span>Show more</span>
                  <span class="launches-count">{`+${formatNumber(remainingCount)}`}</span>
                </button>
              </div>
            ) : null}
          </>
        )}
      </main>
    </>
  );
}
