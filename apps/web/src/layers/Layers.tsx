/** The layer picker: one coloured layer, any number of overlays, and the map style. */
import { NO_DATA, UNKNOWN } from '@av/sky';
import { mix } from '@av/sky/math';
import { land, type LandName } from '@av/tokens';
import { Icon, Slider, spoken, Svg } from '@av/ui';
import { forecastPlace } from '../core/bars.ts';
import { runAt } from '../core/forecast.ts';
import { render } from '../core/frames.ts';
import { isIn3d, middle, OPACITY, OVERLAYS, S, type LayerId, type Overlay } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { layerReading } from '../map/fields.ts';
import { LAYERS, MAIN, type LayerInfo } from '../map/layers.ts';
import { canDraw, OVERLAY_INFO, overlayLack } from '../map/overlays.ts';
import { mapStyles } from '../map/photo.ts';
import { LayersButton } from '../parts/doors.tsx';
import { fullHeight, isTight } from '../parts/pane/index.ts';
import type { PaneView } from '../parts/panes.ts';
import { fadeTo } from './commands.ts';
import { here, type Here } from './here.ts';
import { Models } from './Models.tsx';
import { layerThumb } from './thumbs/layers.ts';
import { overlayThumb } from './thumbs/overlays.ts';
import { WindStyles } from './WindStyles.tsx';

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
  const isBlank = id !== 'call' && layerReading(id).state === 'blank';
  return (
    <button
      aria-pressed={isOpen}
      aria-label={isBlank ? `${name}, no data for this hour` : name}
      data-act={`layer:${id}`}
      data-blank={isBlank ? '' : undefined}
    >
      <i>
        {now && <Svg of={layerThumb(id, now.assessment, now.spot)} />}
        {isBlank && <em>{NO_DATA}</em>}
      </i>
      <span>{short}</span>
    </button>
  );
}
const PERCENT = OPACITY.map(share => share * 100) as [from: number, to: number];
const Fade = () => (
  <>
    <span aria-hidden="true">Opacity</span>
    <Slider slide="fade" label="Layer opacity" now={Math.round(S.map.opacity * 100)} range={PERCENT} />
  </>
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
const Corner = ({ isBlank }: { readonly isBlank: boolean }) => (
  <em>{isBlank ? UNKNOWN : <Icon id="check" size="xs" bold />}</em>
);
function OverlayButton({ id, now }: { readonly id: Overlay; readonly now: Here | null }) {
  const { name, label: long } = OVERLAY_INFO[id];
  const label = spoken(name, long);
  const isOn = S.map[id];
  const isBlank = overlayLack(id)?.state === 'blank';
  return (
    <button
      role="switch"
      aria-checked={isOn}
      disabled={!canDraw(id)}
      aria-label={isBlank ? `${label}, no data for this hour` : label}
      data-act={`over:${id}`}
      data-blank={isBlank ? '' : undefined}
    >
      <i>
        {now && <Svg of={overlayThumb(id, now.assessment)} />}
        {(isBlank || isOn) && <Corner isBlank={isBlank} />}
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
function ModelChip() {
  const run = runAt(forecastPlace() ?? middle(), S.t);
  const model = run ? `${run.name}, ${run.gridKm} km` : 'none here';
  return (
    <button class="chip" data-act="models" aria-pressed={S.models} aria-label={`Forecast model: ${model}`}>
      {run?.name ?? NO_DATA}
    </button>
  );
}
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
    <span />
    <button class="chip" data-act="relief" aria-pressed={isIn3d()} aria-label="3D view">
      3D
    </button>
    <ModelChip />
    <button class="chip" data-act="frame" aria-label="Download for offline use">
      <Icon id="save" />
    </button>
  </div>
);
function Layers({ w }: { readonly w: number }) {
  const now = here();
  const open = S.map.hidesLayer ? 'call' : S.map.layer;
  return (
    <div class="layers" data-scroll style={{ '--max-height': `${fullHeight()}px` }}>
      <div class="layer-grid">
        {MAIN.map(id => (
          <LayerButton key={id} id={id} isOpen={open === id} now={now} />
        ))}
      </div>
      <div class="overlay-head">
        <h2>Overlays</h2>
        {open !== 'call' && <Fade />}
      </div>
      <div class="overlay-row">
        {OVERLAYS.map(id => (
          <OverlayButton key={id} id={id} now={now} />
        ))}
      </div>
      <WindStyles />
      {S.models && <Models w={w} />}
      <MapStyles />
    </div>
  );
}
const Low = () => (
  <>
    <div data-side="left" />
    <div>{!isTight() && <LayersButton />}</div>
  </>
);
export const layersPane: PaneView = { Body: Layers, Low, hidesLegend: true };
