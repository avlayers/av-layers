import { AUTO_MODEL_ID, browserTimeZone } from '@av/client';
import { render } from 'preact';
import type { PreviewApp } from './app/create-preview-app';
import { startDiscovery } from './app/discovery-handoff';
import './features/install/capture';
import { createServices, initialModel, offlineFixture } from './app/services';
import { queryModel, queryRun } from './features/navigation/query-model';
import { bareOpen, readStoredView, safeStorage } from './features/navigation/stored-view';
import { ui2Enabled } from './ui2/flag';
import './styles/index.css';
import './ui/toast.css';
import './ui/switch.css';
import './app-layout.css';
import './features/controls/model-picker.css';
import './features/controls/field-row.css';
import './features/controls/right-rail.css';
import './features/sites/site-search.css';
import './features/location/location.css';
import './features/controls/dock.css';
import './features/controls/key.css';
import './features/point/point-card.css';
import './features/lift-map/reticle.css';

const root = document.getElementById('app');
if (!root) throw new Error('Missing element #app');

let activeApp: PreviewApp | null = null;

/** A start that failed (most often a chunk lost to a weak signal) says so with a way out; the cause goes to the console. */
function showError(error: unknown): void {
  console.error(error);
  const box = document.createElement('p'), reload = document.createElement('button');
  box.className = 'toast glass';
  box.dataset.tone = 'error';
  box.setAttribute('role', 'alert');
  reload.type = 'button';
  reload.textContent = 'Reload';
  reload.addEventListener('click', () => location.reload());
  box.append("Couldn't load", reload);
  root!.append(box);
}

// Discovery starts before the map bundle downloads; the forecast session consumes the handoff.
// Read before the app rewrites the URL.
if (import.meta.env.DEV && location.pathname === '/glide' && !location.search) {
  history.replaceState(null, '', '/glide?lat=45.8142&lon=6.204&z=11&site=45.8142,6.247&field=0&wind=0&wheight=500&clouds=0&rain=0&convlines=0&units=metric');
}
const params = new URLSearchParams(location.search);
// A route link opens the planner at start: its chunk downloads beside the app's.
const loadRoutePlanner = () => import('./features/route/route-planner').then(({ createRouteSession }) => ({ createRouteSession }));
let routePlanner = params.has('route') ? loadRoutePlanner() : null;
routePlanner?.catch(() => undefined);
try {
  const services = createServices();
  const model = initialModel(queryModel(params, offlineFixture));
  // A bare open under Auto asks for the model Auto showed at the stored view beside the catalog.
  const bare = bareOpen(params, offlineFixture), stored = bare ? readStoredView(safeStorage()) : null;
  const autoHint = model === AUTO_MODEL_ID ? stored?.auto ?? null : null;
  const handoff = startDiscovery(services, model, autoHint, queryRun(params));
  // A first visit's area comes beside the app's chunks, so it costs no wait and no bytes on later opens.
  // The redesigned shell (`?ui=2`) loads in place of the current one, with its Clock as the timeline.
  const ui2 = ui2Enabled(params);
  if (ui2) root.dataset.ui = '2';
  const [{ createPreviewApp }, App, firstVisit, timeline] = await Promise.all([import('./app/create-preview-app'),
    ui2 ? import('./ui2/app2').then(module => module.App2) : import('./app').then(module => module.App),
    bare && !stored && !offlineFixture ? import('./app/first-visit').then(module => module.firstVisitArea(browserTimeZone())).catch(() => null) : null,
    ui2 ? import('./ui2/clock').then(module => module.createTapeTimeline) : undefined]);
  const app = createPreviewApp({
    services, handoff, firstVisit, timeline,
    // The early import serves the first load only, so a failed one retries on the next press.
    routePlanner: () => { const early = routePlanner; routePlanner = null; return early ?? loadRoutePlanner(); }
  });
  activeApp = app;
  render(<App store={app.store} commands={app.commands} />, root);
  app.start(root);
  if (params.has('perf')) void import('./platform/perf-readout').then(({ installPerfReadout }) => installPerfReadout(root));
} catch (error) { showError(error); }

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    activeApp?.dispose();
    activeApp = null;
    render(null, root);
  });
}
