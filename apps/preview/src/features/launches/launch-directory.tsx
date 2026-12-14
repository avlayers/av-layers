import { formatAltitude, type UnitSystem } from '@av/client';
import type { WindgramTheme } from '@av/windgram';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { MapTheme } from '../../themes/registry';
import { Glyph } from '../../ui/glyphs';
import type { Site, SiteCatalog } from '../sites/site-catalog';
import { searchSites } from '../sites/site-search';
import type { SiteSlugIndex } from '../sites/site-slug';
import type { SavedPlace } from '../sites/saved-places';
import { launchDirectoryUrl, launchPageUrl, mapUrlForLaunch } from './launch-route';

interface LaunchDirectoryProps {
  readonly catalog: SiteCatalog;
  readonly savedPlaces: readonly SavedPlace[];
  readonly initialCountry: string | null;
  readonly initialQuery: string;
  readonly theme: MapTheme;
  readonly wgTheme: WindgramTheme;
  readonly units: UnitSystem;
  readonly onNavigate: (url: string) => void;
}

function countryLabel(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

export function LaunchDirectory({
  catalog,
  savedPlaces,
  initialCountry,
  initialQuery,
  theme,
  wgTheme,
  units,
  onNavigate
}: LaunchDirectoryProps) {
  const [loaded, setLoaded] = useState(catalog.worldLoaded);
  const [failed, setFailed] = useState(false);
  const [country, setCountry] = useState(initialCountry ?? 'US');
  const [query, setQuery] = useState(initialQuery);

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
    if (initialCountry) setCountry(initialCountry);
  }, [initialCountry]);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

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
      const key = site.regionEnglish || site.region || site.country || 'Other';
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

  const linkOpts = { theme, wgTheme, units } as const;
  const openLaunch = (event: MouseEvent, url: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(url);
  };

  const onCountryChange = (next: string) => {
    setCountry(next);
    setQuery('');
    const nextUrl = launchDirectoryUrl({ country: next, theme, wgTheme, units });
    window.history.replaceState(null, '', nextUrl);
  };

  return (
    <main class="launches-main">
      <section class="launches-hero">
        <div class="launches-title-row">
          <h1 class="launches-h1">Launches</h1>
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

        <label class="launches-search-wrap">
          <Glyph id="search" width={16} height={16} />
          <span class="sr-only">Search launches</span>
          <input
            type="search"
            class="launches-search"
            placeholder="Search launch, town or region"
            value={query}
            onInput={event => setQuery((event.currentTarget as HTMLInputElement).value)}
          />
        </label>
      </section>

      {savedPlaces.length > 0 && !searchResults ? (
        <section class="launches-group" aria-label="Saved places">
          <h2 class="launches-group-title">
            <span>Saved</span>
            <span class="launches-count">{savedPlaces.length}</span>
          </h2>
          <div class="launches-grid">
            {savedPlaces.map(place => {
              const slug = slugIndex?.slugFor(place) ?? place;
              const href = launchPageUrl(slug, linkOpts);
              const mapHref = mapUrlForLaunch(place, { model: 'auto', reference: 'agl', theme, units });
              return (
                <article key={`${place.lat},${place.lon}`} class="launch-card">
                  <a class="launch-card-link" href={href} onClick={event => openLaunch(event, href)}>
                    <span class="launch-card-name">{place.name}</span>
                  </a>
                  <a class="launch-card-map" href={mapHref} aria-label={`Map ${place.name}`} title="Open on map">
                    <Glyph id="field" width={15} height={15} />
                  </a>
                </article>
              );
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
              {searchResults.map(site => {
                const slug = slugIndex?.slugFor(site) ?? site;
                const href = launchPageUrl(slug, linkOpts);
                const mapHref = mapUrlForLaunch(site, { model: 'auto', reference: 'agl', theme, units });
                const sub = [site.regionEnglish || site.region, site.country, site.altitude ? formatAltitude(site.altitude, units) : null].filter(Boolean).join(' · ');
                return (
                  <article key={`${site.lat},${site.lon}`} class="launch-card">
                    <a class="launch-card-link" href={href} onClick={event => openLaunch(event, href)}>
                      <span class="launch-card-name">{site.english || site.name}</span>
                      {sub ? <span class="launch-card-sub">{sub}</span> : null}
                    </a>
                    <a class="launch-card-map" href={mapHref} aria-label={`Map ${site.name}`} title="Open on map">
                      <Glyph id="field" width={15} height={15} />
                    </a>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        regionGroups.map(group => (
          <section key={group.region} class="launches-group">
            <h2 class="launches-group-title">
              <span>{group.region}</span>
              <span class="launches-count">{group.sites.length}</span>
            </h2>
            <div class="launches-grid">
              {group.sites.map(site => {
                const slug = slugIndex?.slugFor(site) ?? site;
                const href = launchPageUrl(slug, linkOpts);
                const mapHref = mapUrlForLaunch(site, { model: 'auto', reference: 'agl', theme, units });
                return (
                  <article key={`${site.lat},${site.lon}`} class="launch-card">
                    <a class="launch-card-link" href={href} onClick={event => openLaunch(event, href)}>
                      <span class="launch-card-name">{site.english || site.name}</span>
                      {site.altitude ? <span class="launch-card-sub">{formatAltitude(site.altitude, units)}</span> : null}
                    </a>
                    <a class="launch-card-map" href={mapHref} aria-label={`Map ${site.name}`} title="Open on map">
                      <Glyph id="field" width={15} height={15} />
                    </a>
                  </article>
                );
              })}
            </div>
          </section>
        ))
      )}
    </main>
  );
}
