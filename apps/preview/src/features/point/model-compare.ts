import {
  compareModelDays, formatAltitude, formatClimbRate, formatRunAge, modelHour, runCycle, strongestClimb,
  type ApiClient, type GeoPoint, type ModelDaysRow, type ModelHour, type PinnedBuild, type UnitSystem
} from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { compassPoint, displayedGustSpeed, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { formatShortDayLabel } from '@av/windgram';
import { h, render as draw } from 'preact';
import { CLIMB_DRAWN_MPS } from '../../layers/registry';
import { Verdict } from './point-card';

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
   * Shows every model covering the point at the selected hour `validAt`, and over `days`, in `host`. Loads only when the
   * point, the days, the time zone or the selected hour's day changed, cancelling any earlier load (a new day alone
   * samples that day and keeps the peaks); otherwise redraws what is loaded.
   */
  show(host: HTMLElement, days: readonly string[], timeZone: string, validAt?: string | null): void;
  /** Cancels unfinished loads and forgets the rows. */
  close(): void;
  /** Redraws the loaded rows, for example in new units. */
  refresh(): void;
}

type ReadyRow = Extract<ModelDaysRow, { state: 'ready' }>;

const NO_VALUE = '—';
const kmText = (metres: number | null) => metres === null ? '' : metres >= 10_000 ? `${Math.round(metres / 1000)} km` : `${(metres / 1000).toFixed(1)} km`;
const STATE_TEXT = { loading: 'Loading…', unavailable: 'Unavailable' } as const;
/** The hour view's column labels, with what each holds. */
const HOUR_COLUMNS = [['Stars', 'Stars and hazards, as on the card; CAPE not read'], ['Climb', 'Climb, over the top of lift or cloud base'],
  ['BL wind / G10m', 'Boundary-layer mean wind, over the 10 m gust'], ['Rain', 'Rain over the frame\'s interval']] as const;

/**
 * Compare models at one point. First at the selected hour: each model's stars and hazard glyphs (`assessHour`, as the
 * card shows them), climb and ceiling, layer-mean wind and gust, and rain, from the frame valid then or else the next
 * one within 2 h, with its offset. Then, a tap away, over the days the windgram shows: for each model and
 * day, the strongest climb outside hazard hours with its hour, the ceiling and the boundary-layer wind at that hour.
 * Both views mark the strongest climb, never on a hazard hour. A model name with data switches the map to that model.
 * Models whose domain misses the point are left out.
 */
export function createModelComparison(options: ModelComparisonOptions): ModelComparison {
  let controller: AbortController | null = null;
  let request: { key: string; days: readonly string[]; timeZone: string; day: string | null; atMs: number } | null = null;
  /** The selected hour, and whether the daily peaks show in its place. */
  let at: string | null = null, peaks = false;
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
  const button = (text: string, click: () => void, title = '', className = 'model-compare-name') => {
    const node = element('button', text, className);
    node.type = 'button';
    node.title = title;
    node.addEventListener('click', click);
    return node;
  };
  const clockNow = () => options.now?.() ?? Date.now();

  /** A cell: its value over muted lines, its words in the title. */
  const cell = (value: string, title: string, ...lines: (string | false | null | undefined)[]) => {
    const td = element('td', undefined, 'model-compare-day');
    td.title = title;
    td.append(element('span', value, 'model-compare-climb'), ...lines.flatMap(line => line ? [element('span', line, 'model-compare-sub')] : []));
    return td;
  };
  const missing = (title = 'Not in this run') => cell(NO_VALUE, title);
  /** A climb cell at `hour`: the climb (`–` where the model finds no lift), the ceiling, then `more`. */
  const climbCell = (hour: ModelHour | null | undefined, noLift: boolean, best: number | null, units: UnitSystem, more?: string | null) => {
    const card = hour?.card, climb = card?.climbMps ?? null;
    const td = cell(climb === null && noLift ? '–' : formatClimbRate(climb, units), '',
      !noLift && card?.liftMslM != null && `${card.cloudBase ? 'base' : 'top'} ${formatAltitude(card.liftMslM, units)}`, more);
    // Below the map's lowest drawn climb (above zero) the table marks no strongest climb either, so no climb never matches.
    if (best !== null && (hour?.flyableClimbMps ?? 0) >= best && best >= CLIMB_DRAWN_MPS) td.dataset.best = '';
    return td;
  };
  const windText = ({ speedMps, directionDeg }: ModelHour['wind'], units: UnitSystem) =>
    speedMps === null ? NO_VALUE : `${directionDeg === null ? '' : `${compassPoint(directionDeg)} `}${displayedWindSpeed(speedMps, units)}\u00a0${windSpeedUnitLabel(units)}`;
  /**
   * The row's cells at the selected hour: verdict, climb and ceiling, layer-mean wind over gust, rain. Without an hour,
   * whether the run has none within 2 h or it was not sampled.
   */
  const hourCells = (row: ReadyRow, best: number | null, units: UnitSystem, time: (iso: string) => string): HTMLElement[] => {
    const t = Date.parse(at!), hour = modelHour(row, at!);
    if (!hour) {
      const title = row.build.manifest.frames.some(frame => Date.parse(frame.validTime) - t >= 0 && Date.parse(frame.validTime) - t <= 7_200_000) ? 'Not sampled' : undefined;
      return [1, 2, 3, 4].map(() => missing(title));
    }
    const { frame, card } = hour, verdict = element('td'), rain = hour.rainMmPerHour, stars = card.stars;
    const spanH = Math.round((Date.parse(frame.intervalEnd) - Date.parse(frame.intervalStart)) / 3_600_000);
    draw(h(Verdict, { stars }), verdict);
    // Verdict draws stars from ½★: a 0★ hour (night too) and an unrated one show a muted figure, the hour's text in the title.
    if (stars?.status !== 'hazard' && !((stars?.stars ?? 0) >= 0.5)) verdict.prepend(element('span', stars?.stars === 0 ? '0★' : NO_VALUE, 'model-compare-status'));
    verdict.title = stars?.text ?? 'Stars unavailable';
    const offsetH = (Date.parse(frame.validTime) - t) / 3_600_000;
    if (offsetH) verdict.append(element('span', `${time(frame.validTime)}, +${offsetH} h`, 'model-compare-sub'));
    return [
      verdict,
      // Only rows at the exact hour rank for the strongest climb.
      climbCell(hour, card.noLift, offsetH ? null : best, units),
      cell(windText(hour.wind, units), `Layer mean wind · Gust ${hour.gustMax ? `${spanH} h max` : 'instant'}`, card.gustMps !== null && `G ${displayedGustSpeed(card.gustMps, units)}`),
      cell(rain === null ? NO_VALUE : `${rain.toFixed(1)}\u00a0mm/h`, `Rain ${time(frame.intervalStart)}–${time(frame.intervalEnd)}`, spanH > 1 && `${spanH} h`)
    ];
  };

  /** The rows with each run that expired by `now` shown as unavailable. */
  const live = (now: number): readonly ModelDaysRow[] => rows.map(row => row.state === 'ready' && !(row.build.expiresAtMs > now) ? { model: row.model, label: row.label, spacingM: row.spacingM, state: 'unavailable' } : row);

  /** Redraws at the earliest future expiry of a shown run. */
  function arm(now: number): void {
    clearTimeout(expiry);
    const next = Math.min(...rows.flatMap(row => row.state === 'ready' && row.build.expiresAtMs > now ? [row.build.expiresAtMs] : []));
    if (Number.isFinite(next)) expiry = setTimeout(() => { render(true); arm(clockNow()); }, Math.min(next - now + 1000, 2 ** 31 - 1));
  }

  function render(force = false): void {
    if (!host || !status || !body || !request) return;
    if (host.firstChild !== status) host.replaceChildren(status, body);
    const units = options.units(), now = clockNow(), current = options.currentModel(), { days, timeZone } = request;
    const signature = `${request.key}|${at}|${peaks}|${units}|${current}|${Math.floor(now / 60_000)}`;
    if (!force && drawnRows === rows && drawn === signature) return;
    drawn = signature; drawnRows = rows;
    // A run that expired while shown has no data to compare.
    const shown = live(now);
    const table = element('table', undefined, 'model-compare-table');
    const head = element('tr'), clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), time = (iso: string) => clock.format(new Date(iso));
    const byHour = !peaks && at !== null, first = element('th');
    // The first header toggles between the selected hour and the daily peaks (09:00–18:00).
    const view = (text: string, shows: boolean) => {
      const node = button(text, () => { peaks = !shows; render(true); }, '', 'model-compare-view');
      node.ariaPressed = String(byHour === shows);
      return node;
    };
    first.append(...at === null ? ['Model'] : [view(time(at), true), view('Peaks', false)]);
    head.append(first, ...byHour ? HOUR_COLUMNS.map(([text, title]) => Object.assign(element('th', text), { title })) : days.map(day => element('th', formatShortDayLabel(day))));
    table.createTHead().append(head);
    const ready = shown.flatMap(row => row.state === 'ready' ? [row] : []);
    // Hazard hours never hold the strongest climb.
    // A row still sampling the selected hour's day shows as loading in the hour view.
    const waiting = (row: ModelDaysRow) => row.state === 'loading' || byHour && row.state === 'ready' && row.day !== request!.day;
    // Only rows at the exact hour rank, so a later frame's afternoon climb never wins.
    const best = byHour ? [strongestClimb(ready.map(row => {
      const hour = modelHour(row, at!);
      return hour && Date.parse(hour.frame.validTime) === Date.parse(at!) ? hour.flyableClimbMps : null;
    }))] : days.map(day => strongestClimb(ready.map(row => row.days[day]?.hour?.flyableClimbMps)));
    const tbody = table.createTBody(), columns = byHour ? 4 : days.length;
    for (const row of shown) {
      if (row.state === 'outside') continue;
      const tr = element('tr');
      tr.dataset.model = row.model; tr.dataset.state = row.state;
      const name = element('th');
      name.scope = 'row';
      const label = row.state === 'ready' && row.model !== current ? button(row.label, () => options.selectModel(row.model), `Show ${row.label} on the map`) : element('span', row.label, 'model-compare-name');
      const detail = [kmText(row.spacingM), row.state === 'ready' ? formatRunAge(runCycle(row.build.manifest), now) : ''].filter(Boolean).join(' · ');
      name.append(label, element('span', detail, 'model-compare-detail'));
      tr.append(name);
      if (row.state === 'ready' && !waiting(row)) tr.append(...byHour ? hourCells(row, best[0]!, units, time) : days.map((day, index) => {
        const peak = row.days[day], hour = peak?.hour;
        return peak ? climbCell(hour, peak.noLift, best[index]!, units, hour && `${time(hour.frame.validTime)}${hour.wind.speedMps === null ? '' : ` · ${windText(hour.wind, units)}`}`) : missing();
      }));
      else {
        const cell = element('td', STATE_TEXT[row.state === 'unavailable' ? 'unavailable' : 'loading'], 'model-compare-status');
        cell.colSpan = columns;
        tr.append(cell);
      }
      tbody.append(tr);
    }
    body.replaceChildren(table);
    const loading = shown.filter(waiting).length;
    body.setAttribute('aria-busy', String(loading > 0));
    const text = loading ? 'Loading…' : `Models ${ready.length}`;
    if (status.textContent !== text) status.textContent = text;
  }

  return {
    show(target, days, timeZone, validAt = null) {
      at = validAt;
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
        body!.replaceChildren();
        return;
      }
      const current = options.builds();
      const key = `${point.lat},${point.lon}|${days.join(',')}|${timeZone}|${current.map(build => build.manifest.buildId).join(',')}`;
      const day = validAt && new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(validAt));
      const now = clockNow(), started = request?.key === key ? request.atMs : null;
      // The same view refetches only for a run that expired since it loaded, or a new day of the selected hour; its live
      // rows stay until replaced, and keep their peaks on the same build.
      const stale = started !== null && rows.some(row => row.state === 'ready' && row.build.expiresAtMs > started && !(row.build.expiresAtMs > now));
      if (started !== null && !stale && request!.day === day) { arm(now); render(); return; }
      controller?.abort();
      const active = controller = new AbortController(), kept = started !== null ? live(now).filter(row => row.state === 'ready') : [];
      request = { key, days, timeZone, day, atMs: now }; rows = started !== null ? rows : [];
      for (const [model, build] of loaded) if (!(build.expiresAtMs > now)) loaded.delete(model);
      compareModelDays(options.api, {
        point, days, timeZone, day, earlier: kept, signal: active.signal, pinned: current, builds: [...loaded.values()], now: options.now,
        onRows: next => {
          if (controller !== active) return;
          rows = next.map(row => row.state === 'loading' ? kept.find(old => old.model === row.model) ?? row : row);
          arm(clockNow());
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
