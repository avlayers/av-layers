import {
  COMPARE_DAY_HOURS, compareModelDays, formatAltitude, formatClimbRate, formatRunAge, isPeakHazard, runCycle, strongestClimb,
  type ApiClient, type GeoPoint, type ModelDayPeak, type ModelDaysRow, type PinnedBuild, type UnitSystem
} from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { compassPoint, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { formatShortDayLabel } from '@av/windgram';
import { CLIMB_DRAWN_MPS } from '../../layers/registry';
import { glyphElement } from '../../ui/glyphs';
import { hazardItems } from './hazard-items';

interface ModelComparisonOptions {
  readonly api: Pick<ApiClient, 'catalog' | 'latest' | 'sample'>;
  readonly point: () => GeoPoint | null;
  /** Builds already pinned, reused instead of fetched. */
  readonly builds: () => readonly PinnedBuild[];
  readonly units: () => UnitSystem;
  /** The model the map shows; its name is plain text, since selecting it changes nothing. */
  readonly currentModel: () => ModelId | null;
  readonly selectModel: (model: ModelId) => void;
  readonly now?: () => number;
}

/** The Models view of the point card; a closed one has made, and keeps making, no request. */
export interface ModelComparison {
  /**
   * Shows every model covering the point over `days` in `host`. Loads only when the point, the days
   * or the time zone changed, cancelling any earlier load; otherwise redraws what is loaded.
   */
  show(host: HTMLElement, days: readonly string[], timeZone: string): void;
  /** Cancels unfinished loads and forgets the rows. */
  close(): void;
  /** Redraws the loaded rows, for example in new units. */
  refresh(): void;
}

const NO_VALUE = '—';
const kmText = (metres: number | null) => metres === null ? '' : metres >= 10_000 ? `${Math.round(metres / 1000)} km` : `${(metres / 1000).toFixed(1)} km`;
const STATE_TEXT = { loading: 'Loading…', unavailable: 'Unavailable' } as const;
const pad = (hour: number) => String(hour).padStart(2, '0');

/**
 * Compare models at one point over the days the windgram shows: for each model and day, the
 * strongest climb in the flying hours with its hour, the highest top of lift and the
 * boundary-layer wind at that hour. The strongest climb of each day is marked. A model name with
 * data switches the map to that model. Models whose domain misses the point are listed in one line.
 */
export function createModelComparison(options: ModelComparisonOptions): ModelComparison {
  let controller: AbortController | null = null;
  let request: { key: string; days: readonly string[]; timeZone: string; atMs: number } | null = null;
  let rows: readonly ModelDaysRow[] = [];
  /** Redraws when the first shown run expires, so it stops counting. */
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let host: HTMLElement | null = null, status: HTMLElement | null = null, body: HTMLElement | null = null;
  // What the table last drew, so an unchanged redraw keeps focus on its buttons.
  let drawn = '', drawnRows: readonly ModelDaysRow[] | null = null;
  // Builds loaded for earlier days, reused until they expire so stepping days only samples.
  const loaded = new Map<ModelId, PinnedBuild>();

  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] => {
    const node = (host?.ownerDocument ?? document).createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  const peakCell = (peak: ModelDayPeak | null | undefined, best: number | null, units: UnitSystem, clock: Intl.DateTimeFormat) => {
    const td = element('td', undefined, 'model-compare-day');
    if (!peak) { td.textContent = NO_VALUE; td.title = 'Not in this run'; return td; }
    // A day with climb data but none above zero reads `–`, as the card and route do.
    const climb = element('span', peak.climbMps === null && peak.climbAt ? '–' : formatClimbRate(peak.climbMps, units), 'model-compare-climb');
    const hazard = isPeakHazard(peak);
    // Below the map's lowest drawn climb the table marks no strongest day either; hazards never win.
    if (peak.climbMps !== null && !hazard && best !== null && peak.climbMps >= best && best >= CLIMB_DRAWN_MPS) td.dataset.best = '';
    if (hazard && peak.assessment) {
      const items = hazardItems(peak.assessment);
      const words = items.map(item => item.word).join(' · ') || 'Hazard';
      const badge = element('span', undefined, 'model-compare-hazard');
      badge.dataset.hazard = '';
      badge.setAttribute('role', 'img');
      badge.setAttribute('aria-label', words);
      badge.title = words;
      const doc = host?.ownerDocument ?? document;
      badge.append(...items.map(item => glyphElement(doc, item.glyph, { width: 12, height: 12, 'stroke-width': 2.2 })));
      climb.append(' ', badge);
    }
    const at = peak.climbAt ? clock.format(new Date(peak.climbAt)) : null;
    const lines = [
      peak.noLift ? 'no usable lift' : peak.liftTopMslM === null ? null : `${peak.cloudBase ? 'base' : 'top'} ${formatAltitude(peak.liftTopMslM, units)}`,
      [at, peak.windSpeedMps === null ? null : `${peak.windDirectionDeg === null ? '' : `${compassPoint(peak.windDirectionDeg)} `}${displayedWindSpeed(peak.windSpeedMps, units)}\u00a0${windSpeedUnitLabel(units)}`]
        .filter(Boolean).join(' · ')
    ].filter(Boolean) as string[];
    td.append(climb, ...lines.map(line => element('span', line, 'model-compare-sub')));
    return td;
  };

  /** The rows with each run that expired by `now` shown as unavailable. */
  const live = (now: number): readonly ModelDaysRow[] => rows.map(row => row.state === 'ready' && !(row.build.expiresAtMs > now) ? { model: row.model, label: row.label, spacingM: row.spacingM, state: 'unavailable' } : row);

  /** Redraws at the earliest future expiry of a shown run. */
  function arm(now: number): void {
    clearTimeout(expiry);
    const next = Math.min(...rows.flatMap(row => row.state === 'ready' && row.build.expiresAtMs > now ? [row.build.expiresAtMs] : []));
    if (Number.isFinite(next)) expiry = setTimeout(() => { render(true); arm(options.now?.() ?? Date.now()); }, Math.min(next - now + 1000, 2 ** 31 - 1));
  }

  function render(force = false): void {
    if (!host || !status || !body || !request) return;
    if (host.firstChild !== status) host.replaceChildren(status, body);
    const units = options.units(), now = options.now?.() ?? Date.now(), current = options.currentModel(), { days, timeZone } = request;
    const signature = `${request.key}|${units}|${current}|${Math.floor(now / 60_000)}`;
    if (!force && drawnRows === rows && drawn === signature) return;
    drawn = signature; drawnRows = rows;
    // A run that expired while shown has no data to compare.
    const shown = live(now);
    const table = element('table', undefined, 'model-compare-table');
    const head = element('tr');
    head.append(element('th', 'Model'), ...days.map(day => element('th', formatShortDayLabel(day))));
    table.createTHead().append(head);
    const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    // The strongest climb is marked only where at least two models give one.
    const climbs = (day: string) => shown.filter(row => row.state === 'ready' && row.days[day]?.climbMps != null).length;
    const tbody = table.createTBody(), best = days.map(day => climbs(day) > 1 ? strongestClimb(shown, day) : null);
    for (const row of shown) {
      if (row.state === 'outside') continue;
      const tr = element('tr');
      tr.dataset.model = row.model; tr.dataset.state = row.state;
      const name = element('th');
      name.scope = 'row';
      const label = row.state === 'ready' && row.model !== current ? element('button', row.label, 'model-compare-name') : element('span', row.label, 'model-compare-name');
      if (label instanceof HTMLButtonElement) {
        label.type = 'button';
        label.title = `Show ${row.label} on the map`;
        label.addEventListener('click', () => options.selectModel(row.model));
      }
      const detail = [kmText(row.spacingM), row.state === 'ready' ? formatRunAge(runCycle(row.build.manifest), now) : ''].filter(Boolean).join(' · ');
      name.append(label, element('span', detail, 'model-compare-detail'));
      tr.append(name);
      if (row.state === 'ready') tr.append(...days.map((day, index) => peakCell(row.days[day], best[index] ?? null, units, clock)));
      else {
        const cell = element('td', STATE_TEXT[row.state], 'model-compare-status');
        cell.colSpan = days.length;
        tr.append(cell);
      }
      tbody.append(tr);
    }
    const note = element('p', undefined, 'model-compare-note');
    // The heights' word as the cells write it: top, base, or both.
    const heights = new Set(shown.flatMap(row => row.state === 'ready' ? days.flatMap(day => {
      const peak = row.days[day];
      return peak && !peak.noLift && peak.liftTopMslM !== null ? [peak.cloudBase ? 'base' : 'top'] : [];
    }) : []));
    note.textContent = `Peak climb ${pad(COMPARE_DAY_HOURS.first)}–${pad(COMPARE_DAY_HOURS.last)}h · ${heights.size === 1 ? [...heights][0] : 'top/base'} MSL`;
    body.replaceChildren(table, note);
    const loading = shown.filter(row => row.state === 'loading').length, ready = shown.filter(row => row.state === 'ready').length;
    body.setAttribute('aria-busy', String(loading > 0));
    const text = loading ? `Loading ${loading} model${loading === 1 ? '' : 's'}…` : `${ready} model${ready === 1 ? '' : 's'} with data at this point.`;
    if (status.textContent !== text) status.textContent = text;
  }

  return {
    show(target, days, timeZone) {
      if (host !== target) {
        host = target;
        status = element('p', undefined, 'sr-only');
        status.setAttribute('role', 'status');
        body = element('div', undefined, 'model-compare-body');
        host.replaceChildren(status, body);
        drawnRows = null;
      }
      const point = options.point();
      clearTimeout(expiry);
      if (!point || !days.length) {
        controller?.abort(); controller = null; request = null; rows = [];
        body!.replaceChildren(element('p', 'Pick a point', 'model-compare-note'));
        return;
      }
      const current = options.builds();
      const key = `${point.lat},${point.lon}|${days.join(',')}|${timeZone}|${current.map(build => build.manifest.buildId).join(',')}`;
      const now = options.now?.() ?? Date.now(), started = request?.key === key ? request.atMs : null;
      // The same view refetches only for a run that expired since it loaded; its live rows stay until replaced.
      const stale = started !== null && rows.some(row => row.state === 'ready' && row.build.expiresAtMs > started && !(row.build.expiresAtMs > now));
      if (started !== null && !stale) { arm(now); render(); return; }
      controller?.abort();
      const active = controller = new AbortController(), kept = stale ? live(now).filter(row => row.state === 'ready') : [];
      request = { key, days, timeZone, atMs: now }; rows = stale ? rows : [];
      for (const [model, build] of loaded) if (!(build.expiresAtMs > now)) loaded.delete(model);
      compareModelDays(options.api, {
        point, days, timeZone, signal: active.signal, pinned: current, builds: [...loaded.values()], now: options.now,
        onRows: next => {
          if (controller !== active) return;
          rows = next.map(row => row.state === 'loading' ? kept.find(old => old.model === row.model) ?? row : row);
          arm(options.now?.() ?? Date.now());
          for (const row of next) if (row.state === 'ready') loaded.set(row.model, row.build);
          render();
        }
      }).catch(() => { /* Cancelled: a newer request or a close owns the view. */ });
    },
    close() {
      clearTimeout(expiry);
      controller?.abort();
      controller = null; request = null; rows = [];
      host?.replaceChildren();
      host = status = body = null;
      drawn = ''; drawnRows = null;
    },
    refresh: () => render(true)
  };
}
