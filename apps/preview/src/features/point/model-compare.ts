import { HOUR_MS, MINUTE_MS } from '@av/contracts/time';
import {
  buildGustHazardKmh, circularSpreadDeg, comparisonInstant, compareModelDays, compensatedGustKmh, forcingLineage, formatAltitude, formatClimbRate, formatRunAge, gustWindowHours, hourSampleAt, isCleanPeak, isPeakHazard, runCycle, SPLIT, strongestClimb, strongestHourClimb, unitsKey, zoneClock,
  type ApiClient, type DisplayUnits, type GeoPoint, type ModelDayPeak, type ModelDaysRow, type ModelHourSample, type PinnedBuild
} from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { compassPoint, displayedGustSpeed, displayedWindSpeed, KPH_PER_MPS, windSpeedUnitLabel } from '@av/contracts/units';
import { formatShortDayLabel } from '@av/windgram';
import { CLIMB_DRAWN_MPS } from '../../layers/lift';
import { glyphElement } from '../../ui/glyphs';
import { cautionItems, hazardItems } from './hazard-items';

interface ModelComparisonOptions {
  readonly api: Pick<ApiClient, 'catalog' | 'latest' | 'sample' | 'rollbacks'>;
  readonly point: () => GeoPoint | null;
  /** Builds already pinned, reused instead of fetched. */
  readonly builds: () => readonly PinnedBuild[];
  readonly units: () => DisplayUnits;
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
const starText = (stars: number): string => String(stars).replace(/^0(?=\.)/, '').replace('.5', '½');
const kmText = (metres: number | null) => metres === null ? '' : metres >= 10_000 ? `${Math.round(metres / 1000)} km` : `${(metres / 1000).toFixed(1)} km`;
const STATE_TEXT = { loading: 'Loading…', unavailable: 'Unavailable' } as const;
/** A night hour is read once the scrub has rested this long, as the launch page's address bar waits. */
const REST_MS = 300;
type CompareMode = 'hour' | 'peak';

type VisibleRow = Exclude<ModelDaysRow, { readonly state: 'outside' }>;
type ReadyRow = Extract<ModelDaysRow, { readonly state: 'ready' }>;
type CompareSample = ModelDayPeak | ModelHourSample;
const family = (row: ModelDaysRow) => forcingLineage(row)?.parentModel ?? row.model;

interface DisagreementSummary {
  readonly severity: 'hazard' | 'split' | 'info';
  readonly badge: string;
  readonly meta: string;
  readonly spreads: readonly string[];
}

/**
 * Cross-model disagreement summary for the focus column: deduplicates independent forcing
 * families while computing physical spreads across every sampled ready row so nested high-res
 * hazards are never masked. Returns null when models agree cleanly.
 */
function computeDisagreement(
  ordered: readonly VisibleRow[],
  samples: readonly { readonly row: ReadyRow; readonly sample: CompareSample }[],
  mode: CompareMode,
  units: DisplayUnits
): DisagreementSummary | null {
  if (!samples.length) return null;
  const families = new Set(samples.map(({ row }) => family(row))).size;
  const familyText = `${families} ${families === 1 ? 'family' : 'families'}`;

  const hasHazard = samples.some(({ sample }) => isPeakHazard(sample));
  const ratedStars = samples.flatMap(({ sample }) => !isPeakHazard(sample) && sample.assessment?.stars != null ? [sample.assessment.stars] : []);
  const hazardSplit = hasHazard && ratedStars.length > 0;
  const ratingRange = hazardSplit
    ? `${starText(Math.max(...ratedStars))}★–Haz`
    : !hasHazard && ratedStars.length >= 2 && Math.max(...ratedStars) - Math.min(...ratedStars) >= SPLIT.stars
      ? `${starText(Math.min(...ratedStars))}–${starText(Math.max(...ratedStars))}★`
      : null;

  const spreads: string[] = [];

  let minGust = Infinity, maxGust = -Infinity, minComp = Infinity, maxComp = -Infinity, gustCount = 0;
  let gustBelowHazard = false, gustAtHazard = false;
  for (const { row, sample } of samples) {
    if (sample.assessment?.gust.state !== 'value') continue;
    const raw = sample.assessment.gust.kmh, at = 'validTime' in sample ? sample.validTime : sample.climbAt;
    const frame = at ? row.build.manifest.frames?.find(f => f.validTime === at || Date.parse(f.validTime) === Date.parse(at)) : null;
    const comp = compensatedGustKmh(raw, frame && gustWindowHours(row.build, frame));
    const limit = buildGustHazardKmh(row.build);
    if (sample.assessment.hazards.some(h => h.id === 'gusts') || raw >= limit) gustAtHazard = true;
    else gustBelowHazard = true;
    minGust = Math.min(minGust, raw); maxGust = Math.max(maxGust, raw);
    minComp = Math.min(minComp, comp); maxComp = Math.max(maxComp, comp);
    gustCount++;
  }
  const gustSplit = gustCount >= 2
    && (maxComp - minComp >= SPLIT.gustKmh || (gustBelowHazard && gustAtHazard));
  if (gustSplit) {
    const lo = displayedGustSpeed(minGust / KPH_PER_MPS, units), hi = displayedGustSpeed(maxGust / KPH_PER_MPS, units);
    if (lo !== null && hi !== null) spreads.push(`Gusts ${lo === hi ? lo : `${lo}–${hi}`} ${windSpeedUnitLabel(units)}`);
  }

  const dirs = samples.flatMap(({ sample }) =>
    sample.windSpeedMps !== null && sample.windDirectionDeg !== null && sample.windSpeedMps * KPH_PER_MPS >= SPLIT.calmWindKmh
      ? [((sample.windDirectionDeg % 360) + 360) % 360]
      : []
  );
  const dirSpreadDeg = circularSpreadDeg(dirs);
  const dirSplit = dirSpreadDeg !== null && dirSpreadDeg >= SPLIT.directionDeg;
  if (dirSplit) spreads.push(`Dir Δ${dirSpreadDeg}°`);

  const tops = samples.flatMap(({ sample }) => !sample.noLift && sample.liftTopMslM !== null ? [sample.liftTopMslM] : []);
  const hasNoLift = samples.some(({ sample }) => sample.noLift);
  const liftSplit = hasNoLift && tops.length > 0;
  const minTopM = tops.length >= 2 ? Math.min(...tops) : null;
  const topSplit = !liftSplit && minTopM !== null && Math.max(...tops) - minTopM >= SPLIT.liftTopM;
  if (liftSplit) spreads.push('No lift');
  else if (topSplit) spreads.push(`Min top ${formatAltitude(minTopM!, units)}`);

  const readyCount = ordered.filter(row => row.state === 'ready').length;
  const incompleteHour = mode === 'hour' && readyCount > 0 && samples.length < readyCount;
  const coverageText = incompleteHour ? `${samples.length}/${readyCount} exact` : null;
  const partialWindChecks = samples.some(({ sample }) => sample.assessment?.windChecks === 'unknown');

  const hasSplit = hazardSplit || ratingRange !== null || gustSplit || dirSplit || liftSplit || topSplit;
  if (!hasSplit && !incompleteHour && !partialWindChecks) return null;

  if (hasSplit) {
    if (coverageText) spreads.push(coverageText);
    if (partialWindChecks) spreads.push('Partial wind checks');
    return {
      severity: hazardSplit ? 'hazard' : 'split',
      badge: hazardSplit ? 'Hazard split' : 'Split',
      meta: [ratingRange, familyText].filter(Boolean).join(' · '),
      spreads
    };
  }

  return {
    severity: 'info',
    badge: partialWindChecks ? 'Partial wind checks' : coverageText!,
    meta: familyText,
    spreads: partialWindChecks && coverageText ? [coverageText] : []
  };
}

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
  const { rollbacks } = options.api;
  let stopWithdrawals: (() => void) | undefined;
  let controller: AbortController | null = null;
  // The read of a selected night hour the rows lack, after the scrub rests.
  let night: { readonly timer: ReturnType<typeof setTimeout>; readonly controller: AbortController } | null = null;
  let request: { key: string; days: readonly string[]; timeZone: string; atMs: number } | null = null;
  let rows: readonly ModelDaysRow[] = [];
  /** User's explicit mode choice while open; defaults to Selected Hour when a clock is available. */
  let modeChoice: CompareMode | null = null;
  let disclosureOpen = false;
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

  const sampleCell = (sample: (ModelDayPeak | ModelHourSample) | null | undefined, best: number | null, units: DisplayUnits, clock: Intl.DateTimeFormat, showTime: boolean, pending: boolean) => {
    const td = element('td', undefined, 'model-compare-day');
    if (!sample) { td.textContent = pending ? '…' : NO_VALUE; td.title = pending ? 'Loading' : 'Not in this run'; return td; }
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
    // Below the map's lowest drawn climb the table marks no strongest day either; only complete, non-hazard assessments win.
    if (sample.climbMps !== null && isCleanPeak(sample) && best !== null && sample.climbMps >= best && best >= CLIMB_DRAWN_MPS) td.dataset.best = '';
    const at = showTime && climbAt ? clock.format(new Date(climbAt)) : null;
    const lines = [
      sample.noLift ? 'no usable lift' : sample.liftTopMslM === null ? null : `${sample.cloudBase ? 'base' : 'top'} ${formatAltitude(sample.liftTopMslM, units)}`,
      [at, sample.windSpeedMps === null ? null : `${sample.windDirectionDeg === null ? '' : `${compassPoint(sample.windDirectionDeg)} `}${displayedWindSpeed(sample.windSpeedMps, units)}\u00a0${windSpeedUnitLabel(units)}`]
        .filter(Boolean).join(' · ')
    ].filter(Boolean) as string[];
    td.append(climb, ...lines.map(line => element('span', line, 'model-compare-sub')));
    const dayHazard = 'dayHazard' in sample ? sample.dayHazard : null;
    const addBadge = (badgeAssessment: NonNullable<ModelDayPeak['assessment']>, time?: string, caution = false) => {
      const items = caution ? cautionItems(badgeAssessment) : hazardItems(badgeAssessment);
      if (caution && !items.length) return;
      const base = items.map(item => item.word).join(' · ') || 'Hazard';
      const words = (caution ? `Caution: ${base}` : base) + (time ? ` · ${time}` : '');
      const badge = element('span', undefined, 'model-compare-hazard');
      if (!caution) badge.dataset.hazard = '';
      badge.setAttribute('role', 'img');
      badge.setAttribute('aria-label', words);
      badge.title = words;
      const doc = host?.ownerDocument ?? document;
      badge.append(...items.map(item => glyphElement(doc, item.glyph, { width: 12, height: 12, 'stroke-width': 2.2 })));
      if (time) {
        badge.classList.add('model-compare-sub');
        badge.append(' ', time);
        td.append(badge);
      } else climb.append(' ', badge);
    };
    const separate = dayHazard && (!climbAt || Date.parse(dayHazard.at) !== Date.parse(climbAt));
    if (dayHazard && !separate) addBadge(dayHazard.assessment);
    else if ((!dayHazard || climbAt) && sample.assessment && isPeakHazard({ assessment: sample.assessment })) addBadge(sample.assessment);
    else if (sample.assessment?.cautions?.length) addBadge(sample.assessment, undefined, true);
    if (dayHazard && separate) addBadge(dayHazard.assessment, clock.format(new Date(dayHazard.at)));
    return td;
  };

  /** Whether the run has a frame at `ms` that the row has not read. */
  const lacks = (row: ModelDaysRow, ms: number) => row.state === 'ready' && !hourSampleAt(row, ms)
    && row.build.manifest.frames.some(frame => Date.parse(frame.validTime) === ms);

  function cancelNight(): void {
    if (night) { clearTimeout(night.timer); night.controller.abort(); night = null; }
  }
  /** Reads the selected hour on each day where the rows lack it, once the scrub has rested; daylight hours are read already. */
  function readNight(): void {
    cancelNight();
    const point = options.point(), selectedMs = Date.parse(options.selectedValidTime?.() ?? '');
    if (!request || !point || !Number.isFinite(selectedMs) || rows.some(row => row.state === 'loading')) return;
    const { days, timeZone } = request, targets = days.map(day => comparisonInstant(day, selectedMs, timeZone));
    if (!rows.some(row => targets.some(ms => lacks(row, ms)))) return;
    const active = new AbortController();
    night = { controller: active, timer: setTimeout(() => {
      compareModelDays(options.api, {
        point, days, timeZone, selectedMs, selectedOnly: true, signal: active.signal, pinned: options.builds(), builds: [...loaded.values()], now: options.now
      }).then(read => {
        rows = rows.map(row => {
          const got = read.find(next => next.model === row.model);
          return row.state === 'ready' && got?.state === 'ready' && got.build.manifest.buildId === row.build.manifest.buildId
            ? { ...row, hours: { ...row.hours, ...got.hours } } : row;
        });
      }, () => { /* Cancelled, or the hour stays blank. */ }).finally(() => {
        if (night?.controller !== active) return;
        night = null;
        render(true);
      });
    }, REST_MS) };
  }

  const live = (now: number): readonly ModelDaysRow[] => rows.map(row => row.state === 'ready'
    && (!(row.build.expiresAtMs > now) || rollbacks.isWithdrawn(row.model, row.build.manifest.buildId))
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
      const adjacent = zoneClock(selectedMs + direction * HOUR_MS, timeZone);
      return adjacent?.day === selectedClock.day && adjacent.minute === selectedClock.minute;
    });
    const mode: CompareMode = selectedClock ? (modeChoice ?? 'hour') : 'peak';
    const signature = `${request.key}|${unitsKey(units)}|${current}|${mode}|${selectedIso ?? ''}|${Math.floor(now / MINUTE_MS)}|${rollbacks.revision}`;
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
      .map(family)).size;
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
      if (row.state === 'ready') tr.append(...days.map((day, index) => sampleCell(cellSample(row, day, index), best[index] ?? null, units, clock, mode === 'peak', mode === 'hour' && night !== null && lacks(row, dayTargets[index]!))));
      else {
        const cell = element('td', STATE_TEXT[row.state], 'model-compare-status');
        cell.colSpan = days.length;
        tr.append(cell);
      }
      tbody.append(tr);
    }
    const focusIndex = selectedClock ? days.indexOf(selectedClock.day) : 0;
    const focusDay = focusIndex >= 0 ? days[focusIndex] : undefined;
    const focusSamples = focusDay
      ? ordered.flatMap(row => {
          if (row.state !== 'ready') return [];
          const sample = cellSample(row, focusDay, focusIndex);
          return sample ? [{ row, sample }] : [];
        })
      : [];
    const disagreement = computeDisagreement(ordered, focusSamples, mode, units);
    let summaryEl: HTMLElement | null = null;
    if (disagreement) {
      summaryEl = element('div', undefined, 'model-compare-summary');
      summaryEl.dataset.severity = disagreement.severity;
      const badgeEl = element('span', disagreement.badge, 'model-compare-badge');
      const metaEl = element('span', disagreement.meta, 'model-compare-meta');
      if (disagreement.spreads.length) {
        const details = element('details', undefined, 'model-compare-disclosure');
        details.open = disclosureOpen;
        details.addEventListener('toggle', () => { disclosureOpen = details.open; });
        const bar = element('summary', undefined, 'model-compare-summary-bar');
        bar.title = 'Disagreement details';
        const info = element('span', 'ⓘ', 'model-compare-info');
        info.setAttribute('aria-hidden', 'true');
        bar.append(badgeEl, metaEl, info);
        const list = element('div', undefined, 'model-compare-spreads');
        list.append(...disagreement.spreads.map(text => element('span', text, 'model-compare-spread')));
        details.append(bar, list);
        summaryEl.append(details);
      } else {
        const bar = element('div', undefined, 'model-compare-summary-bar');
        bar.append(badgeEl, metaEl);
        summaryEl.append(bar);
      }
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
      : `Daylight · Unflagged hours first · BL mean wind · ${heightsWord} MSL`;
    body.replaceChildren(modes, ...(summaryEl ? [summaryEl] : []), table, note);
    const loading = shown.filter(row => row.state === 'loading').length, ready = shown.filter(row => row.state === 'ready').length;
    body.setAttribute('aria-busy', String(loading > 0 || night !== null));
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
        controller?.abort(); cancelNight(); controller = null; request = null; rows = [];
        body!.replaceChildren(element('p', 'Pick a point', 'model-compare-note'));
        return;
      }
      stopWithdrawals ??= rollbacks.onWithdrawal(() => render());
      const current = options.builds();
      const selectedMs = Date.parse(options.selectedValidTime?.() ?? '');
      // The selected hour stays out of the key: a night hour is read on its own (`readNight`).
      const key = `${point.lat},${point.lon}|${days.join(',')}|${timeZone}|${current.map(build => build.manifest.buildId).join(',')}`;
      const now = options.now?.() ?? Date.now(), started = request?.key === key ? request.atMs : null;
      // The same view refetches only for a run that expired since it loaded; its live rows stay until replaced.
      const stale = started !== null && rows.some(row => row.state === 'ready' && row.build.expiresAtMs > started && !(row.build.expiresAtMs > now));
      if (started !== null && !stale) {
        arm(now);
        const was = night !== null;
        readNight();
        render(was || night !== null);
        return;
      }
      controller?.abort();
      cancelNight();
      const active = controller = new AbortController(), kept = stale ? live(now).filter(row => row.state === 'ready') : [];
      request = { key, days, timeZone, atMs: now }; rows = stale ? rows : [];
      for (const [model, build] of loaded) if (!(build.expiresAtMs > now) || rollbacks.isWithdrawn(model, build.manifest.buildId)) loaded.delete(model);
      compareModelDays(options.api, {
        point, days, timeZone, selectedMs, signal: active.signal, pinned: current, builds: [...loaded.values()], now: options.now,
        onRows: next => {
          if (controller !== active) return;
          rows = next.map(row => row.state === 'loading' ? kept.find(old => old.model === row.model) ?? row : row);
          arm(options.now?.() ?? Date.now());
          for (const row of next) if (row.state === 'ready') loaded.set(row.model, row.build);
          render();
          // The selection may have moved to a night hour while the rows loaded.
          if (!next.some(row => row.state === 'loading')) { readNight(); if (night) render(true); }
        }
      }).catch(() => { /* Cancelled: a newer request or a close owns the view. */ });
    },
    close() {
      stopWithdrawals?.(); stopWithdrawals = undefined;
      clearTimeout(expiry);
      controller?.abort();
      cancelNight();
      controller = null; request = null; rows = []; modeChoice = null; disclosureOpen = false;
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
