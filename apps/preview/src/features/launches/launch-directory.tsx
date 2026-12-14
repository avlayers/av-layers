import { formatAltitude, type GeoPoint, type UnitSystem } from '@av/client';
import type { WindgramTheme } from '@av/windgram';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { THEME_OPTIONS, type MapTheme } from '../../themes/registry';
import { CHART_THEMES } from '../../themes/windgram';
import { Glyph } from '../../ui/glyphs';
import type { SavedPlace } from '../sites/saved-places';
import type { Site, SiteCatalog } from '../sites/site-catalog';
import { searchSites } from '../sites/site-search';
import type { SiteSlugIndex } from '../sites/site-slug';
import { launchDirectoryUrl, launchPageUrl, mapUrlForLaunch } from './launch-route';

interface LaunchDirectoryProps {
  readonly catalog: SiteCatalog;
  readonly savedPlaces: readonly SavedPlace[];
  readonly saved: (point: GeoPoint) => boolean;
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

function countryLabel(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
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
  saved,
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
  const [country, setCountry] = useState(initialCountry ?? 'US');
  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = 'Launches · Windmark';
  }, []);

  useEffect(() => {
    if (catalog.worldLoaded) { setLoaded(true); return; }
    let active = true;
    catalog.loadWorld().then(() => {
      if (!active) return;
      if (catalog.worldLoaded) setLoaded(true);
      else setFailed(true);
    });
    return () => { active = false; };
  }, [catalog]);

  useEffect(() => {
    if (initialCountry) {
      setCountry(initialCountry);
      setSelectedRegion(null);
    }
  }, [initialCountry]);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  // Close open `<details>` popovers on Escape/outside click, and focus search on `/`
  useEffect(() => {
    const closeAll = (except?: Element | null) => {
      document.querySelectorAll<HTMLDetailsElement>('details.launch-pop[open]').forEach(el => {
        if (!except || !el.contains(except)) el.open = false;
      });
    };
    const onPointerDown = (event: PointerEvent) => closeAll(event.target as Element | null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { closeAll(); return; }
      if (event.key !== '/' || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const slugIndex: SiteSlugIndex | null = useMemo(() => (loaded ? catalog.slugIndex() : null), [catalog, loaded]);
  const allSites = useMemo(() => (loaded ? catalog.named() : []), [catalog, loaded]);
  const allPlaces = useMemo(() => (loaded ? catalog.places() : []), [catalog, loaded]);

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
    return searchSites(allSites, allPlaces, trimmed, { lat: 0, lon: 0 }).flatMap(group => group.hits).slice(0, 60);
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
    const nextUrl = launchDirectoryUrl({ country: next, theme, wgTheme, units });
    window.history.replaceState(null, '', nextUrl);
  };

  const renderCard = (
    site: { readonly name: string; readonly english?: string; readonly lat: number; readonly lon: number; readonly altitude?: number; readonly region?: string; readonly regionEnglish?: string; readonly country?: string },
    showLocation: boolean
  ) => {
    const slug = slugIndex?.slugFor(site) ?? site;
    const href = launchPageUrl(slug, linkOpts);
    const mapHref = mapUrlForLaunch(site, { model: 'auto', reference: 'agl', theme, units });
    const title = site.english || site.name;
    const isSaved = saved(site);
    const location = showLocation ? [site.regionEnglish || site.region, site.country].filter(Boolean).join(', ') : '';
    const alt = site.altitude ? formatAltitude(site.altitude, units) : null;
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
            <details class="launch-pop launch-display-pop pop">
              <summary class="launch-icon-btn" aria-label="Display settings" title="Display settings">
                <Glyph id="ellipsis" width={16} height={16} />
              </summary>
              <div class="launch-display-body pop-body">
                <div class="launch-display-row">
                  <span class="launch-display-label">Units</span>
                  <div class="launch-seg" role="group" aria-label="Units">
                    <button type="button" class="launch-seg-btn" aria-pressed={units === 'metric' ? 'true' : 'false'} onClick={() => onUnitsChange('metric')}>km</button>
                    <button type="button" class="launch-seg-btn" aria-pressed={units === 'imperial' ? 'true' : 'false'} onClick={() => onUnitsChange('imperial')}>mi</button>
                  </div>
                </div>
                <label class="launch-display-row">
                  <span class="launch-display-label">Theme</span>
                  <select class="launches-select" aria-label="Theme" value={theme} onChange={event => onThemeChange((event.currentTarget as HTMLSelectElement).value as MapTheme)}>
                    {THEME_OPTIONS.map(opt => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
                  </select>
                </label>
                <label class="launch-display-row">
                  <span class="launch-display-label">Charts</span>
                  <select class="launches-select" aria-label="Chart style" value={wgTheme} onChange={event => onWgThemeChange((event.currentTarget as HTMLSelectElement).value as WindgramTheme)}>
                    {CHART_THEMES.map(opt => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
                  </select>
                </label>
              </div>
            </details>
            <a class="launch-btn launch-map-btn" href={mapHomeHref(theme, units)} title="Open map">
              <Glyph id="map" width={15} height={15} />
              <span>Map</span>
            </a>
          </div>
        </div>
      </nav>

      <main class="launches-main">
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
          <p class="launches-status" role="alert">Launch index failed to load</p>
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
          visibleGroups.map(group => (
            <section key={group.region} class="launches-group">
              <h2 class="launches-group-title">
                <span>{group.region}</span>
                <span class="launches-count">{group.sites.length}</span>
              </h2>
              <div class="launches-grid">
                {group.sites.map(site => renderCard(site, false))}
              </div>
            </section>
          ))
        )}
      </main>
    </>
  );
}
