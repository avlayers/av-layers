/** Layers. One picture colours the map, anything else is laid on top of it. Square scenes: pick one. Round stickers: as many as you like. */
import { valueOf } from '@av/feed';
import type { Spot } from '@av/pilot';
import { Blank, Icon, Svg } from '@av/ui';
import { render } from '../core/run.ts';
import { S, type LayerId, type Theme } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { feed, isNow, judge, launchHour, look, middle, runOn, viewBox, type Look } from '../core/world.ts';
import { forecastAt, mapBars } from '../core/bars.ts';
import { HourRow } from '../launch/HourRow.tsx';
import { fieldAt, layerReading, windReading } from '../map/fields.ts';
import { LAYERS, MAIN, shownLayer } from '../map/layers.ts';
import { launchesInView } from '../map/scene.tsx';
import { full } from '../shell/pane.ts';
import type { PaneView } from '../shell/panes.ts';
import { isWide } from '../shell/size.ts';
import { slider } from '../shell/sliders.ts';
import { fadeTo } from './commands.ts';
import { sceneSvg, stickerSvg, type OverId } from './scenes.ts';

const OVER: readonly (readonly [id: OverId, name: string, say: string])[] = [
  ['launches', 'Launches', 'Launches, checked against your limits'],
  ['live', 'Live', 'Wind measured right now'],
  ['wind', 'Wind', 'Wind at a height'],
  ['rain', 'Rain', 'Rain and storms'],
  ['cloud', 'Cloud', 'Cloud'],
  ['airspace', 'Airspace', 'Airspace'],
  ['meeting', 'Lift lines', 'Convergence: where two winds meet'],
  ['pressure', 'Pressure', 'Pressure lines']
];
const THEMES: readonly (readonly [Theme, string, string])[] = [
  ['stone', '#dce3d6', 'Stone'],
  ['slate', '#2b3f55', 'Slate'],
  ['chart', '#f1e6c4', 'Chart'],
  ['classic', '#c3d69b', 'Classic'],
  ['sat', '#45563a', 'Satellite']
];
/** Signs for how things are drawn; not in the shared set because they only make sense here. */
const DRAWN = {
  flow: '<path d="M2 8q5.500 -4 11 0t11 0M2 16q5.500 4 11 0t11 0" stroke-width="2.200"/>',
  barb: '<path d="M5 20L18 5l5.500 3M15.400 8l5 2.700M12.800 11l2.600 1.400" stroke-width="2.100"/><circle cx="5" cy="20" r="1.600" fill="currentColor"/>',
  arrow: '<path d="M4 19L20 6M11.500 5.500L20.500 5.500l-1 9" stroke-width="2.300"/>',
  peaks: '<path d="M8 4l5 7.500H3z" fill="currentColor"/><path d="M17 21l-5-7.500h10z"/>'
} as const;
const drawnSvg = (id: keyof typeof DRAWN): string =>
  `<svg width="22" height="22" viewBox="0 0 26 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${DRAWN[id]}</svg>`;

/** The place the scenes speak for: the open launch, else the launch nearest the middle of the map. */
export function here(): { readonly spot: Spot; readonly look: Look } | null {
  if (S.site) return { spot: S.site, look: look(S.site, S.t) };
  const at = middle();
  const all = launchesInView();
  let best: (typeof all)[number] | null = null;
  let least = Infinity;
  for (const one of all) {
    const d = Math.hypot(one.spot.lat - at.lat, one.spot.lon - at.lon);
    if (d < least) {
      least = d;
      best = one;
    }
  }
  /* the maps carry only what the marks need; the whole forecast of the place knows the rest */
  if (best) {
    const whole = look(best.spot, S.t);
    return whole.facts ? { spot: best.spot, look: whole } : best;
  }
  const spot = valueOf(feed().spot(at));
  return spot && { spot, look: judge(spot, launchHour(spot, S.t)) };
}
/** What has nothing to show right now, so its picture says so before anybody taps it. */
const isBlank = (id: LayerId): boolean => id !== 'call' && layerReading(id).state === 'blank';
const overBlank = (id: OverId): boolean =>
  id === 'live'
    ? isNow() && feed().stations(viewBox()).state === 'blank'
    : id === 'wind'
      ? windReading().state === 'blank'
      : id === 'rain'
        ? fieldAt('rain', S.t).state === 'blank'
        : id === 'cloud'
          ? fieldAt('cover', S.t).state === 'blank'
          : false;

slider('fade', {
  move: ({ x }) => {
    fadeTo(x);
    render();
  }
});
function Drawn() {
  const { map } = S;
  if (!map.wind && !shownLayer()) return null;
  const option = (id: string, on: boolean, say: string, sign?: keyof typeof DRAWN, words?: string) => (
    <button role="switch" aria-checked={on} aria-label={say} data-act={`drawn:${id}`}>
      {sign && <Svg of={drawnSvg(sign)} />}
      {words}
    </button>
  );
  return (
    <div class="drawn">
      {map.wind && (
        <>
          {option('flow', map.flow, 'Flowing lines', 'flow', 'Flow')}
          {option(
            'barb',
            map.marks && map.mark === 'barb',
            'Wind barbs: a half feather is 5, a full one 10',
            'barb',
            'Barbs'
          )}
          {option('arrow', map.marks && map.mark === 'arrow', 'Arrows', 'arrow')}
        </>
      )}
      <span />
      {option('numbers', map.numbers, 'Numbers on the map', undefined, '123')}
      {option('peaks', map.peaks, 'Highest and lowest in view', 'peaks')}
    </div>
  );
}
function Models({ w }: { readonly w: number }) {
  const day = dayOf(S.t);
  const at = forecastAt() ?? middle();
  const runs = feed().runs(at);
  const used = S.model ?? runOn(day, at)?.model;
  if (runs.state !== 'ready') return <Blank icon="models" label="Forecast models" />;
  return (
    <div class="rows">
      {runs.value.map(run => (
        <HourRow
          key={run.model}
          label={run.gridKm}
          w={w}
          act={`model:${run.model}`}
          state={run.model === used ? 'open' : 'dim'}
          name={`${run.name}, ${run.gridKm} km grid`}
          blank="models"
          bars={mapBars(day, { model: run.model })}
        />
      ))}
    </div>
  );
}

function Layers({ w }: { readonly w: number }) {
  const now = here();
  const open = S.map.bare ? 'call' : S.map.layer;
  const run = runOn(dayOf(S.t), forecastAt() ?? middle());
  const fade = Math.round(S.map.fade * 100);
  return (
    <div class="layers" data-scroll style={{ '--most': isWide() ? 'none' : `${full()}px` }}>
      <div class="scenes">
        {MAIN.map(id => {
          const blank = isBlank(id);
          const info = id === 'call' ? null : LAYERS[id];
          return (
            <button
              key={id}
              aria-pressed={open === id}
              aria-label={`${info?.name ?? 'No colour, just the map'}${blank ? ', no data for this hour' : ''}`}
              data-act={`layer:${id}`}
              data-blank={blank ? '' : undefined}
            >
              <i>
                {now && <Svg of={sceneSvg(id, now.look, now.spot)} />}
                {blank && <Icon id="off" size={22} weight={2.2} />}
              </i>
              <span>{info?.short ?? 'Plain'}</span>
            </button>
          );
        })}
      </div>
      <div class="and">
        <b>+</b>
        {open === 'call' ? (
          <span />
        ) : (
          <div
            class="fade"
            data-slide="fade"
            role="slider"
            tabIndex={0}
            aria-label="See through the colours"
            aria-valuenow={fade}
            style={{ '--share': `${fade}%` }}
          >
            <i />
            <b />
          </div>
        )}
      </div>
      <div class="stickers">
        {OVER.map(([id, name, say]) => {
          const on = S.map[id];
          const blank = overBlank(id);
          return (
            <button
              key={id}
              role="switch"
              aria-checked={on}
              aria-label={`${say}${blank ? ', no data right now' : ''}`}
              data-act={`over:${id}`}
              data-blank={blank ? '' : undefined}
            >
              <i>
                {now && <Svg of={stickerSvg(id, now.look)} />}
                {blank ? (
                  <em>
                    <Icon id="off" size={13} weight={3} />
                  </em>
                ) : (
                  on && (
                    <em>
                      <Icon id="check" size={12} weight={4} />
                    </em>
                  )
                )}
              </i>
              <span>{name}</span>
            </button>
          );
        })}
      </div>
      <Drawn />
      {S.models && <Models w={w} />}
      <div class="looks">
        {THEMES.map(([id, color, name]) => (
          <button
            key={id}
            aria-pressed={S.theme === id}
            aria-label={`${name} map`}
            data-act={`theme:${id}`}
            style={{ '--c': color }}
          >
            <i />
          </button>
        ))}
        <span />
        <button class="chip" data-act="relief" aria-pressed={S.relief}>
          3D
        </button>
        <button
          class="chip"
          data-act="models"
          aria-pressed={S.models}
          aria-label={`Forecast model: ${run ? `${run.name}, ${run.gridKm} km` : 'none here'}`}
        >
          {run?.name ?? <Icon id="off" size={18} weight={2.2} />}
        </button>
        <button class="chip" data-act="frame" aria-label="Save this area for no signal">
          <Icon id="save" size={20} weight={2.3} />
        </button>
      </div>
    </div>
  );
}
export const layersPane: PaneView = { Body: Layers };
