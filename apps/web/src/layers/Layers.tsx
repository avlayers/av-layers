/** The layer picker: one coloured layer, any number of overlays, and the map style. */
import { asSlider } from '@av/sky/svg';
import { land } from '@av/tokens';
import { Icon, spoken, Svg } from '@av/ui';
import { forecastPlace } from '../core/bars.ts';
import { runAt } from '../core/forecast.ts';
import { render } from '../core/frames.ts';
import { isIn3d, middle, OPACITY, OVERLAYS, S, type LayerId, type Overlay, type Theme } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { layerReading } from '../map/fields.ts';
import { LAYERS, MAIN } from '../map/layers.ts';
import { OVERLAY_INFO, overlayLack } from '../map/overlays.ts';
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
function LayerButton({ id, isOpen, now }: LayerProps) {
  const info = id === 'call' ? null : LAYERS[id];
  const isBlank = id !== 'call' && layerReading(id).state === 'blank';
  const short = info?.short ?? 'Plain';
  const label = spoken(short, info?.name ?? 'Map without colours');
  return (
    <button
      aria-pressed={isOpen}
      aria-label={isBlank ? `${label}, no data for this hour` : label}
      data-act={`layer:${id}`}
      data-blank={isBlank ? '' : undefined}
    >
      <i>
        {now && <Svg of={layerThumb(id, now.assessment, now.spot)} />}
        {isBlank && <Icon id="off" />}
      </i>
      <span>{short}</span>
    </button>
  );
}
function Fade() {
  const share = Math.round(S.map.opacity * 100);
  return (
    <div
      class="opacity"
      data-slide="fade"
      {...asSlider({ label: 'Opacity of the colours', now: share, range: [OPACITY[0] * 100, OPACITY[1] * 100] })}
      style={{ '--share': `${share}%` }}
    >
      <i />
      <b />
    </div>
  );
}
const FADE_STEP = 0.1;
slider('fade', {
  move({ x }) {
    fadeTo(x);
    render();
  },
  step: by => fadeTo(S.map.opacity + by * FADE_STEP)
});

/* ---- overlays ---- */
const Corner = ({ isBlank }: { readonly isBlank: boolean }) => (
  <em>{isBlank ? <Icon id="off" size="xs" /> : <Icon id="check" size="xs" bold />}</em>
);
/** The 3D view does not draw these. */
const ONLY_FLAT: ReadonlySet<Overlay> = new Set(['live', 'meeting', 'pressure']);
function OverlayButton({ id, now }: { readonly id: Overlay; readonly now: Here | null }) {
  const { name, label: long } = OVERLAY_INFO[id];
  const label = spoken(name, long);
  const isOn = S.map[id];
  const isBlank = overlayLack(id)?.state === 'blank';
  return (
    <button
      role="switch"
      aria-checked={isOn}
      disabled={isIn3d() && ONLY_FLAT.has(id)}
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
const STYLES: Readonly<Record<Theme, string>> = {
  stone: 'Stone',
  slate: 'Slate',
  chart: 'Chart',
  classic: 'Classic',
  sat: 'Satellite'
};
function ModelChip() {
  const run = runAt(forecastPlace() ?? middle(), S.t);
  const model = run ? `${run.name}, ${run.gridKm} km` : 'none here';
  return (
    <button class="chip" data-act="models" aria-pressed={S.models} aria-label={`Forecast model: ${model}`}>
      {run?.name ?? <Icon id="off" size="sm" />}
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
    <button class="chip" data-act="frame" aria-label="Save this area for offline use">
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
        <b>+</b>
        {open === 'call' ? <span /> : <Fade />}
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
