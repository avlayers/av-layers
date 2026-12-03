import type { UnitSystem } from '@av/client';
import { FORECAST_DISCLAIMER } from '@av/contracts/safety';
import { useState } from 'preact/hooks';
import type { AltitudeReference } from '../../layers/registry';
import { cardHour } from '../point/point-card';
import { Glyph } from '../../ui/glyphs';
import { triangleKind, type Turnpoint } from './route-model';
import { RouteProfileChart, type RouteProfile } from './route-profile';
import type { RouteFormat, Waypoint } from './route-export';

export type { RouteProfile };

interface RouteActions {
  undo(): void;
  draw(): void;
  closeLoop(): void;
  reverse(): void;
  reset(): void;
  speed(step: number): void;
  scrub(atM: number | null): void;
  close(): void;
  hint(text: string): void;
  link(): string;
  /** The turnpoints with names and ground heights, for export. */
  waypoints(): Promise<Waypoint[]>;
}

interface StripProps {
  readonly points: readonly Turnpoint[];
  readonly profile: RouteProfile | null;
  readonly loading: boolean;
  readonly speedKmh: number;
  readonly units: UnitSystem;
  readonly reference: AltitudeReference;
  readonly timeZone: string;
  readonly drawing: boolean;
  readonly canUndo: boolean;
  readonly actions: RouteActions;
}

/** Downloads the route as `format`, loading the export chunk on first use. */
async function saveAs(format: RouteFormat, actions: RouteActions): Promise<void> {
  const points = actions.waypoints(), { download, routeFile } = await import('./route-export');
  download(routeFile(format, await points));
}
const ICONS = {
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  draw: 'M4 20c3-1 4-5 7-6s5 2 9-3M15 5l4 4',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2'
} as const;

function Icon({ d }: { d: string }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={d} /></svg>;
}

const closeMenu = (event: Event) => { const menu = (event.currentTarget as HTMLElement).closest('details'); if (menu) menu.open = false; };
const distanceText = (m: number, units: UnitSystem) => units === 'imperial' ? `${(m / 1609.344).toFixed(1)} mi` : `${(m / 1000).toFixed(1)} km`;
const speedText = (kmh: number, units: UnitSystem) => units === 'imperial' ? `${Math.round(kmh / 1.609344)} mph` : `${kmh} km/h`;

/** The planner's strip: distance and times, the tools, and the profile along the route. */
export function RouteStrip(props: StripProps) {
  const { profile, units, actions } = props;
  const [collapsed, setCollapsed] = useState(false);
  const fresh = profile && profile.points === props.points ? profile : null;
  const length = fresh?.cumulative.at(-1) ?? null;
  const triangle = triangleKind(props.points);
  const times = fresh ? `${cardHour(fresh.startMs, props.timeZone)} → ${cardHour(fresh.startMs + (length ?? 0) / fresh.speedMps * 1000, props.timeZone)}` : '';
  return (
    <section id="route-strip" class={collapsed ? 'glass is-collapsed' : 'glass'} aria-label="Route" data-loading={props.loading ? 'true' : undefined}>
      {/* The head sits at the bottom of a bottom-anchored strip, so collapsing or drawing never moves a control. */}
      <div id="route-profile" class="route-body" hidden={collapsed}>
        {fresh ? <RouteProfileChart profile={fresh} units={units} reference={props.reference} timeZone={props.timeZone} onScrub={actions.scrub} />
          : <div class="route-profile is-empty" aria-busy="true" />}
        {props.drawing ? <p class="route-note" role="status">Draw the route with one stroke</p> : null}
      </div>
      <p class="route-fine" title={FORECAST_DISCLAIMER}>{`Not a flight plan · model estimate, still air, ${speedText(props.speedKmh, units)}`}</p>
      <header class="route-head">
        <button type="button" class="route-summary" aria-expanded={!collapsed} aria-controls="route-profile"
          aria-label={`${collapsed ? 'Show' : 'Hide'} the profile: ${length === null ? 'loading' : distanceText(length, units)}${times ? `, ${times.replace('→', 'to')}` : ''}`}
          title={collapsed ? 'Show the profile' : 'Hide the profile'} onClick={() => setCollapsed(!collapsed)}>
          <span class="route-distance">{length === null ? '…' : distanceText(length, units)}</span>
          {times ? <span class="route-times">{times}</span> : null}
          {triangle ? <span class="route-triangle">{triangle === 'FAI' ? 'FAI △' : '△'}</span> : null}
        </button>
        <span class="route-tools">
          <button type="button" class="route-tool is-wide" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!props.canUndo} onClick={actions.undo}><Icon d={ICONS.undo} /></button>
          <button type="button" class="route-tool is-wide" aria-label="Draw" title="Draw the route" aria-pressed={props.drawing} onClick={actions.draw}><Icon d={ICONS.draw} /></button>
          <XcTrack actions={actions} />
          <details id="route-more" class="pop route-menu">
            <summary class="route-tool" aria-label="More route tools" title="More"><Icon d={ICONS.more} /></summary>
            <div class="route-pop">
              <div class="route-row is-narrow">
                <button type="button" disabled={!props.canUndo} onClick={event => { closeMenu(event); actions.undo(); }}>Undo</button>
                <button type="button" onClick={event => { closeMenu(event); actions.draw(); }}>Draw</button>
              </div>
              <div class="route-speed">
                <button type="button" aria-label="Slower" onClick={() => actions.speed(-1)}>−</button>
                <span>{speedText(props.speedKmh, units)}</span>
                <button type="button" aria-label="Faster" onClick={() => actions.speed(1)}>+</button>
              </div>
              <div class="route-row">
                <button type="button" onClick={event => { closeMenu(event); actions.closeLoop(); }}>Close loop</button>
                <button type="button" onClick={event => { closeMenu(event); actions.reverse(); }}>Reverse</button>
                <button type="button" onClick={event => { closeMenu(event); actions.reset(); }}>Reset</button>
              </div>
              <hr />
              <div class="route-row" role="group" aria-label="Download">
                {(['xctsk', 'cup', 'gpx', 'kml'] as const).map(format => (
                  <button key={format} type="button" title={`Download .${format}`} onClick={event => { closeMenu(event); void saveAs(format, actions); }}>{`.${format}`}</button>
                ))}
              </div>
              <button type="button" onClick={event => {
                closeMenu(event);
                void navigator.clipboard?.writeText(actions.link()).then(() => actions.hint('Link copied'), () => actions.hint('Couldn\'t copy the link'));
              }}>Copy link</button>
            </div>
          </details>
          <button type="button" class="route-tool" aria-label="Close the route" title="Close" onClick={actions.close}><Glyph id="close" width={12} height={12} /></button>
        </span>
      </header>
    </section>
  );
}

/** XCTrack: on a desktop the QR to scan; on a phone the app link and the file first, the QR on request. */
function XcTrack({ actions }: { actions: RouteActions }) {
  const [qr, setQr] = useState<string | null>(null), [link, setLink] = useState<string | null>(null);
  const fine = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches;
  const prepare = async (withQr: boolean) => {
    const waypoints = actions.waypoints(), { xctrackLink, xctrackQrSvg } = await import('./route-export'), points = await waypoints;
    setLink(xctrackLink(points));
    if (withQr) setQr(xctrackQrSvg(points) ?? '');
  };
  return (
    <details id="route-xctrack" class="pop route-menu" onToggle={event => { if ((event.currentTarget as HTMLDetailsElement).open) { setQr(null); void prepare(fine); } }}>
      <summary class="route-tool route-xctrack" title="Send to XCTrack">XCTrack</summary>
      <div class="route-pop route-xctrack-pop">
        {qr ? <img class="route-qr" alt="XCTrack task QR code" width="184" height="184" src={`data:image/svg+xml;utf8,${encodeURIComponent(qr)}`} />
          : qr === '' ? <p class="route-pop-note">Too many turnpoints for a QR code</p> : null}
        {fine && qr ? <p class="route-pop-note">Scan in XCTrack</p> : null}
        {!fine && link ? <a class="route-pop-action" href={link} target="_blank" rel="noopener noreferrer">Open in XCTrack</a> : null}
        <button type="button" class="route-pop-action" onClick={() => void saveAs('xctsk', actions)}>Download .xctsk</button>
        {!fine && qr === null ? <button type="button" class="route-pop-action" onClick={() => void prepare(true)}><Icon d={ICONS.qr} /> QR code</button> : null}
      </div>
    </details>
  );
}
