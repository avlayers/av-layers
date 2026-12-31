import './styles/index.css';
import './features/launches/launches.css';

import { browserTimeZone, setNumberLanguage, type UnitPreferences } from '@av/client';
import { installClientErrorReporter } from '@av/client/error-report';
import type { WindgramTheme } from '@av/windgram';
import { render, type ComponentType } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { createDismissStack } from './app/dismiss-stack';
import { LaunchDirectory, type DirectoryReturn } from './features/launches/launch-directory';
import type { LaunchPageProps } from './features/launches/launch-page';
import { launchDirectoryUrl, parseLaunchRoute, syncBrowserPath, type LaunchRoute } from './features/launches/launch-route';
import { hasPacks } from './features/packs/pack-flag';
import { createSavedPlaces } from './features/sites/saved-places';
import { LaunchCatalog } from './features/sites/launch-catalog';
import { reloadOnDeploy } from './platform/deploy-reload';
import { readStored, safeStorage, writeStored } from './platform/storage';
import { resolveUnits, toUnitPreferences, writeUnitPreferences, type LinkedUnits } from './platform/units';
import { THEME_STORAGE_KEY, DEFAULT_THEME, parseMapTheme, themeChrome, type MapTheme } from './themes/registry';
import { WG_THEME_STORAGE_KEY, DEFAULT_CHART_THEME, parseChartTheme } from './themes/windgram';

const offlineFixture = import.meta.env.VITE_OFFLINE_FIXTURE === 'true';
const apiBaseUrl = import.meta.env.AV_API_BASE ?? 'http://localhost:8787';
const errorReporter = offlineFixture
  ? null
  : installClientErrorReporter({ app: 'launches', apiBaseUrl });

function readRoute(): LaunchRoute {
  return parseLaunchRoute(window.location.pathname, window.location.search, offlineFixture);
}

function resolveRouteTheme(routeTheme: MapTheme | null): MapTheme {
  return routeTheme ?? parseMapTheme(readStored(THEME_STORAGE_KEY)) ?? DEFAULT_THEME;
}

function resolveRouteWgTheme(routeWgTheme: WindgramTheme | null): WindgramTheme {
  return routeWgTheme ?? parseChartTheme(readStored(WG_THEME_STORAGE_KEY)) ?? DEFAULT_CHART_THEME;
}

function resolveRouteUnits(routeUnits: LinkedUnits | null): UnitPreferences {
  const language = typeof navigator === 'object' ? navigator.language ?? '' : '';
  return resolveUnits(routeUnits, safeStorage(), language, browserTimeZone());
}

const SITE_FETCH_TIMEOUT_MS = 8_000;

const fetchJson = async (url: string): Promise<unknown> => {
  const res = await fetch(url, { signal: AbortSignal.timeout(SITE_FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

function LaunchesApp({ root }: { readonly root: HTMLElement }) {
  const [route, setRoute] = useState<LaunchRoute>(readRoute);
  const [theme, setThemeState] = useState<MapTheme>(() => resolveRouteTheme(route.theme));
  const [wgTheme, setWgThemeState] = useState<WindgramTheme>(() => resolveRouteWgTheme(route.wgTheme));
  const [units, setUnitsState] = useState<UnitPreferences>(() => resolveRouteUnits(route.units));

  const [launchPage, setLaunchPage] = useState<{
    readonly Page: ComponentType<LaunchPageProps>;
    readonly createFetch: typeof import('./features/launches/launch-page').createForecastFetch;
  } | null>(null);
  const [opening, setOpening] = useState<{ slug: string; lookup: ReturnType<LaunchCatalog['resolveSlug']> } | null>(null);
  const [chunkFailed, setChunkFailed] = useState(false);
  const [chunkAttempt, setChunkAttempt] = useState(0);
  const scheduler = useMemo(() => route.kind === 'launch' && launchPage ? launchPage.createFetch() : null, [launchPage, route.kind]);
  useEffect(() => () => scheduler?.dispose(), [scheduler]);
  const catalog = useMemo(() => new LaunchCatalog(fetchJson), []);
  const savedPlaces = useMemo(() => createSavedPlaces(safeStorage()), []);

  // Unconditionally subscribe to savedPlaces signal so both LaunchPage and LaunchDirectory stay reactive
  const savedList = savedPlaces.list.value;
  useEffect(() => {
    catalog.setSaved(savedList);
  }, [catalog, savedList]);

  // Mount the shared popover dismiss stack (Escape returns focus to summary, outside press swallows click)
  useEffect(() => {
    const ac = new AbortController();
    reloadOnDeploy(ac.signal, () => false);
    const popovers = createDismissStack(document, ac.signal);
    document.addEventListener('pointerdown', event => { popovers.pressOutside(event.target); }, { signal: ac.signal });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && popovers.closeTop(event.target)) event.preventDefault();
    }, { signal: ac.signal });
    return () => ac.abort();
  }, []);

  const slug = route.spot ? null : route.slug;
  useEffect(() => {
    setOpening(!launchPage && slug && navigator.onLine && !hasPacks() && !catalog.worldLoaded
      ? { slug, lookup: catalog.resolveSlug(slug) } : null);
  }, [launchPage, catalog, slug]);

  useEffect(() => {
    if (route.kind !== 'launch' || launchPage) return;
    let active = true;
    setChunkFailed(false);
    import('./features/launches/launch-page').then(
      mod => { if (active) setLaunchPage({ Page: mod.LaunchPage, createFetch: mod.createForecastFetch }); },
      error => {
        errorReporter?.report('chunk', error);
        if (active) setChunkFailed(true);
      }
    );
    return () => { active = false; };
  }, [launchPage, chunkAttempt, route.kind]);

  useLayoutEffect(() => {
    const dark = themeChrome(theme).darkChrome;
    if (dark) root.setAttribute('data-chrome', 'dark');
    else root.removeAttribute('data-chrome');
    root.setAttribute('data-wg-theme', wgTheme);
  }, [root, theme, wgTheme]);

  const listingId = useRef(0);
  const origin = useRef<{ listing: DirectoryReturn; directory?: string; page?: string | null } | null>(null);
  const rememberFilter = useCallback((query: string, privateName: string, scope: string) => {
    const entry = origin.current;
    if (entry && entry.listing.selection?.scope !== scope) entry.listing = { query, privateName };
  }, []);
  const rememberComparison = useCallback((directory: string, page: string | null) => {
    if (origin.current) Object.assign(origin.current, { directory, page });
  }, []);
  useEffect(() => {
    const onPop = () => {
      let next = readRoute();
      if (next.kind === 'directory') {
        if (window.history.state?.directoryId !== listingId.current) origin.current = null;
        if (origin.current?.directory) {
          const selection = parseLaunchRoute('/launches', new URL(origin.current.directory, window.location.href).search, offlineFixture);
          next = { ...selection, country: next.country, region: next.region, query: next.query };
          syncBrowserPath(launchDirectoryUrl(next));
        }
      } else if (window.history.state?.fromDirectory === listingId.current && origin.current?.page) {
        // Forward after a quick Back can still carry the hour before the last scrub.
        syncBrowserPath(origin.current.page);
        next = readRoute();
      }
      setRoute(next);
      setThemeState(resolveRouteTheme(next.theme));
      setWgThemeState(resolveRouteWgTheme(next.wgTheme));
      setUnitsState(resolveRouteUnits(next.units));
    };
    const onStorage = savedPlaces.reload;
    window.addEventListener('popstate', onPop);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('storage', onStorage);
    };
  }, [savedPlaces]);

  const setTheme = useCallback((next: MapTheme) => {
    setThemeState(next);
    writeStored(THEME_STORAGE_KEY, next);
  }, []);

  const setWgTheme = useCallback((next: WindgramTheme) => {
    setWgThemeState(next);
    writeStored(WG_THEME_STORAGE_KEY, next);
  }, []);

  const setUnits = useCallback((rawNext: UnitPreferences) => {
    const next = toUnitPreferences(rawNext);
    setUnitsState(next);
    setRoute(current => current.units ? { ...current, units: next } : current);
    writeUnitPreferences(safeStorage(), next);
  }, []);

  const navigate = useCallback((url: string, state?: unknown) => {
    // A visit script loaded by a named launch observes same-document navigation.
    if ((!url.startsWith('/launches/') || url.startsWith('/launches/@')) && document.querySelector('link[rel="canonical"]')) {
      return window.location.assign(url);
    }
    const { pathname, search } = new URL(url, window.location.href);
    const next = parseLaunchRoute(pathname, search, offlineFixture);
    // Return through history for the filters, carrying even a just-scrubbed hour.
    if (next.kind === 'directory' && window.history.state?.fromDirectory) {
      window.history.back();
      return;
    }
    if (next.kind === 'directory') origin.current = null;
    window.history.pushState(state ?? null, '', url);
    setRoute(next);
    window.scrollTo(0, 0);
  }, []);

  const navigateFromDirectory = useCallback((url: string, listing: DirectoryReturn) => {
    // Saved filters can share a URL. Only the entry number belongs in browser history.
    const directoryId = ++listingId.current;
    window.history.replaceState({ ...window.history.state, directoryId }, '');
    origin.current = { listing };
    navigate(url, { fromDirectory: directoryId });
  }, [navigate]);

  const isSaved = useCallback((point: { lat: number; lon: number }) => savedPlaces.at(point) !== null, [savedPlaces]);

  if (route.kind === 'launch') {
    if (chunkFailed) {
      return (
        <main class="launches-main">
          <section class="launch-missing">
            <h1>Launch failed to load</h1>
            <button type="button" class="launch-btn" onClick={() => setChunkAttempt(n => n + 1)}>Retry</button>
          </section>
        </main>
      );
    }
    if (!launchPage) {
      return (
        <>
          <nav class="launch-sticky-bar glass" aria-label="Launch controls">
            <div class="launch-sticky-inner">
              <div class="launch-sticky-left">
                <span class="launch-back">← Launches</span>
              </div>
            </div>
          </nav>
          <main class="launches-main"><p class="launches-status" role="status">Loading launch…</p></main>
        </>
      );
    }
    const LaunchPageComp = launchPage.Page;
    return (
      <LaunchPageComp
        key={route.slug ?? ''}
        route={route}
        lookup={opening?.slug === slug ? opening.lookup : null}
        apiBaseUrl={apiBaseUrl}
        fetchImpl={scheduler?.fetch}
        catalog={catalog}
        savedList={savedList}
        sessionOnly={savedPlaces.sessionOnly}
        saved={isSaved}
        onToggleSaved={savedPlaces.toggle}
        theme={theme}
        wgTheme={wgTheme}
        units={units}
        onThemeChange={setTheme}
        onWgThemeChange={setWgTheme}
        onUnitsChange={setUnits}
        onDirectoryChange={window.history.state?.fromDirectory === listingId.current ? rememberComparison : undefined}
        onNavigate={navigate}
      />
    );
  }

  return (
    <LaunchDirectory
      catalog={catalog}
      savedPlaces={savedList}
      sessionOnly={savedPlaces.sessionOnly}
      route={route}
      theme={theme}
      wgTheme={wgTheme}
      units={units}
      onThemeChange={setTheme}
      onWgThemeChange={setWgTheme}
      onUnitsChange={setUnits}
      resume={origin.current?.listing}
      onFilter={rememberFilter}
      onNavigate={navigateFromDirectory}
    />
  );
}

const root = document.getElementById('app');
if (root) {
  if (typeof navigator === 'object' && navigator.language) setNumberLanguage(navigator.language);
  root.classList.add('launches-shell');
  render(<LaunchesApp root={root} />, root);
}
