/** The layer picker: one coloured layer, any number of overlays, and the map style. */
import { blank, worstLack, type MapItem, type Reading } from '@av/feed';
import { mix } from '@av/air/math';
import { land, type LandName } from '@av/tokens';
import { Icon, Segments, Slider, spoken, Svg, Toggle } from '@av/ui';
import { forecastPlace } from '../core/bars.ts';
import { fullHour, msOf } from '../core/clock.ts';
import { chosen, viewFeed } from '../core/feed.ts';
import { runAt } from '../core/forecast.ts';
import { render } from '../core/frames.ts';
import { whyMissing, type Lack } from '../core/lack.ts';
import { middle, OPACITY, OVERLAYS, S, type Overlay } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { viewArea } from '../core/view.ts';
import { XC_SHAPES, XC_WING_OPTIONS, XC_WINDOWS } from '../core/xc-wings.ts';
import { layerReading, windArea, xcDayAt, xcHour } from '../map/fields.ts';
import { isTooWide } from '../map/launches.ts';
import { COLOURS, LAYERS, type Colour } from '../map/layers.ts';
import { readMap } from '../map/loading.ts';
import { canDraw, OVERLAY_INFO, overlayLack } from '../map/overlays.ts';
import { mapStyles } from '../map/photo.ts';
import { mapHour } from '../map/tools.ts';
import { isMapHidden, pickerHeight } from '../parts/pane/index.ts';
import type { PaneView } from '../parts/panes.ts';
import { fadeTo } from './commands.ts';
import { here, type Here } from './here.ts';
import { Models } from './Models.tsx';
import { layerThumb } from './thumbs/layers.ts';
import { overlayThumb } from './thumbs/overlays.ts';
import { WindStyles } from './WindStyles.tsx';

/** For screen readers: a layer, and why it is not on the map. */
const withLack = (name: string, missing: Lack | null): string =>
  missing ? `${name}, ${missing.name.toLowerCase()}` : name;

/* ---- the coloured layer ---- */
interface LayerProps {
  readonly id: Colour;
  readonly isOpen: boolean;
  /** The place of its picture. */
  readonly now: Here | null;
}
function layerLack(id: Colour, isOpen: boolean): Lack | null {
  if (isOpen && !isMapHidden()) return whyMissing(layerReading(id));
  const { box, step } = viewArea();
  const ms = msOf(id === 'xc' ? xcHour() : mapHour());
  let item: MapItem = 'wind';
  if (id !== 'speed') item = id === 'top' && S.above ? 'rise' : id;
  const height = id === 'speed' ? S.map.height : undefined;
  const day = id === 'xc' && S.xc.window === 'day' ? xcDayAt(xcHour()) : undefined;
  return whyMissing(viewFeed().layerLack(item, ms, box, chosen(), step, height, day));
}
function LayerButton({ id, isOpen, now }: LayerProps) {
  const { name, short = name } = LAYERS[id];
  const missing = layerLack(id, isOpen);
  return (
    <button
      aria-pressed={isOpen}
      aria-label={withLack(name, missing)}
      data-act={`layer:${id}`}
      data-blank={missing ? '' : undefined}
    >
      <i>
        {now && <Svg of={layerThumb(id, now.assessment, now.spot)} />}
        {missing && (
          <em>
            <Icon id={missing.icon} size="xs" />
          </em>
        )}
      </i>
      <span>{short}</span>
    </button>
  );
}
const cap = <T extends string>(ids: readonly T[]) =>
  ids.map(value => ({ value, show: value[0]!.toUpperCase() + value.slice(1) }));
const SHAPES = cap(XC_SHAPES);
const WINDOWS = cap(XC_WINDOWS);
const XcOptions = () => (
  <div class="xc-options" role="group" aria-label="XC reach options">
    <div>
      <Segments act="xc-shape:" label="Task shape" value={S.xc.shape} options={SHAPES} />
      <Segments act="xc-win:" label="Time window" value={S.xc.window} options={WINDOWS} />
    </div>
    <div>
      <Segments act="xc-polar:" label="Wing class" value={S.xc.polar} options={XC_WING_OPTIONS} />
      <Toggle act="xc-haz" label="Hazards: hazard hatching" on={S.xc.hatches}>
        Hazards
      </Toggle>
    </div>
  </div>
);
const FADE_STEP = 0.1;
slider('fade', {
  move({ x }) {
    fadeTo(mix(...OPACITY, x));
    render();
  },
  step: by => fadeTo(S.map.opacity + by * FADE_STEP)
});

/* ---- overlays ---- */
function overlayButtonLack(id: Overlay, isOn: boolean): Reading<never> | null {
  if (isOn && canDraw(id) && !isMapHidden()) return overlayLack(id);
  const f = viewFeed();
  if (id === 'launches') return isTooWide() || f.online ? null : blank('offline');
  const { box, step } = id === 'wind' ? windArea() : viewArea();
  const choice = chosen();
  if (id === 'meeting' || id === 'pressure') return f.layerLack(id, fullHour(mapHour()), box, choice, step);
  const ms = msOf(mapHour());
  const ask = (item: MapItem, h?: typeof S.map.height) => f.layerLack(item, ms, box, choice, step, h);
  if (id === 'rain') return worstLack([ask('rain'), ask('storm')]);
  return id === 'wind' ? ask('wind', S.map.height) : ask(id === 'cloud' ? 'cover' : id);
}
function OverlayButton({ id, now }: { readonly id: Overlay; readonly now: Here | null }) {
  const { name, label: long } = OVERLAY_INFO[id];
  const label = spoken(name, long);
  const isOn = S.map[id];
  const missing = whyMissing(overlayButtonLack(id, isOn));
  return (
    <button
      role="switch"
      aria-checked={isOn}
      disabled={!canDraw(id)}
      aria-label={withLack(label, missing)}
      data-act={`over:${id}`}
      data-blank={missing ? '' : undefined}
    >
      <i>
        {now && <Svg of={overlayThumb(id, now.assessment)} />}
        {(missing || isOn) && (
          <em>
            <Icon id={missing?.icon ?? 'check'} size="xs" bold />
          </em>
        )}
      </i>
      <span>{name}</span>
    </button>
  );
}

/* ---- the map ---- */
const STYLES: Readonly<Record<LandName, string>> = {
  stone: 'Light',
  slate: 'Dark',
  chart: 'Chart',
  classic: 'Topographic',
  sat: 'Satellite'
};
const PERCENT = OPACITY.map(share => share * 100) as [from: number, to: number];
/** The styles of the map, and the opacity of the layer on it. */
const MapStyles = () => (
  <div class="map-styles" role="group" aria-label="Map style">
    {mapStyles().map(id => (
      <button
        key={id}
        aria-pressed={S.theme === id}
        aria-label={STYLES[id]}
        data-act={`theme:${id}`}
        style={{ '--c': land[id].swatch }}
      >
        <i />
      </button>
    ))}
    <span aria-hidden="true">Opacity</span>
    <Slider slide="fade" label="Layer opacity" now={Math.round(S.map.opacity * 100)} range={PERCENT} />
  </div>
);
/** What is needed less often is folded: the models and the map styles. */
function More({ w, isBare }: { readonly w: number; readonly isBare: boolean }) {
  const run = runAt(forecastPlace() ?? middle(), S.t);
  const used = run ? `: ${run.name}, ${run.gridKm} km` : '';
  const { more } = S;
  return (
    <>
      {more === 'models' && <Models w={w} />}
      {more === 'land' && <MapStyles />}
      <div class="layer-options">
        <Toggle act="more:models" label={`Forecast model${used}`} on={more === 'models'}>
          {run?.name ?? 'Model'}
        </Toggle>
        <span />
        <Toggle act="layer:call" label="None: no coloured layer" on={isBare}>
          None
        </Toggle>
        <Toggle act="more:land" label="Map style" on={more === 'land'}>
          Map style
        </Toggle>
      </div>
    </>
  );
}
function Layers({ w }: { readonly w: number }) {
  /* what is on the map loads before the other layers */
  readMap();
  const now = here();
  const open = S.map.hidesLayer ? 'call' : S.map.layer;
  return (
    <div class="layers" data-scroll style={{ '--max-height': `${pickerHeight()}px` }}>
      <div class="layer-grid">
        {COLOURS.map(id => (
          <LayerButton key={id} id={id} isOpen={open === id} now={now} />
        ))}
      </div>
      {open === 'xc' && <XcOptions />}
      <div class="overlay-row" role="group" aria-label="Overlays">
        {OVERLAYS.map(id => (
          <OverlayButton key={id} id={id} now={now} />
        ))}
      </div>
      <WindStyles />
      <More w={w} isBare={open === 'call'} />
    </div>
  );
}
export const layersPane: PaneView = { Body: Layers };
