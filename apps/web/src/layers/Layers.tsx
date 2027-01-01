/** The layer picker: one coloured layer, any number of overlays, and the map style. */
import {
  forecastPlace,
  middle,
  OPACITY,
  OVERLAYS,
  runAt,
  S,
  whyMissing,
  XC_SHAPES,
  XC_WINDOWS,
  XC_WING_OPTIONS,
  type Lack,
  type Overlay
} from '@av/state/view';
import { land, type LandName } from '@av/tokens';
import { Icon, Segments, Slider, spoken, Svg, Toggle } from '@av/ui';
import { COLOURS, LAYERS, type Colour } from '../map/layers.ts';
import { readMap } from '../map/loading.ts';
import { canDraw, OVERLAY_INFO } from '../map/overlays.ts';
import { mapStyles } from '../map/photo.ts';
import { pickerHeight } from '../parts/pane/index.ts';
import type { PaneView } from '../parts/panes.ts';
import { here, type Here } from './here.ts';
import { Models } from './Models.tsx';
import './opacity.ts';
import { layerLack, overlayButtonLack } from './picker.ts';
import { layerThumb } from './thumbs/layers.ts';
import { overlayThumb } from './thumbs/overlays.ts';
import { WindStyles } from './WindStyles.tsx';
import { paneIcons } from '@av/tokens/pane-icons';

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
      <Segments act={shape => `xc-shape:${shape}`} label="Task shape" value={S.xc.shape} options={SHAPES} />
      <Segments act={window => `xc-win:${window}`} label="Time window" value={S.xc.window} options={WINDOWS} />
    </div>
    <div>
      <Segments act={polar => `xc-polar:${polar}`} label="Wing class" value={S.xc.polar} options={XC_WING_OPTIONS} />
      <Toggle act="xc-haz" label="Hazards: hazard hatching" on={S.xc.hatches}>
        Hazards
      </Toggle>
    </div>
  </div>
);

/* ---- overlays ---- */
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
            <Icon id={missing?.icon ?? paneIcons.check} size="xs" bold />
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
  classic: 'Classic',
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
