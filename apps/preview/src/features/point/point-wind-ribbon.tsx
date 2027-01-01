import './point-wind-ribbon.css';
import { baseUnitSystem, zoneDateKey, type DisplayUnits } from '@av/client';
import { compassPoint } from '@av/contracts/units';
import { compactWindHeight, WIND_ENDS, windStopLabel, windStopsFor, windStopValue, type WindHeight, type WindReference } from '../wind/wind-model';
import { useSelectedStrip } from './use-selected-strip';
import { cardHour } from './point-widgets';
import type { ComponentChildren } from 'preact';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PreviewCommands } from '../../app/preview-commands';
import type { PreviewView } from '../../stores/app-store';
import { useSelect } from '../../stores/use-select';
import { controlsDisabled } from '../forecast/forecast-model';
import { Glyph } from '../../ui/glyphs';
import { SLOP_PX } from '../../shell/gesture-tokens';
import type { Swatch } from './tier-colours';
import { WeatherIcon } from './point-weather';
import { buildPointWindRibbonSeries, resolvePointWindRibbonView, type PointWindCell } from './point-wind-model';

interface WindRungOption {
  readonly height: WindHeight;
  readonly shortLabel: string;
  readonly title: string;
  readonly active: boolean;
  readonly belowTerrain?: boolean;
}

/** Picks 4 condensed vertical rungs (`TOL`, high numeric, low numeric, `SFC`) adapting to any active numeric `windHeight`. */
export function buildWindRungs(
  windHeight: WindHeight,
  reference: WindReference,
  units: DisplayUnits,
  groundM: number | null,
  anchor = windHeight
): readonly WindRungOption[] {
  let lowNum = 250, highNum = 750;
  if (reference === 'msl') {
    const base = groundM !== null && Number.isFinite(groundM) ? groundM : 0;
    const stops = windStopsFor(reference), above = stops.filter(s => s > base);
    if (above.length >= 2) {
      lowNum = above.find(s => s >= base + 250) ?? above[0]!;
      highNum = above.find(s => s >= lowNum + 500) ?? above.at(-1)!;
      if (highNum === lowNum) lowNum = above[0]!;
    } else if (above.length === 1) {
      highNum = above[0]!;
      lowNum = stops[Math.max(0, stops.indexOf(highNum) - 1)]!;
    } else {
      lowNum = stops.at(-2)!;
      highNum = stops.at(-1)!;
    }
  }
  if (typeof anchor === 'number' && anchor !== lowNum && anchor !== highNum) {
    if (Math.abs(anchor - highNum) <= Math.abs(anchor - lowNum)) highNum = anchor;
    else lowNum = anchor;
    if (lowNum > highNum) [lowNum, highNum] = [highNum, lowNum];
  }
  const unitText = baseUnitSystem(units) === 'imperial' ? 'ft' : 'm', refText = reference.toUpperCase();
  return (['lift', highNum, lowNum, 'surface'] as const).map((h): WindRungOption => {
    const below = reference === 'msl' && typeof h === 'number' && groundM !== null && Number.isFinite(groundM) && h <= groundM;
    const val = typeof h === 'number' ? windStopValue(h, units) : 0;
    return {
      height: h,
      shortLabel: typeof h === 'number' && val >= 10_000 ? `${Math.round(val / 1000)}k` : compactWindHeight(h, units),
      title: typeof h !== 'number' ? WIND_ENDS[h].title
        : `Wind at ${windStopLabel(h, units)} ${unitText} ${refText}${below ? ', below terrain' : ''}`,
      active: windHeight === h,
      ...(below ? { belowTerrain: true } : {})
    };
  });
}

function spokenHour(cell: PointWindCell, surface: boolean, level: string, unit: string) {
  const { hourLabel, sfcFromDeg, skyFromDeg, gustWindowText: period } = cell;
  const time = hourLabel.includes(':') ? hourLabel : hourLabel + ':00';
  const from = cell.sfcFlowDeg !== null && sfcFromDeg !== null ? compassPoint(sfcFromDeg) + ' ' : '';
  const gust = cell.gustMps === null ? '' : `, gusts ${cell.gustText} ${unit}${period ? ' (' + period + ')' : ''}`;
  const wind = cell.sfcStatus === 'valid' ? `${from}${cell.sfcText} ${unit}${gust}${cell.windAlert}` : cell.sfcStatus;
  const sky = cell.skyFlowDeg !== null && skyFromDeg !== null ? compassPoint(skyFromDeg) + ' ' : '';
  const upper = cell.skyStatus === 'valid' ? `${sky}${cell.skyText} ${unit}${cell.skyLee ? ', lee' : cell.skyHazard ? ', strong wind aloft' : ''}`
    : cell.skyStatus === 'no-lift' ? 'no usable lift' : cell.skyStatus === 'below-terrain' ? 'below terrain' : cell.skyStatus;
  return `${time}, ${cell.weather}, ${surface ? '' : level + ' ' + upper + ', surface '}${wind}`;
}

const Col = ({ cell, children }: { readonly cell: PointWindCell; readonly children: ComponentChildren }) => (
  <span class="pw-col" data-night={cell.night ? '' : undefined} data-selected={cell.selected ? '' : undefined} style={{ '--w': String(cell.weight) }}>
    {children}
  </span>
);

function pickCellFromPointer(colsHost: HTMLElement | null, cells: readonly PointWindCell[], clientX: number): string | null {
  if (!colsHost || !cells.length) return null;
  const box = colsHost.getBoundingClientRect();
  if (box.width <= 0) return null;
  const target = Math.min(0.9999, Math.max(0, (clientX - box.left) / box.width)) * cells.reduce((s, c) => s + c.weight, 0);
  let acc = 0;
  for (const cell of cells) { acc += cell.weight; if (target <= acc) return cell.id; }
  return cells.at(-1)?.id ?? null;
}

const FlowArrow = ({ deg }: { readonly deg: number | null }) => (
  <span class="pw-dir">
    {deg === null ? '–' : (
      <svg class="pw-arrow" width="10" height="10" viewBox="0 0 16 16" style={{ '--r': `${deg.toFixed(1)}deg` }}>
        <path d="M8 13.8V3.6M8 3.2l-3.2 3.3M8 3.2l3.2 3.3" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    )}
  </span>
);

const ValPill = ({ text, status, hazard, swatch, row }: {
  readonly text: string; readonly status: string; readonly hazard: boolean; readonly swatch: Swatch | null; readonly row?: string;
}) => (
  <span
    class="pw-val"
    data-row={row}
    data-wide={text.length >= 3 ? '' : undefined}
    data-hatched={status !== 'valid' ? '' : undefined}
    data-hazard={hazard ? '' : undefined}
    data-status={status}
    style={swatch ? { '--swatch-bg': swatch.bg, '--swatch-ink': swatch.ink } : undefined}
  >
    {text}
  </span>
);

export function PointWindRibbon({ view, commands, onClose, quick = false }: {
  readonly view: Pick<PreviewView, 'point' | 'forecast' | 'intent'>;
  readonly commands: Pick<PreviewCommands, 'selectFrameId' | 'setWind'>;
  readonly onClose: () => void;
  /** When true, mounts as a temporary quick-glance popup even while the Windgram panel is expanded. */
  readonly quick?: boolean;
}) {
  const snap = useSelect(() => {
    const point = view.point.value, forecast = view.forecast.value, intent = view.intent.value;
    return {
      open: point.open,
      expanded: point.expanded,
      failed: point.failed,
      outside: point.outside,
      busy: point.busy,
      series: point.series,
      seriesBuild: point.seriesBuild,
      validMs: point.validMs,
      at: point.at,
      elevationM: point.elevationM,
      elevationModel: point.elevationModel,
      site: point.site,
      build: forecast.build,
      selectedFrame: forecast.selectedFrame,
      timeZone: forecast.timeZone,
      disabled: controlsDisabled(forecast),
      windHeight: intent.windHeight,
      reference: intent.reference,
      units: intent.units
    };
  });
  const uid = useId();
  const colsRef = useRef<HTMLDivElement>(null);
  const scrubRef = useRef<{ id: number; x0: number; y0: number; locked: boolean; lastId: string | null } | null>(null);

  const build = snap.seriesBuild ?? snap.build;
  const fallbackMs = snap.selectedFrame && build
    ? Date.parse(build.manifest.frames.find(f => f.id === snap.selectedFrame)?.validTime ?? '')
    : NaN;
  const selectedMs = snap.validMs != null && Number.isFinite(snap.validMs) ? snap.validMs : (Number.isFinite(fallbackMs) ? fallbackMs : null);
  const dayKey = selectedMs !== null ? zoneDateKey(selectedMs, snap.timeZone) : '';

  const seriesModel = useMemo(() => build && dayKey ? buildPointWindRibbonSeries({
    series: snap.series, build, dayKey, timeZone: snap.timeZone, point: snap.at,
    windHeight: snap.windHeight, reference: snap.reference, units: snap.units,
    loading: snap.busy, elevationM: snap.elevationModel ? null : snap.elevationM, site: snap.site
  }) : null, [snap.series, build, dayKey, snap.timeZone, snap.at, snap.windHeight, snap.reference, snap.units, snap.busy, snap.elevationModel, snap.elevationM, snap.site]);

  const model = useMemo(() => resolvePointWindRibbonView(seriesModel, {
    selectedFrameId: snap.selectedFrame, selectedMs
  }), [seriesModel, snap.selectedFrame, selectedMs]);

  // A tow pilot compares the two visible AGL levels back and forth. Only an outside choice replaces the pair.
  const last = useRef<{ anchor: WindHeight; rungs: readonly WindRungOption[] } | null>(null);
  const anchor = snap.reference === 'agl' && last.current?.rungs.some(rung => rung.height === snap.windHeight)
    ? last.current.anchor : snap.windHeight;
  const rungs = useMemo(() => buildWindRungs(snap.windHeight, snap.reference, snap.units, model?.groundM ?? null, anchor),
    [snap.windHeight, snap.reference, snap.units, model?.groundM, anchor]);
  useLayoutEffect(() => {
    last.current = snap.reference === 'agl' ? { anchor, rungs } : null;
  }, [anchor, rungs, snap.reference]);
  const open = snap.open && (quick || !snap.expanded) && !snap.failed && !snap.outside;
  // Freeze the hour positions under a captured finger until release.
  const [dragging, setDragging] = useState(false);
  const strip = useSelectedStrip('.pw-grid [data-selected]', open && !dragging ? model?.cells[model.selectedIndex]?.id : null, model?.columns);
  if (!model || !open) return null;

  const scrubTo = (clientX: number) => {
    const state = scrubRef.current;
    const track = strip.current;
    if (!state || !track) return;
    if (state.locked && track.scrollWidth > track.clientWidth) {
      const { left, right } = track.getBoundingClientRect();
      clientX = Math.max(left + 1, Math.min(right - 1, clientX));
    }
    const id = pickCellFromPointer(colsRef.current, model.cells, clientX);
    if (!id) return;
    if (id === (state.lastId ?? model.cells[model.selectedIndex]?.id)) return;
    state.lastId = id;
    commands.selectFrameId(id, 'none');
  };

  const commitScrub = (pointerId: number) => {
    const state = scrubRef.current;
    if (!state || state.id !== pointerId) return;
    scrubRef.current = null;
    setDragging(false);
    if (state.lastId) commands.selectFrameId(state.lastId, 'replace');
  };

  const onTrackKeyDown = (event: KeyboardEvent) => {
    const k = event.key, n = model.cells.length;
    const step = k === 'ArrowRight' || k === 'ArrowUp' ? 1 : k === 'ArrowLeft' || k === 'ArrowDown' ? -1 : 0;
    const idx = k === 'Home' ? 0 : k === 'End' ? n - 1 : step ? (model.selectedIndex >= 0 ? model.selectedIndex : (model.afterEnd ? n : -1)) + step : -1;
    const target = idx >= 0 ? model.cells[idx] : undefined;
    if (target) { event.preventDefault(); event.stopPropagation(); commands.selectFrameId(target.id, 'replace'); }
  };

  const selected = model.cells[model.selectedIndex];
  const sliderText = selected ? spokenHour(selected, model.surfaceMode, model.levelWord, model.unitLabel) : selectedMs === null ? '' : cardHour(selectedMs, snap.timeZone);
  const disabled = snap.disabled;
  const hiId = `${uid}-hi`, loId = `${uid}-lo`;

  return (
    <div id="point-wind-ribbon" class="pw-ribbon" data-mode={model.surfaceMode ? 'sfc' : 'sky'} role="region" aria-label="Day wind forecast" aria-busy={snap.busy || undefined}>
      <div class="pw-rail" role="group" aria-label="Wind height">
        {rungs.map(rung => (
          <button key={String(rung.height)} type="button" class="pw-rung" data-wind-rung={String(rung.height)} data-below={rung.belowTerrain ? '' : undefined}
            disabled={disabled} aria-pressed={rung.active} aria-label={typeof rung.height === 'number' ? rung.title : WIND_ENDS[rung.height].name} title={rung.title}
            onClick={() => {
              if (rung.height === snap.windHeight) return;
              const { windStyle, windVisible, windPaused } = view.intent.peek();
              commands.setWind({ style: windStyle, visible: windVisible, paused: windPaused, height: rung.height });
            }}>
            {rung.shortLabel}
          </button>
        ))}
      </div>

      <div class="pw-body">
        <button type="button" class="point-close pw-close" aria-label="Close day wind" title="Close day wind" onClick={onClose}>
          <Glyph id="close" width={10} height={10} />
        </button>

        <div class="pw-meta" aria-hidden="true">{model.metaLabel}</div>

        <div ref={strip} class="pw-track" style={{ '--columns': String(model.columns), '--step': model.minuteLabels ? '6ch' : undefined }}
          role="slider" tabIndex={0} aria-label="Day wind hour" aria-valuemin={0} aria-valuemax={Math.max(0, model.cells.length - 1)}
          aria-valuenow={model.sliderNow} aria-valuetext={sliderText}
          onPointerDown={event => {
            if (event.button !== 0 || scrubRef.current) return;
            try { event.currentTarget.setPointerCapture(event.pointerId); } catch { return; }
            scrubRef.current = { id: event.pointerId, x0: event.clientX, y0: event.clientY, locked: false, lastId: null };
          }}
          onPointerMove={event => {
            const state = scrubRef.current;
            if (!state || state.id !== event.pointerId) return;
            if (!event.currentTarget.hasPointerCapture?.(event.pointerId) && (event.buttons & 1) === 0 && event.pointerType === 'mouse') { commitScrub(event.pointerId); return; }
            if (!state.locked) {
              const dx = event.clientX - state.x0, dy = event.clientY - state.y0;
              if (Math.hypot(dx, dy) < SLOP_PX) return;
              if (Math.abs(dy) > Math.abs(dx)) { scrubRef.current = null; return; }
              state.locked = true;
              setDragging(true);
            }
            scrubTo(event.clientX);
          }}
          onPointerUp={event => {
            const state = scrubRef.current;
            if (state?.id === event.pointerId && !state.locked) scrubTo(event.clientX);
            commitScrub(event.pointerId);
            if (event.pointerType === 'mouse') event.currentTarget.blur();
          }}
          onPointerCancel={event => commitScrub(event.pointerId)}
          // A touched label or icon can lose its implicit capture to this track mid-drag.
          onLostPointerCapture={event => { if (event.target === event.currentTarget) commitScrub(event.pointerId); }}
          onKeyDown={onTrackKeyDown}>
          {!model.surfaceMode ? (
            <div class="pw-sky" aria-hidden="true">
              <span class="pw-lead" title={model.skyTitle}><Glyph id="wind-aloft" width={12} height={12} /></span>
              <div class="pw-cols">
                {model.cells.map(cell => (
                  <Col key={cell.id} cell={cell}>
                    <FlowArrow deg={cell.skyFlowDeg} />
                    <ValPill text={cell.skyText} status={cell.skyStatus} hazard={cell.skyHazard} swatch={cell.skySwatch} />
                  </Col>
                ))}
              </div>
            </div>
          ) : null}

          <div class="pw-wave-wrap" aria-hidden="true">
            <div class="pw-cols pw-weather">
              {model.cells.map(cell => (
                <Col key={cell.id} cell={cell}>
                  <WeatherIcon sky={cell.sky} night={cell.night} size={19} />
                </Col>
              ))}
            </div>
            <svg class="pw-wave" viewBox={`0 0 ${model.plotWidth} ${model.plotHeight}`} preserveAspectRatio="none">
              <defs>
                {([[hiId, model.hiStops], [loId, model.loStops]] as const).map(([id, stops]) => (
                  <linearGradient key={id} id={id} gradientUnits="userSpaceOnUse" x2={model.plotWidth}>
                    {stops.map((s, i) => <stop key={i} offset={s.offsetPct} stop-color={s.color} />)}
                  </linearGradient>
                ))}
              </defs>
              {model.hiSegments.map((seg, i) => <path key={`ha${i}`} d={seg.areaPath} fill={`url(#${hiId})`} fill-opacity={model.surfaceMode ? '0.18' : '0.38'} />)}
              {model.loSegments.map((seg, i) => <path key={`la${i}`} d={seg.areaPath} fill={`url(#${loId})`} fill-opacity={model.surfaceMode ? '0.46' : '0.14'} />)}
              {(model.surfaceMode ? model.hiSegments : model.loSegments).map((seg, i) => (
                <path key={`dl${i}`} class={model.surfaceMode ? undefined : 'pw-ref-line'} d={seg.linePath} fill="none" stroke={model.surfaceMode ? `url(#${hiId})` : undefined} stroke-width={model.surfaceMode ? '1.35' : '1.2'} stroke-dasharray="2.5 2" />
              ))}
              {(model.surfaceMode ? model.loSegments : model.hiSegments).map((seg, i) => (
                <path key={`ml${i}`} d={seg.linePath} fill="none" stroke={`url(#${model.surfaceMode ? loId : hiId})`} stroke-width="2.2" />
              ))}
              {model.playhead ? (
                <>
                  <line class="pw-playhead" x1={model.playhead.x} y1={1} x2={model.playhead.x} y2={model.plotHeight} stroke-width="1.8" />
                  {model.playhead.y !== null ? <circle class="pw-playhead-dot" cx={model.playhead.x} cy={model.playhead.y} r="2.7" stroke-width="1.2" /> : null}
                </>
              ) : null}
            </svg>
          </div>

          <div class="pw-grid" aria-hidden="true">
            <span class="pw-lead">
              <span title="Surface wind"><Glyph id="wind" width={12} height={12} /></span>
              <span title="Surface gusts"><Glyph id="gust" width={12} height={12} /></span>
            </span>
            <div ref={colsRef} class="pw-cols">
              {model.cells.map(cell => (
                <Col key={cell.id} cell={cell}>
                  <span class="pw-hr">{cell.showHourLabel ? cell.hourLabel : ''}</span>
                  <FlowArrow deg={cell.sfcFlowDeg} />
                  <ValPill row="sfc" text={cell.sfcText} status={cell.sfcStatus} hazard={cell.sfcHazard} swatch={cell.sfcSwatch} />
                  <ValPill row="gust" text={cell.gustText} status={cell.gustStatus} hazard={cell.gustHazard} swatch={cell.gustSwatch} />
                </Col>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
