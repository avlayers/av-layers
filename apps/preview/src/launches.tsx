import './styles/index.css';
import './features/launches/launches.css';

import type { UnitSystem } from '@av/client';
import type { WindgramTheme } from '@av/windgram';
import { render, type ComponentType } from 'preact';
import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import { createDismissStack } from './app/dismiss-stack';
import { LaunchDirectory } from './features/launches/launch-directory';
import type { LaunchPageProps } from './features/launches/launch-page';
import { parseLaunchRoute, type LaunchRoute } from './features/launches/launch-route';
import { createSavedPlaces, type SavedPlace } from './features/sites/saved-places';
import { SiteCatalog } from './features/sites/site-catalog';
import { DEFAULT_THEME, parseMapTheme, themeOption, type MapTheme } from './themes/registry';
import { DEFAULT_CHART_THEME, parseChartTheme } from './themes/windgram';

const offlineFixture = import.meta.env.VITE_OFFLINE_FIXTURE === 'true';
const apiBaseUrl = import.meta.env.AV_API_BASE ?? 'http://localhost:8787';

const THEME_STORAGE_KEY = 'preview-theme';
const WG_THEME_STORAGE_KEY = 'preview-windgram-theme';
const UNITS_STORAGE_KEY = 'av.units';

function readStorage(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeStorage(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* storage blocked */ }
}

function defaultLocaleUnits(): UnitSystem {
  try {
    const region = new Intl.Locale(navigator.language).region;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return region === 'US' && /^America\/|^Pacific\/Honolulu$/.test(tz) ? 'imperial' : 'metric';
  } catch {
    return 'metric';
  }
}

function readRoute(): LaunchRoute {
  return parseLaunchRoute(window.location.pathname, window.location.search, offlineFixture);
}

const fetchJson = async (url: string): Promise<unknown> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

function LaunchesApp({ root }: { readonly root: HTMLElement }) {
  const [route, setRoute] = useState<LaunchRoute>(() => readRoute());
  const [theme, setThemeState] = useState<MapTheme>(() => route.theme ?? parseMapTheme(readStorage(THEME_STORAGE_KEY)) ?? DEFAULT_THEME);
  const [wgTheme, setWgThemeState] = useState<WindgramTheme>(() => route.wgTheme ?? parseChartTheme(readStorage(WG_THEME_STORAGE_KEY)) ?? DEFAULT_CHART_THEME);
  const [units, setUnitsState] = useState<UnitSystem>(() => {
    if (route.units) return route.units;
    const stored = readStorage(UNITS_STORAGE_KEY);
    return stored === 'metric' || stored === 'imperial' ? stored : defaultLocaleUnits();
  });

  const [LaunchPageComp, setLaunchPageComp] = useState<ComponentType<LaunchPageProps> | null>(null);
  const [chunkFailed, setChunkFailed] = useState(false);
  const [chunkAttempt, setChunkAttempt] = useState(0);
  const catalog = useMemo(() => new SiteCatalog(fetchJson), []);
  const savedPlaces = useMemo(() => createSavedPlaces(typeof localStorage === 'undefined' ? null : localStorage), []);

  // Unconditionally subscribe to savedPlaces signal so both LaunchPage and LaunchDirectory stay reactive
  const savedList = savedPlaces.list.value;
  useEffect(() => {
    catalog.setSaved(savedList);
  }, [catalog, savedList]);

  // Mount the shared popover dismiss stack (Escape returns focus to summary, outside press swallows click)
  useEffect(() => {
    const ac = new AbortController();
    const popovers = createDismissStack(document, ac.signal);
    document.addEventListener('pointerdown', event => { popovers.pressOutside(event.target); }, { signal: ac.signal });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && popovers.closeTop(event.target)) event.preventDefault();
    }, { signal: ac.signal });
    return () => ac.abort();
  }, []);

  // Start world catalog fetch in parallel with the lazy LaunchPage chunk on named slugs
  useEffect(() => {
    if (route.kind === 'launch' && !route.spot && !catalog.worldLoaded) {
      void catalog.loadWorld();
    }
  }, [catalog, route.kind, route.spot]);

  useEffect(() => {
    if (route.kind !== 'launch' || LaunchPageComp) return;
    let active = true;
    setChunkFailed(false);
    import('./features/launches/launch-page').then(
      mod => { if (active) setLaunchPageComp(() => mod.LaunchPage); },
      () => { if (active) setChunkFailed(true); }
    );
    return () => { active = false; };
  }, [LaunchPageComp, chunkAttempt, route.kind]);

  useEffect(() => {
    const dark = themeOption(theme).darkChrome;
    if (dark) root.setAttribute('data-chrome', 'dark');
    else root.removeAttribute('data-chrome');
  }, [root, theme]);

  useEffect(() => {
    root.setAttribute('data-wg-theme', wgTheme);
  }, [root, wgTheme]);

  useEffect(() => {
    const onPop = () => setRoute(readRoute());
    const onStorage = () => savedPlaces.reload();
    window.addEventListener('popstate', onPop);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('storage', onStorage);
    };
  }, [savedPlaces]);

  const setTheme = useCallback((next: MapTheme) => {
    setThemeState(next);
    writeStorage(THEME_STORAGE_KEY, next);
  }, []);

  const setWgTheme = useCallback((next: WindgramTheme) => {
    setWgThemeState(next);
    writeStorage(WG_THEME_STORAGE_KEY, next);
  }, []);

  const setUnits = useCallback((next: UnitSystem) => {
    setUnitsState(next);
    writeStorage(UNITS_STORAGE_KEY, next);
  }, []);

  const navigate = useCallback((url: string) => {
    window.history.pushState(null, '', url);
    setRoute(readRoute());
    window.scrollTo(0, 0);
  }, []);

  const toggleSaved = useCallback((place: SavedPlace) => {
    savedPlaces.toggle(place);
  }, [savedPlaces]);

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
    if (!LaunchPageComp) {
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
    return (
      <LaunchPageComp
        key={route.slug ?? ''}
        route={route}
        apiBaseUrl={apiBaseUrl}
        catalog={catalog}
        savedList={savedList}
        saved={isSaved}
        onToggleSaved={toggleSaved}
        theme={theme}
        wgTheme={wgTheme}
        units={units}
        onThemeChange={setTheme}
        onWgThemeChange={setWgTheme}
        onUnitsChange={setUnits}
        onNavigate={navigate}
      />
    );
  }

  return (
    <LaunchDirectory
      catalog={catalog}
      savedPlaces={savedList}
      initialCountry={route.country}
      initialQuery={route.query}
      theme={theme}
      wgTheme={wgTheme}
      units={units}
      onThemeChange={setTheme}
      onWgThemeChange={setWgTheme}
      onUnitsChange={setUnits}
      onNavigate={navigate}
    />
  );
}

const root = document.getElementById('app');
if (root) {
  root.classList.add('launches-shell');
  const initialRoute = readRoute();
  const initialTheme = initialRoute.theme ?? parseMapTheme(readStorage(THEME_STORAGE_KEY)) ?? DEFAULT_THEME;
  if (themeOption(initialTheme).darkChrome) root.setAttribute('data-chrome', 'dark');
  const initialWg = initialRoute.wgTheme ?? parseChartTheme(readStorage(WG_THEME_STORAGE_KEY)) ?? DEFAULT_CHART_THEME;
  root.setAttribute('data-wg-theme', initialWg);
  render(<LaunchesApp root={root} />, root);
}
