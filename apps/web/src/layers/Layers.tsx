/** The layer picker: one coloured layer, any number of overlays, and the map style. */
import { mix } from '@av/sky/math';
import { land, type LandName } from '@av/tokens';
import { Icon, Slider, spoken, Svg, Toggle } from '@av/ui';
import { forecastPlace } from '../core/bars.ts';
import { runAt } from '../core/forecast.ts';
import { render } from '../core/frames.ts';
import { whyMissing, type Lack } from '../core/lack.ts';
import { middle, OPACITY, OVERLAYS, S, type LayerId, type Overlay } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { layerReading } from '../map/fields.ts';
import { LAYERS, MAIN, type LayerInfo } from '../map/layers.ts';
import { readMap } from '../map/loading.ts';
import { canDraw, OVERLAY_INFO, overlayLack } from '../map/overlays.ts';
import { mapStyles } from '../map/photo.ts';
import { pickerHeight } from '../parts/pane/index.ts';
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
  readonly id: LayerId;
  readonly isOpen: boolean;
  /** The place of its picture. */
  readonly now: Here | null;
}
const NO_LAYER: Pick<LayerInfo, 'name' | 'short'> = { name: 'None' };
function LayerButton({ id, isOpen, now }: LayerProps) {
  const { name, short = name } = id === 'call' ? NO_LAYER : LAYERS[id];
  const missing = id === 'call' ? null : whyMissing(layerReading(id));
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
const FADE_STEP = 0.1;
slider('fade', {
  move({ x }) {
    fadeTo(mix(...OPACITY, x));
    render();
  },
  step: by => fadeTo(S.map.opacity + by * FADE_STEP)
});

/* ---- overlays ---- */
function OverlayButton({ id, now }: { readonly id: Overlay; readonly now: Here | null }) {
  const { name, label: long } = OVERLAY_INFO[id];
  const label = spoken(name, long);
  const isOn = S.map[id];
  const missing = whyMissing(overlayLack(id));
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
function More({ w }: { readonly w: number }) {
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
        {MAIN.map(id => (
          <LayerButton key={id} id={id} isOpen={open === id} now={now} />
        ))}
      </div>
      <div class="overlay-row" role="group" aria-label="Overlays">
        {OVERLAYS.map(id => (
          <OverlayButton key={id} id={id} now={now} />
        ))}
      </div>
      <WindStyles />
      <More w={w} />
    </div>
  );
}
export const layersPane: PaneView = { Body: Layers };
