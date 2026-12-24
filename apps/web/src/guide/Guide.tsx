/**
 * The guide. Nothing in it is a screenshot: every picture is drawn by the code that draws the real thing, from example skies.
 * First what you see and what it means for a flight, then, smaller, how it is worked out and how far to trust it.
 */
import type { ComponentChildren } from 'preact';
import { valueOf } from '@av/feed';
import { shapes, streamer, WORDS, type Topic } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import { Blank, chevronsSvg, Icon, Loading, markSvg, Svg } from '@av/ui';
import { define, render } from '../core/run.ts';
import { S, type GuidePage } from '../core/state.ts';
import { feed, middle, U } from '../core/world.ts';
import { AirWords } from '../launch/reading.tsx';
import { LAYERS, MAIN } from '../map/layers.ts';
import { here } from '../layers/Layers.tsx';
import { sceneSvg } from '../layers/scenes.ts';
import { wing } from '../paint/hills.ts';
import { skyLimits } from '../paint/place.ts';
import { INK } from '../paint/text.ts';
import { isWide } from '../shell/size.ts';
import { slider } from '../shell/sliders.ts';
import { airAt, loadSkies, paintSky, skies, spotOf, type View } from './skies.ts';
import {
  BAR,
  BLANK,
  CALLS,
  CLOUDY,
  HANDS,
  LAYER,
  LIVE,
  NUMBERS,
  RARE,
  RELIEF,
  TABS,
  TALL,
  THINGS,
  TRUST,
  UNSEEN,
  WIND,
  ZONE_KINDS,
  ZONES,
  type Said
} from './words.ts';

const CARD = { w: 172, h: 104, detail: 1 } as const;
const WIDE = 366;
const HIGH = 196;
const NARROW = 720;
const svg = (w: number, h: number, body: string, more = ''): string =>
  `<svg viewBox="0 0 ${w} ${h}" width="100%" preserveAspectRatio="xMidYMid slice"${more}>${body}</svg>`;
const Art = ({
  w,
  h,
  box = `0 0 ${w} ${h}`,
  of
}: {
  readonly w: number;
  readonly h: number;
  readonly box?: string;
  readonly of: string;
}) => <Svg of={`<svg width="${w}" height="${h}" viewBox="${box}" aria-hidden="true">${of}</svg>`} />;

/* ---- sky and days ---- */
/** An open picture answers to a finger, like the real one. */
function Live({ sky, view, topic }: { readonly sky: string; readonly view: View; readonly topic: string }) {
  const { from = 5.5, to = 20.5, key = sky } = view;
  const paper = {
    ...view,
    w: WIDE,
    h: HIGH,
    detail: 2,
    barbs: [7, 10, 13, 16, 19].filter(hour => hour > from + 0.6 && hour < to - 0.6),
    key: `${key}-open`
  } as const;
  const { probe } = S.guide;
  const { u, v } = probe?.id === key ? probe : spotOf(sky, paper, topic);
  const read = airAt(sky, paper, u, v);
  const x = u * WIDE;
  const y = Math.min(v, 0.95) * HIGH;
  const over = `<path d="M${f(x)} 0V${HIGH}" stroke="#fff" stroke-width="4.600" stroke-opacity=".85"/><path d="M${f(x)} 0V${HIGH}" stroke="${light.time}" stroke-width="2.200"/><circle cx="${f(x)}" cy="${f(y)}" r="6" fill="#fff" stroke="${light.time}" stroke-width="3"/>`;
  return (
    <>
      <div
        class="guide-live"
        data-slide={`probe:${key}`}
        role="slider"
        tabIndex={0}
        aria-label="Touch the picture to read it"
        aria-valuenow={Math.round(read.hour)}
      >
        <Svg of={svg(WIDE, HIGH, paintSky(sky, paper) + over)} />
      </div>
      <div class="guide-read">
        <time>{Math.round(read.hour)}</time>
        <AirWords air={read.air} z={read.z} spot={null} />
      </div>
    </>
  );
}
function Card({
  id,
  sky,
  view,
  name,
  topic,
  children
}: {
  readonly id: string;
  readonly sky: string;
  readonly view: View;
  readonly name: string;
  readonly topic: string;
  readonly children?: ComponentChildren;
}) {
  const open = S.guide.topic === id;
  return (
    <div class="guide-card" data-open={open ? '' : undefined}>
      <button data-act={`guide-topic:${id}`} aria-expanded={open}>
        {!open && <Svg of={svg(CARD.w, CARD.h, paintSky(sky, { ...view, ...CARD }))} />}
        <b>{name}</b>
        <Icon id={open ? 'up' : 'down'} size={16} weight={2.8} />
      </button>
      {open && (
        <>
          <Live sky={sky} view={id.startsWith('day-') ? { ...view, limits: skyLimits() } : view} topic={topic} />
          {children}
        </>
      )}
    </div>
  );
}
const Sky = () => (
  <>
    {THINGS.map(([title, things]) => (
      <section key={title}>
        <h2>{title}</h2>
        <div class="guide-cards">
          {things.map(([topic, sky, view]) => {
            const { name, see, means, how } = WORDS[topic];
            return (
              <Card key={topic} id={topic} sky={sky} view={view} name={name} topic={topic}>
                <p>{see}</p>
                <p>
                  <b>{means}</b>
                </p>
                <p class="how">{how}</p>
              </Card>
            );
          })}
        </div>
      </section>
    ))}
  </>
);
function Days() {
  const all = skies()!;
  const groups = [
    ['Real days', all.filter(({ real }) => real)],
    ['Textbook days', all.filter(({ real, id }) => !real && !(id in RARE))],
    ['Rare cases', all.filter(({ id }) => id in RARE)]
  ] as const;
  return (
    <>
      {groups.map(([title, list]) => (
        <section key={title}>
          <h2>{title}</h2>
          <div class="guide-cards">
            {list.map(sky => {
              const [name = '', model] = (RARE[sky.id] ?? sky.name).split(' · ');
              return (
                <Card
                  key={sky.id}
                  id={`day-${sky.id}`}
                  sky={sky.id}
                  view={{ up: TALL[sky.id] ?? 3400, key: `day${sky.id}` }}
                  name={name}
                  topic={sky.id}
                >
                  {model && <p class="how">{model}</p>}
                </Card>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}

/* ---- lines of a page ---- */
const Line = ({
  sign,
  said: [text, how],
  name
}: {
  readonly sign: ComponentChildren;
  readonly said: Said;
  readonly name?: string;
}) => (
  <div class="guide-line">
    <span>{sign}</span>
    <p>
      {name && <b>{name} </b>}
      {text}
      {how && <small>{how}</small>}
    </p>
  </div>
);
const Sign = ({ id }: { readonly id: IconName }) => <Icon id={id} size={32} weight={2} />;
const Ring = ({ color }: { readonly color: string }) => <i class="guide-ring" style={{ '--c': color }} />;
const Chip = ({ words }: { readonly words: string }) => <b class="guide-chip">{words}</b>;
const HILL =
  '<path d="M2 28h12" stroke="var(--wm-no)" stroke-width="3"/><path d="M15 29V24C24 22 30 8 42 6V29Z" fill="var(--wm-ok)"/><path d="M42 29V6C52 5 58 12 70 24V29Z" fill="var(--wm-care)"/>';
function Map() {
  const unit = U().units.wind;
  const now = here();
  return (
    <>
      <h2>Can I launch?</h2>
      <Line sign={<Svg of={markSvg('ok', 34)} />} said={CALLS.ok} />
      <Line sign={<Svg of={markSvg('care', 34)} />} said={CALLS.care} />
      <Line sign={<Svg of={markSvg('no', 34)} />} said={CALLS.no} />
      <Line sign={<Svg of={markSvg('ok', 34, true)} />} said={CALLS.soft} />
      <Line sign={<Svg of={markSvg('unknown', 34)} />} said={CALLS.unknown} />
      <Line sign={<Blank icon="gust" label="Nobody serves this here yet" />} said={BLANK} />
      <Line sign={<Sign id="pin" />} said={CALLS.pin} />
      <h2>The bar of time</h2>
      <Line sign={<Art w={72} h={30} of={HILL} />} said={BAR.hill} />
      <Line
        sign={
          <b class="guide-number">
            Sat
            <Art w={12} h={9} box="-6 -4.5 12 9" of={`<path d="M-4.500 3.500h9L0 -3.500z" fill="${INK}"/>`} />
          </b>
        }
        said={BAR.turned}
      />
      <h2>One colour at a time</h2>
      {MAIN.map(id => {
        const said = LAYER[id];
        return (
          said &&
          id !== 'call' && (
            <Line
              key={id}
              sign={<i class="guide-scene">{now && <Svg of={sceneSvg(id, now.look, now.spot)} />}</i>}
              name={LAYERS[id].name}
              said={said}
            />
          )
        );
      })}
      <h2>Wind</h2>
      <p>
        {WIND.barbs}
        {unit}.
      </p>
      <div class="guide-row">
        {[2, 5, 10, 15, 50, 65].map(n => (
          <span key={n}>
            <Art w={44} h={44} box="-22 -22 44 44" of={shapes.barb(11, 8, 300, n < 5 ? 0 : n, INK, { size: 27 })} />
            <b>{n < 5 ? '<5' : n}</b>
          </span>
        ))}
      </div>
      <Line sign={<b class="guide-number">123</b>} said={[WIND.numbers]} />
      <Line
        sign={
          <Art
            w={34}
            h={34}
            box="0 0 26 24"
            of={'<path d="M8 4l5 7.500H3z" fill="#f0b400"/><path d="M17 21l-5-7.500h10z" fill="#2f7ec0"/>'}
          />
        }
        said={[WIND.peaks]}
      />
      <h2>Measured wind</h2>
      <p>{LIVE.what}</p>
      <div class="guide-row">
        {(
          [
            ['live', 'Fresh'],
            ['aging', 'Older'],
            ['stale', 'Too old'],
            ['live', 'Over your limit', true]
          ] as const
        ).map(([fresh, name, over = false]) => (
          <span key={name}>
            <Art
              w={70}
              h={40}
              box="-20 -20 70 40"
              of={streamer(-8, 0, { speed: over ? 11 : 6.5, gust: over ? 15 : 9.5, from: 270 }, fresh, {
                over,
                size: 1.1
              })}
            />
            <b>{name}</b>
          </span>
        ))}
      </div>
      <p class="how">{LIVE.where}</p>
      <h2>Airspace</h2>
      <Line sign={<Chip words={`D ${U().height(2900)}`} />} said={ZONES.roof} />
      <Line sign={<Chip words={`D 0–${U().height(900)}`} />} said={ZONES.ground} />
      {ZONE_KINDS.map(([kind, text, how]) => {
        const { ink, dash } = shapes.ZONES[kind];
        return (
          <Line
            key={kind}
            sign={
              <Art
                w={52}
                h={22}
                of={`<rect width="52" height="11" fill="${ink}" fill-opacity=".12"/><path d="M0 11H52" stroke="${ink}" stroke-width="2.600"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`}
              />
            }
            said={how ? [text, how] : [text]}
          />
        );
      })}
      <h2>3D</h2>
      <p>{RELIEF.sun}</p>
      {RELIEF.lines.map(([color, text]) => (
        <Line key={color} sign={<Ring color={color} />} said={[text]} />
      ))}
      <Line sign={<Sign id="eye" />} said={[RELIEF.stand]} />
    </>
  );
}
const SIGNS: Readonly<Record<string, () => ComponentChildren>> = {
  wind: () => (
    <b class="guide-number">
      8<small>19</small>
    </b>
  ),
  land: () => <Sign id="flag" />,
  top: () => <b class="guide-number">{U().height(2700)}</b>,
  jump: () => <Sign id="shear" />,
  climb: () => <Svg of={chevronsSvg(3, 32)} />,
  base: () => <Art w={40} h={26} of={shapes.cloud(20, 22, 32, 15, { seed: 3 })} />,
  freeze: () => <Art w={30} h={30} box="-15 -15 30 30" of={shapes.flake(0, 0, 11)} />,
  get: () => <Art w={40} h={30} box="-20 -20 40 30" of={wing(1.7)} />,
  need: () => <Sign id="flag" />,
  tight: () => <b class="guide-number">130</b>,
  red: () => <Ring color={light.no} />,
  blue: () => <Ring color="#2f7ec0" />,
  trigger: () => <Sign id="thermo" />
};
const Numbers = () => (
  <>
    {NUMBERS.map(([title, rows]) => (
      <section key={title}>
        <h2>{title}</h2>
        {rows.map(([id, name, text, how]) => (
          <Line key={id} sign={SIGNS[id]!()} name={name} said={[text, how]} />
        ))}
      </section>
    ))}
  </>
);
function Trust() {
  const runs = valueOf(feed().runs(middle())) ?? [];
  return (
    <>
      <h2>Where the numbers come from</h2>
      {runs.map(({ model, name, gridKm, cycle, end }) => (
        <Line
          key={model}
          sign={
            <b class="guide-number">
              {Math.round(gridKm * 10) / 10}
              <small>km</small>
            </b>
          }
          name={name}
          said={[`${Math.round((end - cycle) / 86_400_000)} days.`]}
        />
      ))}
      <p>{TRUST.grid}</p>
      <h2>Cloud when it said</h2>
      {CLOUDY.map(([name, share]) => (
        <div key={name} class="guide-share" style={{ '--share': `${share}%` }}>
          <span>{name}</span>
          <i />
          <b>{share} %</b>
        </div>
      ))}
      <p class="how">{TRUST.against}</p>
      <h2>Cloud base</h2>
      <p>{TRUST.base}</p>
      <h2>Storms</h2>
      <p>{TRUST.storms}</p>
      <h2>What no forecast here can see</h2>
      {UNSEEN.map(([icon, ...said]) => (
        <Line key={icon} sign={<Sign id={icon} />} said={said} />
      ))}
      <p>
        <b>{TRUST.last}</b>
      </p>
    </>
  );
}
const Hands = () => (
  <>
    {HANDS.map(([title, rows]) => (
      <section key={title}>
        <h2>{title}</h2>
        {rows.map(([icon, text]) => (
          <Line key={icon} sign={<Sign id={icon} />} said={[text]} />
        ))}
      </section>
    ))}
    {isWide() && (
      <button class="guide-line" data-act="show:keys">
        <span>
          <Sign id="kbd" />
        </span>
        <b>Shortcut keys</b>
      </button>
    )}
  </>
);

const PAGE = { sky: Sky, days: Days, map: Map, nums: Numbers, trust: Trust, hands: Hands } as const;
export function Guide() {
  const { page } = S.guide;
  const Page = PAGE[page];
  const waits = (page === 'sky' || page === 'days') && !skies();
  if (waits) void loadSkies().then(render);
  return (
    <>
      <header class="page-head">
        <button class="icon-button" data-act="shut" aria-label="Back">
          <Icon id="back" size={26} weight={2.6} />
        </button>
        <div class="page-names" role="tablist">
          {TABS.map(([id, name]) => (
            <button key={id} role="tab" aria-selected={page === id} data-act={`guide:${id}`}>
              {name}
            </button>
          ))}
        </div>
      </header>
      <div class="guide" data-scroll key={page} style={{ '--most': `${NARROW}px` }}>
        {waits ? <Loading label="Loading" /> : <Page />}
      </div>
    </>
  );
}
slider('probe', {
  move({ x, y, arg }) {
    S.guide = { ...S.guide, probe: { id: arg, u: clamp(x), v: clamp(y) } };
    render();
  }
});
define({
  guide(page) {
    S.guide = { page: (page || 'sky') as GuidePage, topic: null, probe: null };
  },
  'guide-topic'(id) {
    S.guide = { ...S.guide, topic: S.guide.topic === id ? null : id, probe: null };
    if (S.guide.topic)
      setTimeout(
        () =>
          document
            .querySelector('.guide-card[data-open]')
            ?.scrollIntoView({ block: 'nearest', behavior: S.still ? 'auto' : 'smooth' }),
        40
      );
  },
  /** From a picture straight to its page. */
  learn(topic) {
    S.trail = S.full ? [...S.trail, S.full] : [];
    S.full = 'guide';
    S.guide = {
      page: 'sky',
      topic: THINGS.some(([, things]) => things.some(([id]) => id === (topic as Topic))) ? topic : null,
      probe: null
    };
  }
});
