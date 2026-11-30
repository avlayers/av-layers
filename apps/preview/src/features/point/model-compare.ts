import {
  compareModelsAtPoint, comparisonSpread, formatAltitude, formatClimbRate, formatRunAge, formatZoneTime,
  type ApiClient, type GeoPoint, type ModelComparisonRow, type PinnedBuild, type UnitSystem
} from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';

interface ModelComparisonOptions {
  readonly api: Pick<ApiClient, 'catalog' | 'latest' | 'sample'>;
  readonly body: () => HTMLElement | null;
  /** A short live status line, announced instead of the whole table. */
  readonly status: () => HTMLElement | null;
  readonly point: () => GeoPoint | null;
  /** Valid time of the hour the map shows, or null without one. */
  readonly validTimeMs: () => number | null;
  /** Builds already pinned, reused instead of fetched. */
  readonly builds: () => readonly PinnedBuild[];
  readonly units: () => UnitSystem;
  readonly timeZone: () => string;
  /** The model the map shows; its row is plain text, since selecting it changes nothing. */
  readonly currentModel: () => ModelId | null;
  readonly selectModel: (model: ModelId) => void;
  readonly now?: () => number;
}

/** The open comparison table; a closed one has made, and keeps making, no request. */
export interface ModelComparison {
  /** Loads every model covering the point at the shown hour, cancelling any earlier load. */
  open(): void;
  /** Cancels unfinished loads and clears the table. */
  close(): void;
  /** Redraws the loaded rows, for example in new units. */
  refresh(): void;
}

const NO_VALUE = '—';
const kmText = (metres: number | null) => metres === null ? '' : metres >= 10_000 ? `${Math.round(metres / 1000)} km` : `${(metres / 1000).toFixed(1)} km`;
const STATE_TEXT: Record<Exclude<ModelComparisonRow['state'], 'ready'>, string> = {
  loading: 'Loading…', outside: 'Does not cover this point', unavailable: 'Unavailable', 'no-hour': 'No forecast for this hour'
};

/**
 * Compare models at one point: lift top, climb, LCL and boundary-layer wind for each model at the
 * hour the map shows, with each run's age, grid spacing and valid hour. A row with data switches
 * the map to that model. The spread between models is shown as a difference, not as confidence.
 */
export function createModelComparison(options: ModelComparisonOptions): ModelComparison {
  let controller: AbortController | null = null, last: { rows: readonly ModelComparisonRow[]; requestedMs: number } | null = null;
  const announce = (text: string) => { const node = options.status(); if (node && node.textContent !== text) node.textContent = text; };

  const cell = (tag: 'td' | 'th', text: string, className?: string) => {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  function render(rows: readonly ModelComparisonRow[], requestedMs: number): void {
    const body = options.body();
    if (!body) return;
    const units = options.units(), windUnits = windSpeedUnitLabel(units), zone = options.timeZone(), now = options.now?.() ?? Date.now();
    const table = document.createElement('table');
    table.className = 'model-compare-table';
    const head = document.createElement('tr');
    head.append(...['Model', 'Lift top', 'Climb', 'LCL', 'BL wind'].map(text => cell('th', text)));
    table.createTHead().append(head);
    const tbody = table.createTBody();
    const current = options.currentModel();
    for (const row of rows) {
      const tr = document.createElement('tr');
      tr.dataset.model = row.model; tr.dataset.state = row.state;
      const name = document.createElement('th');
      name.scope = 'row';
      const label = row.state === 'ready' && row.model !== current ? document.createElement('button') : document.createElement('span');
      label.className = 'model-compare-name';
      label.textContent = row.label;
      if (label instanceof HTMLButtonElement) {
        label.type = 'button';
        label.title = `Show ${row.label} on the map`;
        label.addEventListener('click', () => options.selectModel(row.model));
      }
      const detail = row.state === 'ready'
        ? [kmText(row.spacingM), formatRunAge(row.build.manifest.cycle, now), `valid ${formatZoneTime(Date.parse(row.frame.validTime), zone, 'stamp')}${Date.parse(row.frame.validTime) !== requestedMs ? ' (nearest hour)' : ''}`]
        : row.state === 'no-hour' ? [kmText(row.spacingM), formatRunAge(row.build.manifest.cycle, now)] : [kmText(row.spacingM)];
      const detailText = document.createElement('span');
      detailText.className = 'model-compare-detail';
      detailText.textContent = detail.filter(Boolean).join(' · ');
      name.append(label, detailText);
      tr.append(name);
      if (row.state === 'ready') {
        const { values } = row, speed = values.windSpeedMps === null ? null : displayedWindSpeed(values.windSpeedMps, units);
        tr.append(
          cell('td', values.noLift ? 'No usable lift' : `${formatAltitude(values.liftTopMslM, units)}${values.liftTopMslM === null ? '' : ' MSL'}`),
          cell('td', formatClimbRate(values.climbMps, units)),
          cell('td', `${formatAltitude(values.lclMslM, units)}${values.lclMslM === null ? '' : ' MSL'}`),
          cell('td', speed === null ? NO_VALUE : `${speed} ${windUnits}${values.windDirectionDeg === null ? '' : ` from ${Math.round(values.windDirectionDeg)}°`}`)
        );
      } else {
        const status = cell('td', STATE_TEXT[row.state], 'model-compare-status');
        status.colSpan = 4;
        tr.append(status);
      }
      tbody.append(tr);
    }
    const ready = rows.flatMap(row => row.state === 'ready' ? [row.values] : []);
    const liftSplit = ready.some(values => values.noLift) && ready.some(values => values.liftTopMslM !== null);
    const lift = comparisonSpread(rows, values => values.liftTopMslM), climb = comparisonSpread(rows, values => values.climbMps);
    const spread = [liftSplit ? 'some models have usable lift here and others none' : !lift ? null : `lift top ${formatAltitude(lift, units)}`, !climb ? null : `climb ${formatClimbRate(climb, units)}`].filter(Boolean);
    const note = document.createElement('p');
    note.className = 'model-compare-note';
    note.textContent = `${spread.length ? `Difference between models: ${spread.join(', ')}. ` : ''}Agreement between models is not a measure of forecast accuracy.`;
    body.replaceChildren(table, note);
    const loading = rows.filter(row => row.state === 'loading').length;
    body.setAttribute('aria-busy', String(loading > 0));
    announce(loading ? `Loading ${loading} model${loading === 1 ? '' : 's'}…` : `${ready.length} model${ready.length === 1 ? '' : 's'} with data at this point.`);
  }

  return {
    open() {
      controller?.abort(); last = null;
      const point = options.point(), validTimeMs = options.validTimeMs(), body = options.body();
      if (!point || validTimeMs === null || !body) {
        const message = document.createElement('p');
        message.textContent = 'Pick a point and an hour to compare models.';
        body?.replaceChildren(message); controller = null; last = null; return;
      }
      const current = controller = new AbortController();
      compareModelsAtPoint(options.api, {
        point, validTimeMs, signal: current.signal, builds: options.builds(), now: options.now,
        onRows: rows => { if (controller !== current) return; last = { rows, requestedMs: validTimeMs }; render(rows, validTimeMs); }
      }).catch(() => { /* Cancelled: a newer open or a close owns the table. */ });
    },
    close() {
      controller?.abort();
      controller = null; last = null;
      options.body()?.replaceChildren();
      announce('');
    },
    refresh() { if (last) render(last.rows, last.requestedMs); }
  };
}
