import { online } from '../../platform/network';
import { hasPacks } from '../packs/pack-flag';
import { baseUnitSystem, type DisplayUnits, type GeoPoint, formatAltitude, formatClimbRate, outsideCoverageLabel, surfaceVisibilityM, zoneDateKey } from '@av/client';
import { METRES_PER_FOOT, METRES_PER_MILE } from '@av/contracts/units';
import { useComputed } from '@preact/signals';
import { type ComponentType } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { register } from '../../app/dismiss-stack';
import { apiBaseUrl } from '../../app/services';
import { launchPack, packStates, type PackState } from '../../app/pack-wiring';
import type { PreviewCommands } from '../../app/preview-commands';
import type { PreviewStore } from '../../stores/app-store';
import { formatVisibility, REDUCED_VISIBILITY_M } from '../../layers/visibility';
import { Glyph } from '../../ui/glyphs';
import { LONG_PRESS_MS } from '../../shell/gesture-tokens';
import { positionTip, TermTip } from '../../ui/term-tip';
import type { AirspaceInspectorProps } from '../airspace/airspace-inspector';
import { ParentCheck } from './parent-check';
import { routeAside } from '../../app/route-wiring';
import { POINT_ACTIONS, ADD_TO_ROUTE, type PointActionId } from './point-actions';
import { RIDGE_EXPERIMENTAL_LABEL, RIDGE_EXPERIMENTAL_NOTE } from '../ridge/ridge-status';
import { climbSwatch } from './tier-colours';
import { pointHourFrame, PointSky } from './point-weather';
import { buildAmbientHorizonSeries, resolveAmbientPlayhead } from './point-wind-model';
import { aboveLaunch, AirspaceBox, AirspaceNearbyBadge, assessedHourPresentation, cardHour, cardWeekday, EdgeBadge, hazardCue, modelGround, roseLabel, Ceiling, ShearBadge, TierPill as Pill, Verdict, WindRose } from './point-widgets';
import { launchSpotUrl } from '../launches/launch-link';
const loadHeld = () => import('@av/packs/parent').then(m => m.fromPack(apiBaseUrl));

export { cardHour, cardWeekday, roseLabel, Verdict };

/** A press this long on an icon action names it. */
const PRESS_MS = LONG_PRESS_MS;

/** Shared star toggle for the point card and Windgram heads. A pack status draws the download on the card's star. */
export function SaveStar({ saved, className = '', id, onToggle, pack, onRetry }: { readonly saved: boolean; readonly className?: string; readonly id?: string; readonly onToggle: () => void; readonly pack?: PackState | null; readonly onRetry?: () => void }) {
  const status = saved ? pack?.status : undefined, retry = status === 'stopped';
  const label = !saved ? 'Save place' : status === 'active' ? `Saved, downloading ${pack!.percent ?? 0}%`
    : status === 'waiting' ? 'Saved, waiting to download' : status === 'whole' ? 'Saved offline'
    : retry ? 'Retry download' : 'Remove saved place';
  return (
    <button type="button" id={id} class={`point-close point-save point-star${className ? ` ${className}` : ''}`} data-status={status}
      aria-pressed={retry ? undefined : saved ? 'true' : 'false'} aria-label={label} title={label} onClick={retry ? onRetry : onToggle}>
      <Glyph id={saved ? 'star' : 'star-outline'} width={status ? 13 : 15} height={status ? 13 : 15} />
      {status === 'active' ? <span class="point-star-pct">{`${pack!.percent ?? 0}%`}</span>
        : status ? <Glyph id={status === 'whole' ? 'check' : status === 'waiting' ? 'busy' : 'retry'} class="point-star-mark" width={11} height={11} /> : null}
    </button>
  );
}

/** Editable place name for a pilot-saved point; tapping switches to an inline input. */
export function PlaceName({ name, open, onRename }: { readonly name: string; readonly open: boolean; readonly onRename: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  const prev = useRef({ name, open });

  useEffect(() => {
    if (prev.current.name !== name || prev.current.open !== open) {
      prev.current = { name, open };
      setEditing(false);
    }
  }, [name, open]);

  useLayoutEffect(() => {
    if (!editing) return;
    input.current?.focus();
    input.current?.select();
  }, [editing]);

  const commit = () => {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    onRename(draft);
  };

  if (editing) {
    return (
      <input
        ref={input}
        type="text"
        class="point-place-input"
        aria-label="Place name"
        maxLength={60}
        value={draft}
        onInput={event => setDraft((event.currentTarget as HTMLInputElement).value)}
        onBlur={commit}
        onKeyDown={event => {
          if (event.isComposing) return;
          if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); commit(); }
          else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); done.current = true; setEditing(false); }
        }}
      />
    );
  }

  return (
    <button type="button" class="point-place-edit" title={name} aria-label={`Rename ${name}`} onClick={() => { done.current = false; setDraft(name); setEditing(true); }}>
      <span class="point-summary-place">{name}</span>
    </button>
  );
}

/** Builds the launch page URL for the open point, preserving its UTC valid time, resolved model, and optional pinned run. */
export function pointLaunchHref(
  point: PreviewStore['view']['point']['value'],
  forecast: PreviewStore['view']['forecast']['value'],
  intent: PreviewStore['view']['intent']['value']
): string | null {
  if (!point.site) return null;
  const validTime = point.validMs != null && Number.isFinite(point.validMs)
    ? new Date(point.validMs).toISOString()
    : forecast.build?.manifest.frames.find(frame => frame.id === forecast.selectedFrame)?.validTime ?? intent.requestedTime ?? null;
  const model = forecast.build?.manifest.model ?? intent.model;
  const run = intent.requestedRun ? forecast.build?.manifest.buildId ?? intent.requestedRun : null;
  return launchSpotUrl(point.site, {
    model,
    run,
    reference: intent.reference,
    validTime,
    units: intent.linkedUnits ?? null,
    theme: intent.theme,
    wgTheme: intent.windgramTheme
  });
}

/** The card for the store's point while its Windgram is closed: place and height; the ground-wind dial, lift, climb and the hour's verdict; the Windgram, Sounding and Meteogram actions. */
function Nearest({ at, model, build, frame, units, open, list }: {
  at: GeoPoint; model: string; build: string; frame: string; units: DisplayUnits;
  open(point: GeoPoint & { name: string }): void; list(): void;
}) {
  const [offer, setOffer] = useState<Awaited<ReturnType<typeof import('../packs/pack-panel').nearestHeld>>>(null);
  useEffect(() => {
    let active = true;
    void import('../packs/pack-panel').then(module => module.nearestHeld(at, model, build, frame, Date.now())).then(result => {
      if (active) setOffer(result);
    }, () => {});
    return () => { active = false; };
  }, [at, model, build, frame]);
  if (!offer) return <button type="button" class="point-action" onClick={list}>Saved Windgrams</button>;
  const { metres, name } = offer;
  const distance = metres < 1000
    ? baseUnitSystem(units) === 'imperial' ? `${Math.round(metres / METRES_PER_FOOT)} ft` : `${Math.round(metres)} m`
    : baseUnitSystem(units) === 'imperial' ? `${(metres / METRES_PER_MILE).toFixed(1)} mi` : `${(metres / 1000).toFixed(1)} km`;
  return (
    <button type="button" class="point-action" aria-label={`Open nearest · ${name} · ${distance}`}
      onClick={() => open({ ...offer.point, name })}><span class="point-summary-place">{name}</span> · {distance} →</button>
  );
}

export function PointCard({ store, commands, ribbonMounted, ribbonLoading, onSnowglobe }: {
  store: PreviewStore;
  commands: PreviewCommands;
  ribbonMounted?: boolean;
  ribbonLoading?: boolean;
  onSnowglobe?: () => void;
}) {
  const open = useComputed(() => Boolean(store.view.point.value.open && !store.view.point.value.expanded)).value;
  const [back, setBack] = useState<{ from: GeoPoint; to: GeoPoint } | null>(null);
  const arrived = useRef(false);
  const point = open || back ? store.view.point.value : null;
  const destination = Boolean(back && point?.open && point.at?.lat === back.to.lat && point.at.lon === back.to.lon);
  useLayoutEffect(() => {
    if (arrived.current && !destination) setBack(null);
    arrived.current = destination;
  }, [destination]);

  const [cueAt, setCueAt] = useState('');
  const [parentClearKey, setParentClearKey] = useState('');
  const summaryRef = useRef<HTMLElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [inspectorAt, setInspectorAt] = useState('');
  const [Inspector, setInspector] = useState<ComponentType<AirspaceInspectorProps> | null>(null);
  const press = useRef<{ id: PointActionId; timer: ReturnType<typeof setTimeout>; shown: boolean } | null>(null);

  const forecast = open ? store.view.forecast.value : null;
  const intent = open ? store.view.intent.value : null;
  const place = open && point?.site ? point.location : '';
  const validMs = open ? point?.validMs ?? null : null;
  const values = open ? point?.card ?? null : null;
  const failed = open ? point?.failed ?? false : false;
  const outside = open ? point?.outside ?? false : false;
  const at = open ? point?.at : undefined;
  const hour = open && intent ? assessedHourPresentation({ values, units: intent.units, sectors: point?.site?.wind, sectorsEstimated: point?.site?.windEstimated }) : null;
  const stars = hour?.stars ?? null;
  const build = forecast?.build?.manifest.buildId;
  const actionsOff = forecast?.expired ? 'This run has expired' : forecast?.pendingModel != null ? 'Loading the model' : null;
  const sameSeries = !actionsOff && (!build || !point?.seriesBuild || point.seriesBuild.manifest.buildId === build);
  const pointFrame = point && sameSeries && !failed && !outside && validMs !== null ? pointHourFrame(point) : undefined;
  const vis = !actionsOff && build && point?.seriesBuild?.manifest.buildId === build ? surfaceVisibilityM(pointFrame?.layers.visibility) : null;
  const visibility = intent && vis !== null && vis < REDUCED_VISIBILITY_M
    ? `Surface visibility ${formatVisibility(vis, intent.units).text}` : null;
  const cueKey = open && !failed ? `${build}/${validMs}/${at?.lat}/${at?.lon}/${place}/${stars?.text}/${visibility}` : '';
  const cueOpen = !!cueKey && cueAt === cueKey;
  useLayoutEffect(() => {
    if (!open) {
      if (moreOpen) setMoreOpen(false);
      if (press.current) { clearTimeout(press.current.timer); press.current = null; }
    }
  }, [open, moreOpen]);
  useLayoutEffect(() => () => { if (press.current) { clearTimeout(press.current.timer); press.current = null; } }, []);
  useLayoutEffect(() => {
    const el = summaryRef.current;
    if (!open || !el || !(cueOpen || moreOpen)) return;
    const trigger = el.querySelector(moreOpen ? '.point-more summary' : '.point-hazard');
    const body = el.querySelector(moreOpen ? '.point-more-body' : '#point-cue');
    const position = () => positionTip(trigger, body);
    position();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [open, cueOpen, moreOpen, place]);
  const inspectorKey = open && at && (point?.airspace || point?.airspaceNearby) ? `${at.lat},${at.lon}` : '';
  const inspectorOpen = !!inspectorKey && inspectorAt === inspectorKey;
  useLayoutEffect(() => {
    if (inspectorAt && inspectorAt !== inspectorKey) setInspectorAt('');
  }, [inspectorAt, inspectorKey]);
  useLayoutEffect(() => {
    if (cueAt && cueAt !== cueKey) return setCueAt('');
    const el = summaryRef.current;
    return cueOpen && el ? register(el, () => {
      setCueAt('');
      if (document.activeElement?.closest('#point-cue')) el.querySelector<HTMLButtonElement>('.point-hazard')?.focus();
    }) : undefined;
  }, [cueAt, cueKey, cueOpen]);
  const seriesBuild = open ? point?.seriesBuild ?? forecast?.build ?? null : null;
  const pointSeries = point?.series, pointElevationModel = point?.elevationModel, pointElevationM = point?.elevationM, pointSite = point?.site;
  const forecastTimeZone = forecast?.timeZone, selectedFrame = forecast?.selectedFrame;
  const ambientDayKey = open && forecastTimeZone && !failed && !outside && validMs !== null ? zoneDateKey(validMs, forecastTimeZone) : '';
  const ambient = useMemo(() => ambientDayKey && forecastTimeZone
    ? buildAmbientHorizonSeries({
      series: pointSeries,
      build: seriesBuild,
      dayKey: ambientDayKey,
      timeZone: forecastTimeZone,
      point: at,
      elevationM: pointElevationModel ? null : pointElevationM,
      site: pointSite
    })
    : null, [ambientDayKey, pointSeries, seriesBuild, forecastTimeZone, at, pointElevationModel, pointElevationM, pointSite]);
  const ambientDot = useMemo(
    () => ambient && selectedFrame !== undefined ? resolveAmbientPlayhead(ambient, selectedFrame, validMs) : null,
    [ambient, selectedFrame, validMs]
  );

  if (!open || !point || !forecast || !intent || !hour) {
    return <><section ref={summaryRef} id="point-summary" class="point-summary" aria-label="Point forecast" hidden tabIndex={-1} /></>;
  }

  const saved = point.saved ?? false;
  const glide = commands.glideFromHere;
  const canRename = Boolean(point.site?.own), launchM = point.site?.altitude, launchPending = point.site?.altitudePending;
  const approx = modelGround(point), mslOnly = modelGround(point, true);
  const { units, reference, theme } = intent;
  const ridgeMps = store.view.ridgeMps.value;
  const ridge = ridgeMps !== null && ridgeMps > 0 ? `Ridge +${formatClimbRate(ridgeMps, units, ridgeMps < 0.05 ? 2 : 1)}` : null;
  const miss = failed && !online.value && hasPacks();
  const model = forecast.build?.manifest.model, frame = forecast.selectedFrame;
  const child = forecast.build;
  const pack = saved && point.site ? packStates.value.get(launchPack(point.site)) ?? null : null;
  const agl = reference === 'agl' && !mslOnly;
  const dryMsl = values?.dryTopMslM, dryTop = !agl ? dryMsl !== undefined && `${formatAltitude(dryMsl, units)} MSL`
    : launchM !== undefined && dryMsl !== undefined ? aboveLaunch(dryMsl - launchM, units) : !launchPending && values?.dryTopAglM !== undefined && `${formatAltitude(values.dryTopAglM, units)} AGL`;
  // The Windgram draws the dry top; here it is the cloud's title.
  const base = dryTop && !values?.noLift ? `Cloud base, dry top ${dryTop}` : 'Cloud base';
  const elevation = launchM ?? point.elevationM ?? null;
  const fallback = Boolean(place && !canRename && launchM === undefined);
  const ground = elevation !== null && <>
    {fallback && <span aria-hidden={approx}>Ground </span>}
    <span>{approx && <><span class="sr-only">Model ground </span>≈</>}{formatAltitude(elevation, units)} <span class="point-ref">MSL</span></span>
  </>;
  const cue = stars ? hazardCue(stars, values, units, hour.rough) : null;
  const parentKey = values && validMs !== null && child?.manifest.source?.forcingModel && point.parent
    ? `${child.manifest.buildId}/${point.parent.point.lat}/${point.parent.point.lon}/${validMs}` : '';
  const openChart = () => { setCueAt(''); setInspectorAt(''); commands.pointAction('windgram'); };
  const openInspector = () => {
    setCueAt('');
    if (!inspectorKey) return;
    setInspectorAt(inspectorKey);
    if (!Inspector) {
      void import('../airspace/airspace-inspector').then(
        module => setInspector(() => module.AirspaceInspector),
        () => setInspectorAt('')
      );
    }
  };
  const closeInspector = () => {
    setInspectorAt('');
    if (document.activeElement?.closest('#airspace-inspector')) summaryRef.current?.querySelector<HTMLButtonElement>('.point-airspace')?.focus();
  };
  const launchHref = place && !canRename ? pointLaunchHref(point, forecast, intent) : null;
  const toggleWind = !failed && !outside && (!actionsOff || point.windOpen) && commands.togglePointWind
    ? () => { setCueAt(''); setInspectorAt(''); commands.togglePointWind!(); }
    : null;
  // Rebuilt with each render, so the links follow the hour, model and wind height.
  const links = commands.pointElsewhere();
  // A long press on an icon action names it; the click after it is dropped.
  const actionButton = (action: (typeof POINT_ACTIONS)[number]) => {
    const tip = actionsOff ? (action.icon ? `${action.label}: ${actionsOff}` : actionsOff) : action.hint;
    return (
      <button key={action.id} type="button" class="point-action" data-point-action={action.id}
        aria-label={action.icon ? tip : undefined}
        aria-disabled={actionsOff ? 'true' : undefined} title={tip}
        data-dismiss={action.icon ? undefined : ''}
        onPointerDown={event => {
          if (press.current) clearTimeout(press.current.timer);
          press.current = null;
          if (!action.icon || event.pointerType !== 'touch') return;
          const held = { id: action.id, shown: false, timer: setTimeout(() => { held.shown = true; commands.hint(action.label); }, PRESS_MS) };
          press.current = held;
        }}
        onContextMenu={action.icon ? event => event.preventDefault() : undefined}
        onPointerUp={() => { if (press.current) clearTimeout(press.current.timer); }}
        onPointerCancel={() => { if (press.current) clearTimeout(press.current.timer); press.current = null; }}
        onClick={() => {
          const held = press.current; press.current = null;
          if (!(held?.shown && held.id === action.id) && !actionsOff) { setCueAt(''); setInspectorAt(''); commands.pointAction(action.id); }
        }}>
        <Glyph id={action.glyph} width={13} height={13} />{action.icon ? null : action.label}
      </button>
    );
  };
  return (
    <>
    <section ref={summaryRef} id="point-summary" class="point-summary" aria-label={`Point forecast${place ? `, ${place}` : ''}`} hidden={!open} tabIndex={-1}
      onClick={() => { if (cueOpen) setCueAt(''); }}
      onKeyDown={event => { if (event.key === 'Enter' && event.target === event.currentTarget && !actionsOff) { event.preventDefault(); openChart(); } }}>
      <span class="point-summary-tail" aria-hidden="true" />
      {ambient ? (
        <label class="point-ambient" aria-hidden="true" for={toggleWind && !point.windOpen ? 'point-rose' : undefined}>
          <svg class="point-ambient-svg" viewBox={`0 0 ${ambient.width} ${ambient.height}`} preserveAspectRatio="none">
            <defs>
              {([['point-ambient-sfc', ambient.sfcStops], ['point-ambient-gust', ambient.gustStops]] as const).map(([id, stops]) => (
                <linearGradient key={id} id={id} gradientUnits="userSpaceOnUse" x2={ambient.width}>
                  {stops.map((s, i) => <stop key={i} offset={s.offsetPct} stop-color={s.color} />)}
                </linearGradient>
              ))}
            </defs>
            {ambient.gustSegments.map((seg, i) => <path key={`ga${i}`} d={seg.areaPath} fill="url(#point-ambient-gust)" fill-opacity="0.06" />)}
            {ambient.sfcSegments.map((seg, i) => <path key={`sa${i}`} d={seg.areaPath} fill="url(#point-ambient-sfc)" fill-opacity="0.11" />)}
            {ambient.gustSegments.map((seg, i) => <path key={`gl${i}`} d={seg.linePath} fill="none" stroke="url(#point-ambient-gust)" stroke-opacity="0.22" stroke-width="1" stroke-dasharray="2.5 2" />)}
            {ambient.sfcSegments.map((seg, i) => <path key={`sl${i}`} d={seg.linePath} fill="none" stroke="url(#point-ambient-sfc)" stroke-opacity="0.34" stroke-width="1.35" />)}
            {ambientDot ? <circle class="point-ambient-dot" cx={ambientDot.x} cy={ambientDot.y} r="2.2" /> : null}
          </svg>
        </label>
      ) : null}
      <header class="point-summary-head">
        {back && destination ? (
          <button type="button" class="point-place-edit" aria-label="Back" onClick={() => { setBack(null); commands.openSite({ ...back.from, name: '' }); }}>←</button>
        ) : null}
        {at && <button type="button" class="point-return point-close" title="Return to pin" aria-label={`Return to ${place || point.location || 'pin'}`} onClick={commands.revealPoint}>
          <svg aria-hidden="true" width="26" height="26" viewBox="0 0 26 26">
            <path fill="currentColor" d="M17 6l8 7-8 7 2-7z" />
            <circle cx="10" cy="13" r="5" stroke="currentColor" stroke-width="2" fill="var(--av-marker)" />
          </svg>
        </button>}
        {ambientDayKey && at && <span class="point-sky"><PointSky point={point} frame={pointFrame} build={point?.seriesBuild ?? forecast?.build ?? null} size={34} /></span>}
        <div class="point-summary-title">
          {place ? (
            <span class="point-summary-name">
              {canRename ? <PlaceName name={place} open={open} onRename={commands.renameSaved} />
                : launchHref ? (
                  <a class="point-place-edit" target="_blank" rel="noopener" href={actionsOff ? undefined : launchHref}
                    role={actionsOff ? 'link' : undefined} tabIndex={actionsOff ? 0 : undefined} aria-disabled={actionsOff ? 'true' : undefined}
                    title={actionsOff ?? place} aria-label={`${place}, open launch page`} onClick={actionsOff ? event => event.preventDefault() : undefined}>
                    <span class="point-summary-place">{place}</span>
                    <Glyph id="external" width={11} height={11} />
                  </a>
                ) : <span class="point-summary-place" title={place}>{place}</span>}
            </span>
          ) : validMs !== null ? <strong>{cardHour(validMs, forecast.timeZone)}</strong> : null}
          {elevation !== null && <span class="point-summary-elev" data-ground={fallback ? '' : undefined}>{ground}</span>}
        </div>
        <span class="point-head-tools">
          {glide && (
            <button type="button" class="point-close" data-point-action="glide" aria-label="Glide" title="Glide from here" onClick={glide}>
              <Glyph id="launch" width={19} height={19} />
            </button>
          )}
          <SaveStar id="point-save" saved={saved} pack={pack} onToggle={commands.toggleSaved} onRetry={commands.retryPacks} />
          <details class="pop point-more" onToggle={event => setMoreOpen(event.currentTarget.open)}>
            <summary class="point-close" aria-label="More" title="More"><Glyph id="ellipsis" width={16} height={16} /></summary>
            <div class="point-more-body pop-body">
              {place && <strong class="point-place-full">{place}</strong>}
              {onSnowglobe && !failed && !outside && !actionsOff && (
                <button type="button" class="point-action" data-point-action="snowglobe" data-dismiss onClick={onSnowglobe}><Glyph id="snowglobe" width={13} height={13} />3D view</button>
              )}
              {POINT_ACTIONS.filter(action => action.inMenu).map(actionButton)}
              <button type="button" id="point-share" class="point-action" data-dismiss onClick={commands.shareView}><Glyph id="share" width={13} height={13} />Share</button>
              <button type="button" id="point-copy" class="point-action" data-dismiss onClick={commands.copyPointCoords}><Glyph id="copy" width={13} height={13} />Copy</button>
              {links ? Object.entries(links).map(([name, link]) => (
                <a key={name} class="point-action" href={link.url} title={link.target} target="_blank" rel="noopener" data-dismiss><Glyph id="external" width={13} height={13} />{name}</a>
              )) : null}
              {saved && pack?.status === 'stopped' ? (
                <button type="button" id="point-unsave" class="point-action" data-dismiss onClick={commands.toggleSaved}><Glyph id="star-outline" width={13} height={13} />Unsave</button>
              ) : null}
            </div>
          </details>
          <button type="button" id="point-close" class="point-close" aria-label="Close point forecast" onClick={commands.closePoint}>
            <Glyph id="close" width={12} height={12} />
          </button>
        </span>
      </header>
      <div class="point-summary-body">
        <WindRose values={values} units={units} sectors={point.site?.wind} sectorsEstimated={point.site?.windEstimated} hazard={hour.hazard} ariaLabel={hour.ariaLabel}
          showSurface={intent.windHeight !== 'surface'} expanded={Boolean(ribbonMounted)} loading={Boolean(ribbonLoading)} onToggle={toggleWind} />
        {failed ? (
          <div class="point-summary-failed" role="status">
            Forecast unavailable
            {miss && at && model && build && frame && (
              <Nearest key={`${at.lat}:${at.lon}:${build}:${frame}`} at={at} model={model} build={build} frame={frame} units={units}
                list={commands.togglePacks} open={destination => { setBack({ from: at, to: destination }); commands.openSite(destination); }} />
            )}
          </div>
        ) : outside ? (
          <div class="point-summary-failed" role="status">{outsideCoverageLabel(model)}</div>
        ) : (
          <div class="point-summary-lines">
            <div class="point-line">
              {values?.cloudBase
                ? <span class="point-line-lead" title={base}><Glyph id="clouds" width={15} height={15} /><span class="sr-only">{base}</span></span>
                : <TermTip term="tol" class="tol-badge" ariaLabel="Top of lift (TOL)"><Glyph id="tol" width={16} height={16} /></TermTip>}
              <Ceiling id="card-terrain" values={values} launch={launchM} pending={launchPending} ground={open ? point.elevationM : null}
                units={units} reference={reference} approx={mslOnly} select={commands.selectReference} />
            </div>
            <div class="point-line">
              <span class="point-line-lead" title="Peak net"><Glyph id="climb" width={15} height={15} /><span class="sr-only">Peak net</span></span>
              <Pill text={formatClimbRate(values?.climbMps ?? null, units).replace('—', '–')} swatch={climbSwatch(values?.climbMps ?? null)} />
              {ridge && (
                <details class="pop point-ridge"
                  onPointerEnter={e => { if (e.pointerType === 'mouse') e.currentTarget.open = true; }}
                  onPointerLeave={e => { if (e.pointerType === 'mouse') e.currentTarget.open = false; }}
                  onFocusIn={e => { if (e.currentTarget.querySelector(':focus-visible')) e.currentTarget.open = true; }}
                  onFocusOut={e => { e.currentTarget.open = false; }}>
                  <summary aria-label={`${ridge} · ${RIDGE_EXPERIMENTAL_LABEL}`}><Glyph id="ridge" width={23} height={18} /></summary>
                  <span class="pop-body">
                    <div><strong>{ridge} · {RIDGE_EXPERIMENTAL_LABEL}</strong></div>
                    <div>{RIDGE_EXPERIMENTAL_NOTE}</div>
                  </span>
                </details>
              )}
            </div>
            {/* The hour's text names the stars or hazard, what limits them and the flags, also for a 0★ hour that draws nothing. */}
            <div class="point-line point-verdict" onClick={() => { if (cue) commands.hint(cue.text); }}>
              {open && values && validMs !== null && child?.manifest.source?.forcingModel && point.parent &&
                <ParentCheck request={{ ...point.parent, child, validMs, cold: loadHeld }} stars={stars} units={units}
                  onClear={clear => setParentClearKey(clear ? parentKey : '')} key={parentKey} />}
              <Verdict stars={stars} visibility={visibility} rough={hour.rough} cueOpen={cueOpen} onToggleCue={() => setCueAt(cueOpen ? '' : cueKey)} />
              {values?.sheared && <ShearBadge />}
              {stars?.boundaryIncomplete && !(parentKey && parentClearKey === parentKey) ? <EdgeBadge compact /> : null}
              {point.airspace && !launchPending
                ? <AirspaceBox airspace={point.airspace} theme={theme} onOpen={actionsOff ? null : openInspector} />
                : !point.airspace && point.airspaceNearby && !launchPending
                  ? <AirspaceNearbyBadge units={units} unknown={point.airspaceNearby === 'unknown'} onOpen={actionsOff ? null : openInspector} />
                  : null}
            </div>
          </div>
        )}
        <div class="point-actions">
          {POINT_ACTIONS.filter(action => !action.inMenu && !action.icon).map(action => actionButton(action.id === 'route' && routeAside.value ? ADD_TO_ROUTE : action))}
          <div class="point-action-icons">{POINT_ACTIONS.filter(action => action.icon).map(actionButton)}</div>
        </div>
      </div>
      {cueOpen && cue ? (
        <div id="point-cue" class="point-cue pop-body" role="region" aria-label={stars && (stars.status === 'hazard' || stars.hazards.length > 0) ? 'Hazard' : 'Caution'} onClick={event => event.stopPropagation()}>
          <strong>{cue.lead}</strong>
          {cue.details.map(item => <span key={item}>{item}</span>)}
          {visibility && <span>{visibility}</span>}
          {!actionsOff ? actionButton(POINT_ACTIONS[0]) : null}
        </div>
      ) : null}
    </section>
    {inspectorOpen && open && at && Inspector ? (
      <Inspector
        at={at}
        title={place || point.location || `${at.lat.toFixed(3)}°, ${at.lon.toFixed(3)}°`}
        elevationM={elevation}
        liftMslM={values?.liftMslM ?? null}
        cloudBase={values?.cloudBase ?? false}
        dryTopMslM={values?.dryTopMslM}
        noLift={values?.noLift}
        windFromDeg={values?.aloft?.fromDeg ?? values?.windFromDeg ?? null}
        levels={point.levels}
        units={units}
        theme={theme}
        onClose={closeInspector}
      />
    ) : null}
    </>
  );
}
