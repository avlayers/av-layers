import {
  comparisonInstant, compareModelDays, forcingLineage, formatAltitude, formatClimbRate, formatRunAge, hourSampleAt, isCleanPeak, isPeakHazard, runCycle, strongestClimb, strongestHourClimb, zoneClock,
  type ApiClient, type GeoPoint, type ModelDayPeak, type ModelDaysRow, type ModelHourSample, type PinnedBuild, type PointFrame, type UnitSystem
} from '@av/client';
import { solarPosition } from '@av/solar';
import type { ModelId } from '@av/contracts/publication';
import { compassPoint, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { formatShortDayLabel } from '@av/windgram';
import { CLIMB_DRAWN_MPS } from '../../layers/lift';
import { glyphElement } from '../../ui/glyphs';
import { hazardItems } from './hazard-items';

interface ModelComparisonOptions {
  readonly api: Pick<ApiClient, 'catalog' | 'latest' | 'sample'>;
  readonly point: () => GeoPoint | null;
  /** Builds already pinned, reused instead of fetched. */
  readonly builds: () => readonly PinnedBuild[];
  /** Committed point frames for the active model at `point`, reused for matching frames' headline values. */
  readonly committed?: () => { readonly build: PinnedBuild; readonly frames: readonly PointFrame[] } | null;
  readonly withdrawn?: ReadonlyMap<string, unknown>;
  readonly units: () => UnitSystem;
  /** The model the map shows; its name is plain text, since selecting it changes nothing. */
  readonly currentModel: () => ModelId | null;
  readonly selectModel: (model: ModelId) => void;
  /** UTC ISO valid time of the currently selected map hour, or null when unknown. */
  readonly selectedValidTime?: () => string | null;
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
type CompareMode = 'hour' | 'peak';

type VisibleRow = Exclude<ModelDaysRow, { readonly state: 'outside' }>;

/** Order visible rows with nested regional models placed directly beneath their forcing parent when present. */
function orderWithLineage(rows: readonly ModelDaysRow[]): VisibleRow[] {
  const visible = rows.filter((row): row is VisibleRow => row.state !== 'outside');
  const visibleIds = new Set(visible.map(row => row.model));
  const children = new Map<ModelId, VisibleRow[]>();
  for (const row of visible) {
    const parent = forcingLineage(row)?.parentModel;
    if (parent && visibleIds.has(parent)) {
      const list = children.get(parent) ?? [];
      list.push(row);
      children.set(parent, list);
    }
  }
  const ordered: VisibleRow[] = [];
  for (const row of visible) {
    const parent = forcingLineage(row)?.parentModel;
    if (parent && visibleIds.has(parent)) continue;
    ordered.push(row);
    const nested = children.get(row.model);
    if (nested) ordered.push(...nested);
  }
  return ordered;
}

/**
 * Compare models at one point over the days the windgram shows: either at the selected map hour
 * (exact UTC instant, leaving 3-hourly off-hours blank) or each day's strongest climb in the flying
 * hours. The strongest non-hazard climb of each column is marked. A model name with data switches
 * the map to that model. Nested WRF rows are grouped and annotated with their forcing parent.
 */
export function createModelComparison(options: ModelComparisonOptions): ModelComparison {
  let controller: AbortController | null = null;
  let request: { key: string; days: readonly string[]; timeZone: string; atMs: number } | null = null;
  let rows: readonly ModelDaysRow[] = [];
  /** User's explicit mode choice while open; defaults to Selected Hour when a clock is available. */
  let modeChoice: CompareMode | null = null;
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

  const sampleCell = (sample: (ModelDayPeak | ModelHourSample) | null | undefined, best: number | null, units: UnitSystem, clock: Intl.DateTimeFormat, showTime: boolean) => {
    const td = element('td', undefined, 'model-compare-day');
    if (!sample) { td.textContent = NO_VALUE; td.title = 'Not in this run'; return td; }
    if ('partial' in sample && sample.partial) {
      const count = `${sample.partial.received}/${sample.partial.expected}`;
      td.title = `${count} frames`;
      const frames = element('small', count, 'model-compare-sub');
      frames.setAttribute('aria-label', td.title);
      td.append(frames);
      td.dataset.partial = '';
    }
    const climbAt = 'climbAt' in sample ? sample.climbAt : null;
    // A day with climb data but none above zero reads `–`, as the card and route do.
    const climb = element('span', sample.climbMps === null && climbAt ? '–' : formatClimbRate(sample.climbMps, units), 'model-compare-climb');
    const hazard = isPeakHazard(sample);
    // Below the map's lowest drawn climb the table marks no strongest day either; only complete, non-hazard assessments win.
    if (sample.climbMps !== null && isCleanPeak(sample) && best !== null && sample.climbMps >= best && best >= CLIMB_DRAWN_MPS) td.dataset.best = '';
    if (hazard && sample.assessment) {
      const items = hazardItems(sample.assessment);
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
    const at = showTime && climbAt ? clock.format(new Date(climbAt)) : null;
    const lines = [
      sample.noLift ? 'no usable lift' : sample.liftTopMslM === null ? null : `${sample.cloudBase ? 'base' : 'top'} ${formatAltitude(sample.liftTopMslM, units)}`,
      [at, sample.windSpeedMps === null ? null : `${sample.windDirectionDeg === null ? '' : `${compassPoint(sample.windDirectionDeg)} `}${displayedWindSpeed(sample.windSpeedMps, units)}\u00a0${windSpeedUnitLabel(units)}`]
        .filter(Boolean).join(' · ')
    ].filter(Boolean) as string[];
    td.append(climb, ...lines.map(line => element('span', line, 'model-compare-sub')));
    return td;
  };

  const live = (now: number): readonly ModelDaysRow[] => rows.map(row => row.state === 'ready'
    && (!(row.build.expiresAtMs > now) || options.withdrawn?.has(row.build.manifest.buildId))
    ? { model: row.model, label: row.label, spacingM: row.spacingM, state: 'unavailable' } : row);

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
    const selectedIso = options.selectedValidTime?.() ?? null;
    const selectedMs = selectedIso ? Date.parse(selectedIso) : Number.NaN;
    const selectedClock = zoneClock(selectedMs, timeZone);
    const repeated = selectedClock && [-1, 1].some(direction => {
      const adjacent = zoneClock(selectedMs + direction * 3_600_000, timeZone);
      return adjacent?.day === selectedClock.day && adjacent.minute === selectedClock.minute;
    });
    const mode: CompareMode = selectedClock ? (modeChoice ?? 'hour') : 'peak';
    const signature = `${request.key}|${units}|${current}|${mode}|${selectedIso ?? ''}|${Math.floor(now / 60_000)}|${options.withdrawn?.size}`;
    if (!force && drawnRows === rows && drawn === signature) return;
    drawn = signature; drawnRows = rows;
    // A run that expired while shown has no data to compare.
    const shown = live(now), ordered = orderWithLineage(shown);
    const modes = element('div', undefined, 'model-compare-modes');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'Compare mode');
    const modeBtn = (target: CompareMode, text: string, disabled = false) => {
      const btn = element('button', text, 'model-compare-mode');
      btn.type = 'button';
      btn.dataset.mode = target;
      btn.setAttribute('aria-pressed', String(mode === target));
      btn.disabled = disabled;
      btn.addEventListener('click', () => {
        if (modeChoice === target && mode === target) return;
        modeChoice = target;
        render(true);
      });
      return btn;
    };
    modes.append(modeBtn('hour', 'Selected Hour', !selectedClock), modeBtn('peak', 'Daily Peak'));
    const table = element('table', undefined, 'model-compare-table');
    const head = element('tr');
    head.append(element('th', 'Peak net'), ...days.map(day => element('th', formatShortDayLabel(day))));
    table.createTHead().append(head);
    const clock = new Intl.DateTimeFormat('en-GB', { timeZone, ...(repeated ? { timeZoneName: 'shortOffset' } : {}), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const dayTargets = mode === 'hour' && selectedClock ? days.map(day => comparisonInstant(day, selectedMs, timeZone)) : [];
    const cellSample = (row: ModelDaysRow, day: string, index: number): ModelDayPeak | ModelHourSample | null =>
      row.state !== 'ready' ? null : mode === 'hour' ? hourSampleAt(row, dayTargets[index]!) : row.days[day] ?? null;
    // Mark the strongest climb only across independent families.
    const climbs = (day: string, index: number) => new Set(shown
      .filter(row => cellSample(row, day, index)?.climbMps != null)
      .map(row => forcingLineage(row)?.parentModel ?? row.model)).size;
    const tbody = table.createTBody();
    const best = days.map((day, index) => climbs(day, index) > 1
      ? (mode === 'hour' ? strongestHourClimb(shown, dayTargets[index]!) : strongestClimb(shown, day))
      : null);
    for (const row of ordered) {
      const tr = element('tr');
      tr.dataset.model = row.model; tr.dataset.state = row.state;
      const lineage = forcingLineage(row);
      if (lineage) tr.dataset.forcedBy = lineage.parentModel;
      const name = element('th');
      name.scope = 'row';
      const label = row.state === 'ready' && row.model !== current ? element('button', row.label, 'model-compare-name') : element('span', row.label, 'model-compare-name');
      if (label instanceof HTMLButtonElement) {
        label.type = 'button';
        label.title = `Switch to ${row.label}`;
        label.addEventListener('click', () => options.selectModel(row.model));
      }
      const detail = [kmText(row.spacingM), row.state === 'ready' ? formatRunAge(runCycle(row.build.manifest), now) : ''].filter(Boolean).join(' · ');
      name.append(label, element('span', detail, 'model-compare-detail'));
      if (lineage) name.append(element('span', lineage.label, 'model-compare-lineage'));
      tr.append(name);
      if (row.state === 'ready') tr.append(...days.map((day, index) => sampleCell(cellSample(row, day, index), best[index] ?? null, units, clock, mode === 'peak')));
      else {
        const cell = element('td', STATE_TEXT[row.state], 'model-compare-status');
        cell.colSpan = days.length;
        tr.append(cell);
      }
      tbody.append(tr);
    }
    const note = element('p', undefined, 'model-compare-note');
    // The heights' word as the cells write it: top, base, or both.
    const heights = new Set(ordered.flatMap(row => row.state === 'ready' ? days.flatMap((day, index) => {
      const sample = cellSample(row, day, index);
      return sample && !sample.noLift && sample.liftTopMslM !== null ? [sample.cloudBase ? 'base' : 'top'] : [];
    }) : []));
    const heightsWord = heights.size === 1 ? [...heights][0] : 'top/base';
    note.textContent = mode === 'hour'
      ? `${clock.format(new Date(selectedMs))} · BL mean wind · ${heightsWord} MSL`
      : `Peak net · Daylight · BL mean wind · ${heightsWord} MSL`;
    body.replaceChildren(modes, table, note);
    const loading = shown.filter(row => row.state === 'loading').length, ready = shown.filter(row => row.state === 'ready').length;
    body.setAttribute('aria-busy', String(loading > 0));
    const text = loading ? `Loading ${loading} model${loading === 1 ? '' : 's'}…` : `${ready} model${ready === 1 ? '' : 's'} with data at this point.`;
    if (status.textContent !== text) status.textContent = text;
  }

  const comparison: ModelComparison = {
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
      const selectedMs = Date.parse(options.selectedValidTime?.() ?? '');
      const extra = Number.isFinite(selectedMs) && days.some(day => {
        const ms = comparisonInstant(day, selectedMs, timeZone);
        return Number.isFinite(ms) && !solarPosition(point.lat, point.lon, ms).isDaylight;
      });
      const key = `${extra ? selectedMs : ''}|${point.lat},${point.lon}|${days.join(',')}|${timeZone}|${current.map(build => build.manifest.buildId).join(',')}`;
      const now = options.now?.() ?? Date.now(), started = request?.key === key ? request.atMs : null;
      // The same view refetches only for a run that expired since it loaded; its live rows stay until replaced.
      const stale = started !== null && rows.some(row => row.state === 'ready' && row.build.expiresAtMs > started && !(row.build.expiresAtMs > now));
      if (started !== null && !stale) { arm(now); render(); return; }
      controller?.abort();
      const active = controller = new AbortController(), kept = stale ? live(now).filter(row => row.state === 'ready') : [];
      request = { key, days, timeZone, atMs: now }; rows = stale ? rows : [];
      for (const [model, build] of loaded) if (!(build.expiresAtMs > now)) loaded.delete(model);
      compareModelDays(options.api, {
        point, days, timeZone, selectedMs, signal: active.signal, pinned: current, builds: [...loaded.values()], committed: options.committed?.() ?? null, now: options.now,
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
      controller = null; request = null; rows = []; modeChoice = null;
      host?.replaceChildren();
      host = status = body = null;
      drawn = ''; drawnRows = null;
    },
    refresh() {
      if (host && request) comparison.show(host, request.days, request.timeZone);
    }
  };
  return comparison;
}
