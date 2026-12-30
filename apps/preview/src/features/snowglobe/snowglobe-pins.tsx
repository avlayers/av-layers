import { formatAltitude, outsideCoverageLabel, type DisplayUnits, type PointCardStars } from '@av/client';
import { compassPoint, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import type { ComponentChildren, RefObject } from 'preact';
import type { SnowglobeGlideState } from '../../app/snowglobe-state';
import { distanceText, formatClearance } from '../../ui/distance';
import { Glyph, type GlyphId } from '../../ui/glyphs';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { EdgeBadge, ShearBadge, TierPill, Verdict } from '../point/point-widgets';
import { windSwatch, type Swatch } from '../point/tier-colours';
import type { SnowglobeAnchors, SnowglobeRouteTurnpoint } from './snowglobe-gl';
import type { SnowglobeLaunchPoi } from './snowglobe-tiles';

interface CreditSegment { readonly text: string; readonly href?: string }

const SAFE_ANCHOR_RE = /<a\s+[^>]*href="([^"<>\s]+)"[^>]*>([^<]{1,120})<\/a>/gi;
const ENTITY_RE = /&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-zA-Z0-9]+));/g;
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", copy: '©', ndash: '–', mdash: '—', nbsp: ' '
};
const validCodePoint = (cp: number): boolean => cp >= 32 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff);

function decodeHtmlEntities(input: string): string {
  return input.replace(ENTITY_RE, (full, dec?: string, hex?: string, named?: string) => {
    if (dec) { const cp = Number.parseInt(dec, 10); return validCodePoint(cp) ? String.fromCodePoint(cp) : full; }
    if (hex) { const cp = Number.parseInt(hex, 16); return validCodePoint(cp) ? String.fromCodePoint(cp) : full; }
    return named ? (NAMED_ENTITIES[named.toLowerCase()] ?? full) : full;
  });
}

function safeHttpsHref(raw: string): string | null {
  try {
    const u = new URL(decodeHtmlEntities(raw));
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

/** Parses attribution HTML into plain-text segments and validated `https:` links without `innerHTML` or double-escaping. */
export function parseCreditSegments(rawHtml: string): readonly CreditSegment[] {
  const creditHtml = rawHtml.trim().slice(0, 400);
  if (!creditHtml) return [];
  const out: CreditSegment[] = [];
  let last = 0;
  for (const match of creditHtml.matchAll(SAFE_ANCHOR_RE)) {
    const idx = match.index ?? 0;
    if (idx > last) { const text = decodeHtmlEntities(creditHtml.slice(last, idx)); if (text) out.push({ text }); }
    const label = decodeHtmlEntities(match[2]!), href = safeHttpsHref(match[1]!);
    if (label) out.push(href ? { text: label, href } : { text: label });
    last = idx + match[0].length;
  }
  if (last < creditHtml.length) { const tail = decodeHtmlEntities(creditHtml.slice(last)); if (tail) out.push({ text: tail }); }
  return out;
}

function renderCreditNodes(rawHtml: string): ComponentChildren[] {
  return parseCreditSegments(rawHtml).map((seg, idx) =>
    seg.href ? <a key={idx} href={seg.href} target="_blank" rel="noopener noreferrer">{seg.text}</a> : seg.text
  );
}

interface SnowglobePinDom {
  readonly compass: Array<HTMLSpanElement | null>;
  readonly rungs: Array<HTMLDivElement | null>;
  readonly pois: Array<HTMLButtonElement | null>;
  readonly poiPickIdx: number[];
  readonly turnpoints: Array<HTMLButtonElement | null>;
  readonly tpPickIdx: number[];
  readonly airspaces: Array<HTMLDivElement | null>;
  valleyLz: HTMLDivElement | null;
  liftPin: HTMLDivElement | null;
  lclPin: HTMLDivElement | null;
  arrivalPin: HTMLDivElement | null;
}

export const createSnowglobePinDom = (): SnowglobePinDom => ({
  compass: [null, null, null, null],
  rungs: [null, null, null],
  pois: [null, null, null, null, null, null, null, null],
  poiPickIdx: [-1, -1, -1, -1, -1, -1, -1, -1],
  turnpoints: [null, null, null, null, null, null],
  tpPickIdx: [-1, -1, -1, -1, -1, -1],
  airspaces: [null, null, null],
  valleyLz: null,
  liftPin: null,
  lclPin: null,
  arrivalPin: null
});

const placeAt = (el: HTMLElement, x: number, y: number) => {
  if (el.hidden) el.hidden = false;
  const sx = `${x.toFixed(2)}px`, sy = `${y.toFixed(2)}px`;
  if (el.style.getPropertyValue('--sg-x') !== sx) el.style.setProperty('--sg-x', sx);
  if (el.style.getPropertyValue('--sg-y') !== sy) el.style.setProperty('--sg-y', sy);
};

/** Imperative rAF fast-path updating GPU `translate3d` coordinates and visibility on projected 3D pins. */
export function syncSnowglobePins(dom: SnowglobePinDom, a: SnowglobeAnchors, units: DisplayUnits, pois: readonly SnowglobeLaunchPoi[]): void {
  const placeEl = (el: HTMLElement | null, pt: { readonly x: number; readonly y: number; readonly visible: boolean } | null, show = true) => {
    if (!el) return;
    if (!pt || !pt.visible || !show) { if (!el.hidden) el.hidden = true; }
    else placeAt(el, pt.x, pt.y);
  };

  for (let i = 0; i < 4; i++) placeEl(dom.compass[i] ?? null, a.compass[i] ?? null);

  const unitLab = windSpeedUnitLabel(units);
  for (let i = 0; i < 3; i++) {
    const el = dom.rungs[i] ?? null, r = a.windRungs[i];
    if (!el) continue;
    if (!r) { if (!el.hidden) el.hidden = true; continue; }
    placeAt(el, r.x, r.y);
    if (el.dataset.tier !== r.tier) el.dataset.tier = r.tier;
    const sw = windSwatch(r.speedMps);
    if (sw && el.style.getPropertyValue('--swatch-bg') !== sw.bg) el.style.setProperty('--swatch-bg', sw.bg);
    const fromDeg = ((Math.atan2(-r.u, -r.v) * 180) / Math.PI + 360) % 360;
    const nextText = `${formatAltitude(r.altitudeM, units)} MSL · ${compassPoint(fromDeg)} ${displayedWindSpeed(r.speedMps, units)} ${unitLab}`;
    if (el.lastElementChild && el.lastElementChild.textContent !== nextText) el.lastElementChild.textContent = nextText;
  }

  placeEl(dom.liftPin, a.lift, Boolean(dom.liftPin?.dataset.ready));
  placeEl(dom.lclPin, a.lcl, Boolean(dom.lclPin?.dataset.ready));
  placeEl(dom.arrivalPin, a.glideArrival, Boolean(dom.arrivalPin?.dataset.ready));

  const lzEl = dom.valleyLz;
  if (lzEl) {
    const lz = a.valleyLz;
    if (!lz) {
      if (!lzEl.hidden) lzEl.hidden = true;
    } else {
      placeAt(lzEl, lz.x, lz.y);
      if (lzEl.dataset.tier !== lz.tier) lzEl.dataset.tier = lz.tier;
      if (lzEl.hasAttribute('data-strong') !== lz.strong) lzEl.toggleAttribute('data-strong', lz.strong);
      const sw = windSwatch(lz.speedMps);
      if (sw && lzEl.style.getPropertyValue('--swatch-bg') !== sw.bg) lzEl.style.setProperty('--swatch-bg', sw.bg);
      const fromDeg = ((Math.atan2(-lz.u, -lz.v) * 180) / Math.PI + 360) % 360;
      const text = `LZ · ${compassPoint(fromDeg)} ${displayedWindSpeed(lz.speedMps, units)} ${unitLab}`;
      if (lzEl.lastElementChild && lzEl.lastElementChild.textContent !== text) lzEl.lastElementChild.textContent = text;
    }
  }

  for (let i = 0; i < 3; i++) {
    const asEl = dom.airspaces[i] ?? null, item = a.airspaces[i];
    if (!asEl) continue;
    if (!item) { if (!asEl.hidden) asEl.hidden = true; continue; }
    placeAt(asEl, item.x, item.y);
    if (asEl.dataset.kind !== item.kind) asEl.dataset.kind = item.kind;
    if (asEl.hasAttribute('data-clip') !== item.clips) asEl.toggleAttribute('data-clip', item.clips);
    if (asEl.lastElementChild && asEl.lastElementChild.textContent !== item.label) asEl.lastElementChild.textContent = item.label;
  }

  for (let i = 0; i < 6; i++) {
    const tpBtn = dom.turnpoints[i] ?? null, item = a.turnpoints[i];
    if (!tpBtn) continue;
    if (!item) { if (!tpBtn.hidden) tpBtn.hidden = true; dom.tpPickIdx[i] = -1; continue; }
    placeAt(tpBtn, item.x, item.y);
    dom.tpPickIdx[i] = item.idx;
    const pressed = item.active ? 'true' : 'false';
    if (tpBtn.getAttribute('aria-pressed') !== pressed) tpBtn.setAttribute('aria-pressed', pressed);
    if (tpBtn.textContent !== item.label) { tpBtn.textContent = item.label; tpBtn.setAttribute('aria-label', item.label); }
  }

  for (let i = 0; i < 8; i++) {
    const btn = dom.pois[i] ?? null, item = a.pois[i], poi = item ? pois[item.idx] : undefined;
    if (!btn) continue;
    if (!item || !poi) { if (!btn.hidden) btn.hidden = true; dom.poiPickIdx[i] = -1; continue; }
    placeAt(btn, item.x, item.y);
    dom.poiPickIdx[i] = item.idx;
    if (btn.getAttribute('aria-label') !== poi.name) {
      btn.title = poi.name !== poi.shortName ? poi.name.slice(0, 40) : '';
      btn.setAttribute('aria-label', poi.name);
    }
    if (btn.lastElementChild && btn.lastElementChild.textContent !== poi.shortName) btn.lastElementChild.textContent = poi.shortName;
  }
}

export function SnowglobePins(props: {
  readonly dom: SnowglobePinDom;
  readonly liftLabel: string | null;
  readonly lclLabel: string | null;
  readonly climbText: string | null;
  readonly climbBg: string | undefined;
  readonly ceilingIsBase: boolean;
  readonly activeGlide: SnowglobeGlideState | null;
  readonly arrivalReady: boolean;
  readonly arrivalLowThreshold: number;
  readonly units: DisplayUnits;
  readonly onSelectTurnpoint: (idx: number) => void;
  readonly onSelectPoi: (poiIdx: number) => void;
}) {
  const { dom, liftLabel, lclLabel, climbText, climbBg, ceilingIsBase, activeGlide, arrivalReady, arrivalLowThreshold, units, onSelectTurnpoint, onSelectPoi } = props;
  const arrM = activeGlide?.arrivalM ?? null;
  return (
    <div class="sg-hud-pins">
      {(['N', 'E', 'S', 'W'] as const).map((label, idx) => (
        <span key={label} ref={el => { dom.compass[idx] = el; }} hidden aria-hidden="true" class="sg-compass" data-north={label === 'N' ? '' : undefined}>{label}</span>
      ))}
      {([0, 1, 2] as const).map(idx => (
        <div key={idx} ref={el => { dom.rungs[idx] = el; }} hidden aria-hidden="true" class="sg-rung"><i class="sg-rung-dot" aria-hidden="true" /><span /></div>
      ))}
      {([0, 1, 2, 3, 4, 5] as const).map(slot => (
        <button key={`tp${slot}`} ref={el => { dom.turnpoints[slot] = el; }} type="button" hidden class="sg-tp" onClick={() => { const idx = dom.tpPickIdx[slot] ?? -1; if (idx >= 0) onSelectTurnpoint(idx); }} />
      ))}
      {([0, 1, 2, 3, 4, 5, 6, 7] as const).map(slot => (
        <button key={slot} ref={el => { dom.pois[slot] = el; }} type="button" hidden class="sg-poi" onClick={() => { const pIdx = dom.poiPickIdx[slot] ?? -1; if (pIdx >= 0) onSelectPoi(pIdx); }}>
          <Glyph id="launch" width={11} height={11} /><span />
        </button>
      ))}
      {([0, 1, 2] as const).map(slot => (
        <div key={`as${slot}`} ref={el => { dom.airspaces[slot] = el; }} hidden class="sg-airspace">
          <Glyph id="no-go" width={11} height={11} class="sg-as-nogo" /><Glyph id="warn" width={11} height={11} class="sg-as-warn" /><span />
        </div>
      ))}
      <div ref={el => { dom.valleyLz = el; }} hidden class="sg-lz">
        <i class="sg-rung-dot" aria-hidden="true" /><Glyph id="warn" width={11} height={11} class="sg-lz-warn" /><span />
      </div>
      <div ref={el => { dom.liftPin = el; }} hidden aria-hidden="true" data-ready={liftLabel && !ceilingIsBase ? '1' : undefined} class="sg-pin sg-pin-lift" style={{ '--sg-climb': climbBg }}>
        <span>TOL</span><strong>{liftLabel ?? ''}{climbText ? ` · ${climbText}` : ''}</strong>
      </div>
      <div ref={el => { dom.lclPin = el; }} hidden aria-hidden="true" data-ready={lclLabel ? '1' : undefined} class="sg-pin sg-pin-lcl">
        <span>Base</span><strong>{lclLabel ?? ''}{ceilingIsBase && climbText ? ` · ${climbText}` : ''}</strong>
      </div>
      <div ref={el => { dom.arrivalPin = el; }} hidden aria-hidden="true" data-ready={arrivalReady ? '1' : undefined} class="sg-pin sg-pin-arrival" data-low={arrM !== null && arrM < arrivalLowThreshold ? '' : undefined}>
        <Glyph id="warn" width={11} height={11} class="sg-arr-warn" />
        {arrM !== null ? <span>Arrival</span> : null}
        <strong>{arrM !== null ? `${formatClearance(Math.max(0, arrM), units)} AGL` : (activeGlide?.missing ?? '')}</strong>
      </div>
    </div>
  );
}

function DockBtn({ pressed, label, text, glyph, w = 17, h = 17, stroke, onClick }: {
  readonly pressed: boolean; readonly label: string; readonly text: string; readonly glyph: GlyphId;
  readonly w?: number; readonly h?: number; readonly stroke?: string; readonly onClick: () => void;
}) {
  return (
    <button type="button" class="sg-dock-btn" aria-pressed={pressed} aria-label={label} title={label} onClick={onClick}>
      <Glyph id={glyph} width={w} height={h} {...(stroke ? { stroke } : {})} />
      <span>{text}</span>
    </button>
  );
}

export function SnowglobeDock(props: {
  readonly showLift: boolean; readonly onToggleLift: () => void;
  readonly showClouds: boolean; readonly onToggleClouds: () => void;
  readonly showWind: boolean; readonly onToggleWind: () => void;
  readonly showRidge: boolean; readonly onToggleRidge: () => void;
  readonly showGlide: boolean; readonly onToggleGlide: () => void;
  readonly showAirspace: boolean; readonly onToggleAirspace: () => void;
}) {
  return (
    <div class="sg-dock glass" role="group" aria-label="3D layers">
      <DockBtn pressed={props.showLift} label="Top of lift" text="Lift" glyph="lift" onClick={props.onToggleLift} />
      <DockBtn pressed={props.showClouds} label="Clouds" text="Clouds" glyph="clouds" onClick={props.onToggleClouds} />
      <DockBtn pressed={props.showWind} label="Wind" text="Wind" glyph="wind" onClick={props.onToggleWind} />
      <DockBtn pressed={props.showRidge} label="Ridge lift" text="Ridge" glyph="ridge" w={19} h={15} onClick={props.onToggleRidge} />
      <DockBtn pressed={props.showGlide} label="Glide" text="Glide" glyph="launch" stroke="currentColor" onClick={props.onToggleGlide} />
      {AIRSPACE_TAG !== '' ? <DockBtn pressed={props.showAirspace} label="Airspace" text="Airspace" glyph="airspace" onClick={props.onToggleAirspace} /> : null}
    </div>
  );
}

export function SnowglobeHeader(props: {
  readonly headRef: RefObject<HTMLElement>;
  readonly backBtnRef: RefObject<HTMLButtonElement>;
  readonly onClose: () => void;
  readonly onShare: () => void;
  readonly placeTitle: string;
  readonly groundText: string | null;
  readonly modelLabel: string | null;
  readonly modelId: Parameters<typeof outsideCoverageLabel>[0];
  readonly isOffline: boolean;
  readonly runAge: string | null;
  readonly isLateRun: boolean;
  readonly busy: boolean;
  readonly expired: boolean;
  readonly outsideHere: boolean;
  readonly forecastMissing: boolean;
  readonly onRetryForecast: () => void;
  readonly routePlan: { readonly turnpoints: ReadonlyArray<SnowglobeRouteTurnpoint & { readonly frameId: string | null; readonly blocked: boolean }>; readonly totalM: number } | null;
  readonly activeTp: (SnowglobeRouteTurnpoint & { readonly frameId: string | null; readonly blocked: boolean }) | null;
  readonly routeIdx: number;
  readonly routeTpUnreached: boolean;
  readonly onStepTurnpoint: (delta: number) => void;
  readonly stars: PointCardStars | null;
  readonly rough: boolean;
  readonly visibility: string | null;
  readonly cueText: string | null;
  readonly assessmentPending: boolean;
  readonly sheared: boolean;
  readonly windText: string | null;
  readonly windTitle: string | undefined;
  readonly windSw: Swatch | null;
  readonly showGlide: boolean;
  readonly glideRatio: number;
  readonly activeGlide: SnowglobeGlideState | null;
  readonly onCycleGlideRatio: () => void;
  readonly canGlideFromTol: boolean;
  readonly glideFromTol: boolean;
  readonly onToggleGlideFromTol: () => void;
  readonly onClearGlideTarget: () => void;
  readonly climbText: string | null;
  readonly climbSw: Swatch | null;
  readonly ceilingIsBase: boolean;
  readonly lclLabel: string | null;
  readonly liftLabel: string | null;
  readonly showRidgeWarn: boolean;
  readonly showAirspaceWarn: boolean;
  readonly units: DisplayUnits;
}) {
  const { activeTp, routePlan, activeGlide, units } = props;
  return (
    <header ref={props.headRef} class="sg-head glass">
      <button ref={props.backBtnRef} type="button" class="sg-back" aria-label="Back to map" title="Back to map" onClick={props.onClose}>
        <Glyph id="back" width={19} height={19} />
      </button>
      <div class="sg-title">
        <div class="sg-place-row">
          {props.placeTitle ? <strong class="sg-place">{props.placeTitle}</strong> : null}
          {props.groundText ? <span class="sg-elev">{props.groundText}</span> : null}
          {props.modelLabel ? <span class="sg-elev">{props.modelLabel}</span> : null}
          {props.isOffline ? <span class="sg-elev sg-offline" role="img" aria-label="Offline" title="Offline"><Glyph id="no-signal" width={11} height={11} /></span> : null}
          {props.runAge && !props.expired ? <span class="sg-elev sg-run-age" data-late={props.isLateRun ? '' : undefined}>{props.runAge}</span> : null}
          {props.busy ? <span class="sg-status" role="status" aria-label="Loading"><Glyph id="busy" width={12} height={12} /></span> : null}
        </div>
        <div class="sg-metrics" role="group" aria-label="Launch metrics">
          {routePlan && routePlan.turnpoints.length >= 2 && activeTp ? (
            <>
              <button type="button" class="sg-chip sg-chip-btn" aria-label="Previous turnpoint" title="Previous turnpoint" onClick={() => props.onStepTurnpoint(-1)}>
                <Glyph id="back" width={12} height={12} />
              </button>
              <span class={`sg-chip ${activeTp.frameId ? 'sg-chip-route' : 'sg-chip-warn'}`}>
                {`${activeTp.label} ${Math.min(props.routeIdx + 1, routePlan.turnpoints.length)}/${routePlan.turnpoints.length} · ${activeTp.frameId ? distanceText(routePlan.totalM, units) : '—'}`}
              </span>
              <button type="button" class="sg-chip sg-chip-btn" aria-label="Next turnpoint" title="Next turnpoint" onClick={() => props.onStepTurnpoint(1)}>
                <Glyph id="back" width={12} height={12} class="sg-next-glyph" />
              </button>
            </>
          ) : null}
          {props.routeTpUnreached ? <span class="sg-chip sg-chip-warn">{activeTp?.blocked ? 'Not reached' : 'Outside coverage'}</span> : null}
          {props.expired ? <span class="sg-chip sg-chip-warn">Expired</span> : null}
          {props.outsideHere ? <span class="sg-chip sg-chip-warn">{outsideCoverageLabel(props.modelId)}</span> : null}
          {props.forecastMissing ? (
            <>
              <span class="sg-chip sg-chip-warn">No forecast</span>
              <button type="button" class="sg-chip sg-chip-btn" aria-label="Retry" title="Retry" onClick={props.onRetryForecast}>
                <Glyph id="retry" width={11} height={11} />
              </button>
            </>
          ) : null}
          {!props.routeTpUnreached && props.stars ? <Verdict stars={props.stars} visibility={props.visibility} rough={props.rough} cue={props.cueText} /> : props.assessmentPending ? <span class="sg-chip" role="img" aria-label="Unchecked" title="Unchecked">?</span> : null}
          {!props.routeTpUnreached && props.sheared ? <ShearBadge /> : null}
          {!props.routeTpUnreached && props.stars?.boundaryIncomplete ? <EdgeBadge compact /> : null}
          {!props.expired && !props.routeTpUnreached && props.windText ? <span title={props.windTitle}><TierPill text={props.windText} swatch={props.windSw} /></span> : null}
          {!props.expired && !props.routeTpUnreached && props.showGlide ? (
            <>
              <button type="button" class="sg-chip sg-chip-btn" aria-label={`Glide ratio ${props.glideRatio}:1${activeGlide?.mode === 'Still air' ? ', Still air' : ''}`} title="Glide ratio" onClick={props.onCycleGlideRatio}>
                {`${props.glideRatio}:1${activeGlide?.mode === 'Still air' ? ' · Still air' : ''}`}
              </button>
              {props.canGlideFromTol ? (
                <button type="button" class="sg-chip sg-chip-btn" aria-pressed={props.glideFromTol} aria-label="TOL, top of lift" title="Top of lift" onClick={props.onToggleGlideFromTol}>TOL</button>
              ) : null}
              {activeGlide?.to ? (
                <>
                  {activeGlide.distanceM !== null ? <span class="sg-chip">{distanceText(activeGlide.distanceM, units)}</span> : null}
                  {activeGlide.arrivalM !== null ? <span class="sg-chip sg-chip-glide">{`${formatClearance(Math.max(0, activeGlide.arrivalM), units)} AGL`}</span> : activeGlide.missing ? <span class="sg-chip sg-chip-warn">{activeGlide.missing}</span> : null}
                  <button type="button" class="sg-chip sg-chip-btn sg-chip-clear" aria-label="Clear arrival" title="Clear arrival" onClick={props.onClearGlideTarget}>
                    <Glyph id="close" width={9} height={9} />
                  </button>
                </>
              ) : null}
            </>
          ) : !props.expired && !props.routeTpUnreached ? (
            <>
              {props.climbText ? <TierPill text={props.climbText} swatch={props.climbSw} /> : null}
              {props.ceilingIsBase && props.lclLabel ? <span class="sg-chip sg-chip-lift">Base {props.lclLabel}</span> : props.liftLabel ? <span class="sg-chip sg-chip-lift">TOL {props.liftLabel}</span> : null}
            </>
          ) : null}
          {props.showRidgeWarn ? <span class="sg-chip sg-chip-warn" role="img" aria-label="Ridge didn't load" title="Ridge didn't load"><Glyph id="ridge" width={14} height={11} />?</span> : null}
          {props.showAirspaceWarn ? <span class="sg-chip sg-chip-warn" role="img" aria-label="Airspace didn't load" title="Airspace didn't load"><Glyph id="airspace" width={12} height={12} />?</span> : null}
        </div>
      </div>
      <button type="button" class="sg-share" aria-label="Share" title="Share" onClick={props.onShare}>
        <Glyph id="share" width={18} height={18} />
      </button>
    </header>
  );
}

export function SnowglobeCredits(props: {
  readonly creditRef?: RefObject<HTMLParagraphElement>;
  readonly modelCredit: string | undefined;
  readonly credits: readonly string[];
  readonly hasCatalogSite: boolean;
  readonly showOpenAip: boolean;
}) {
  return (
    <p ref={props.creditRef} class="sg-credit">
      <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener noreferrer">© Mapterhorn</a>
      {props.modelCredit ? <span> · {renderCreditNodes(props.modelCredit)}</span> : null}
      {props.credits.map((c, idx) => <span key={idx}> · {renderCreditNodes(c)}</span>)}
      {props.hasCatalogSite ? (
        <span>
          {' · '}<a href="https://www.paragliding.earth/" target="_blank" rel="noopener noreferrer">ParaglidingEarth</a>
          {' (CC BY-SA 3.0) · '}<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>
        </span>
      ) : null}
      {props.showOpenAip ? <span>{' · '}<a href="https://www.openaip.net" target="_blank" rel="noopener noreferrer">openAIP (CC BY-NC 4.0)</a></span> : null}
    </p>
  );
}
