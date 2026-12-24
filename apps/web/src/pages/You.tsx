/** You: whose limits, which units, which look, and the few pages of words behind them. */
import type { ComponentChildren } from 'preact';
import { valueOf } from '@av/feed';
import { IMPERIAL, METRIC, PILOTS, type Limits, type PilotId, type Units } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { clamp } from '@av/sky/math';
import { Button, Icon, IconButton, Segments, Stepper, Svg, Switch, type Option } from '@av/ui';
import { writeLink } from '../core/link.ts';
import { act, define, toast } from '../core/run.ts';
import { isDark, S } from '../core/state.ts';
import { phone, wipe } from '../core/store.ts';
import { hourOf } from '../core/time.ts';
import { clockNow, feed, forget, keepsAreas, look, middle, U } from '../core/world.ts';
import { picture } from '../paint/picture.ts';
import { PageHead } from '../shell/Head.tsx';
import { canInstall, install } from '../shell/install.ts';
import { isWide } from '../shell/size.ts';
import { ASSISTANT, ASSISTANT_URL, KEYS, PRIVACY, REPORT_TO, SOURCES } from './words.ts';

const PILOT: readonly (readonly [PilotId, IconName, string])[] = [
  ['student', 'learn', 'Student'],
  ['tandem', 'tandem', 'Tandem'],
  ['local', 'you', 'Local'],
  ['xc', 'xc', 'XC']
];
type Rate = readonly [by: number, least: number, most: number];
const KMH = 1 / 3.6;
interface Limit {
  readonly key: keyof Limits;
  readonly icon: IconName;
  readonly name: string;
  readonly rate: Rate;
  readonly say: (v: number) => readonly [string, string];
}
const wind = (v: number): readonly [string, string] => [U().wind(v), U().units.wind];
const LIMITS: readonly Limit[] = [
  { key: 'wind', icon: 'sock', name: 'Most wind at launch', rate: [KMH, 5 * KMH, 40 * KMH], say: wind },
  { key: 'gust', icon: 'gust', name: 'Strongest gusts', rate: [KMH, 8 * KMH, 50 * KMH], say: wind },
  {
    key: 'climb',
    icon: 'lift',
    name: 'Strongest climbs',
    rate: [0.1, 0.5, 6],
    say: v => [U().climb(v), U().units.climb]
  },
  { key: 'land', icon: 'flag', name: 'Most wind at landing', rate: [KMH, 5 * KMH, 40 * KMH], say: wind },
  {
    key: 'gap',
    icon: 'cloud',
    name: 'Cloud at least this far above launch',
    rate: [50, 0, 600],
    say: v => {
      const [much = '', unit = ''] = U().rise(v).split(' ');
      return [`+${much}`, unit];
    }
  }
];
const options = <T extends string>(...values: readonly T[]): readonly Option<T>[] =>
  values.map(value => ({ value, show: value }));
const UNITS: readonly (readonly [IconName, keyof Units, string, readonly Option<string>[]])[] = [
  ['gust', 'wind', 'Wind', options('km/h', 'mph', 'kt', 'm/s')],
  ['top', 'height', 'Heights', options('m', 'ft')],
  ['lift', 'climb', 'Climb', options('m/s', 'ft/min', 'kt')],
  ['ruler', 'distance', 'Distance', options('km', 'mi')],
  ['thermo', 'temp', 'Temperature', options('°C', '°F')]
];
const Row = ({ icon, children }: { readonly icon?: IconName; readonly children: ComponentChildren }) => (
  <div class="setting">
    {icon ? <Icon id={icon} size={22} weight={2} /> : <span />}
    {children}
  </div>
);
const Go = ({
  act: does,
  icon,
  name,
  children
}: {
  readonly act: string;
  readonly icon: IconName;
  readonly name: string;
  readonly children?: ComponentChildren;
}) => (
  <button class="line" data-act={does} aria-label={name}>
    <Icon id={icon} size={24} weight={2} />
    <b>{name}</b>
    <span>
      {children}
      <Icon id="next" size={17} weight={2.6} />
    </span>
  </button>
);
const sign = (icon: IconName) => <Icon id={icon} size={21} weight={2.2} />;

export function You() {
  return (
    <>
      <PageHead title="">
        <IconButton
          act="words"
          icon="words"
          label={S.words ? 'Words are on. Tap for quiet' : 'Show words everywhere'}
          pressed={S.words}
        />
      </PageHead>
      <div data-scroll>
        <div class="who">
          {PILOT.map(([id, icon, name]) => (
            <button key={id} aria-pressed={S.pilot === id} data-act={`pilot:${id}`}>
              <Icon id={icon} size={28} weight={2} />
              {name}
            </button>
          ))}
        </div>
        {LIMITS.map(({ key, icon, name, say }) => {
          const [value, unit] = say(S.limits[key]);
          return (
            <Stepper
              key={key}
              act={`limit-${key}`}
              icon={<Icon id={icon} size={22} weight={2} />}
              label={name}
              value={value}
              unit={unit}
            />
          );
        })}
        <div class="setting-gap" />
        {UNITS.slice(0, 2).map(([icon, key, name, list]) => (
          <Row key={key} icon={icon}>
            <Segments act={`unit-${key}`} label={name} value={S.units[key]} options={list} />
          </Row>
        ))}
        <Row>
          <Segments
            act="heights"
            label="Heights above"
            value={S.above ? 'agl' : 'msl'}
            options={[
              { value: 'msl', show: sign('msl'), label: 'Heights above the sea' },
              { value: 'agl', show: sign('agl'), label: 'Heights above launch and ground' }
            ]}
          />
        </Row>
        {UNITS.slice(2).map(([icon, key, name, list]) => (
          <Row key={key} icon={icon}>
            <Segments act={`unit-${key}`} label={name} value={S.units[key]} options={list} />
          </Row>
        ))}
        <Row icon="half">
          <Segments
            act="shade"
            label="Light or dark"
            value={isDark() ? 'dark' : 'light'}
            options={[
              { value: 'light', show: sign('sun'), label: 'Light' },
              { value: 'dark', show: sign('moon'), label: 'Dark' }
            ]}
          />
        </Row>
        <div class="setting-gap" />
        <Go act="show:offline" icon="save" name="Saved areas" />
        <Go act="show:guide" icon="help" name="What the signs mean" />
        <Go act="show:sources" icon="models" name="Forecasts and sources" />
        <Go act="show:report" icon="message" name="Report a problem" />
        {!feed().invented && <Go act="show:install" icon="phone" name="Put it on this phone" />}
        <Go act="show:privacy" icon="lock" name="Privacy" />
        <Go act="show:robot" icon="robot" name="AI assistants" />
        {isWide() && <Go act="show:keys" icon="kbd" name="Shortcut keys" />}
        {!feed().invented && <Go act="v1" icon="swap" name="v1" />}
        <div class="setting-gap" />
      </div>
    </>
  );
}

export function Sources() {
  const runs = valueOf(feed().runs(middle())) ?? [];
  const clock = clockNow();
  const at = (ms: number) => U().clock(hourOf(clock.t(ms)));
  return (
    <>
      <PageHead title="" />
      <div data-scroll>
        {runs.map(({ model, name, gridKm, cycle, end, late }) => (
          <div key={model} class="line" data-size="tall">
            <b class="grid-km">
              {Math.round(gridKm * 10) / 10}
              <small>km</small>
            </b>
            <b>
              {name}
              <small>
                {at(cycle)}
                {late && <Icon id="clock" size={15} weight={2.6} />}
              </small>
            </b>
            <span>{Math.max(1, Math.round((end - cycle) / 86_400_000))} d</span>
          </div>
        ))}
        {SOURCES.map(([name, what, href]) => (
          <a key={name} class="line" href={href} target="_blank" rel="noreferrer">
            <Icon id="link" size={21} weight={2} />
            <b>
              {name}
              <small>{what}</small>
            </b>
            <span />
          </a>
        ))}
        {!feed().invented && (
          <a class="line" href="/THIRD_PARTY_NOTICES.txt" target="_blank" rel="noreferrer">
            <Icon id="file" size={21} weight={2} />
            <b>Licences</b>
            <span />
          </a>
        )}
      </div>
    </>
  );
}

const WRONG: readonly (readonly [IconName, string])[] = [
  ['sock', 'Wind'],
  ['lift', 'Lift'],
  ['cloud', 'Cloud'],
  ['pin', 'Launch']
];
export function Report() {
  const spot = S.site;
  const day = clockNow().date(Math.floor(S.t / 24));
  const about = [WRONG[S.wrong]![1], spot?.name, `${day} ${U().clock(hourOf(S.t))}`].filter(Boolean).join(', ');
  const mail = `mailto:${REPORT_TO}?${new URLSearchParams({ subject: `Windmark: ${about}`, body: `\n\n${location.href}` }).toString().replace(/\+/g, '%20')}`;
  return (
    <>
      <PageHead title="" />
      <div class="report" data-scroll>
        <div class="who">
          {WRONG.map(([icon, name], i) => (
            <button key={name} aria-pressed={S.wrong === i} data-act={`wrong:${i}`}>
              <Icon id={icon} size={26} weight={2} />
              {name}
            </button>
          ))}
        </div>
        {spot && (
          <div class="shot">
            <Svg of={picture(spot, S.t, look(spot, S.t), { w: 360, id: 'report' })} />
          </div>
        )}
        <p class="driver-note">
          <Icon id="clock" size={21} weight={2} />
          {about}
        </p>
        <a class="button" data-tone="strong" data-wide href={mail}>
          <Icon id="send" size={24} weight={2.2} />
          {REPORT_TO}
        </a>
      </div>
    </>
  );
}
export const Privacy = () => (
  <>
    <PageHead title="" />
    <div class="words" data-scroll>
      {PRIVACY.map(line => (
        <p key={line}>{line}</p>
      ))}
      <Button act="wipe" label="Clear everything on this phone" wide>
        <Icon id="trash" size={22} weight={2} />
        Clear this phone
      </Button>
    </div>
  </>
);
export const Robot = () => (
  <>
    <PageHead title="" />
    <div class="words" data-scroll>
      <p>{ASSISTANT}</p>
      <Button act={`copy:https://${ASSISTANT_URL}`} label="Copy the address" wide>
        <Icon id="copy" size={21} weight={2.1} />
        {ASSISTANT_URL}
      </Button>
    </div>
  </>
);

export function Install() {
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent);
  return (
    <>
      <PageHead title="" />
      <div class="install" data-scroll>
        <img src="/icons/icon-192.png" width="104" height="104" alt="" />
        <b>{keepsAreas() ? 'Works with no signal' : 'Opens like an app'}</b>
        <p>
          {apple ? (
            <>
              <span class="button">
                <Icon id="share" size={26} weight={2} />
              </span>
              <Icon id="next" size={20} weight={2.6} />
              <span class="button">
                <Icon id="plus" size={24} weight={2.4} />
                Add to Home Screen
              </span>
            </>
          ) : canInstall() ? (
            <Button act="install" label="Install" tone="strong">
              <Icon id="phone" size={24} weight={2.2} />
              Install
            </Button>
          ) : (
            <>
              <span class="button">
                <Icon id="more" size={24} weight={2.6} />
              </span>
              <Icon id="next" size={20} weight={2.6} />
              <span class="button">Install app</span>
            </>
          )}
        </p>
      </div>
    </>
  );
}
export const Keys = () => (
  <>
    <PageHead title="" />
    <div class="keys" data-scroll>
      <dl style={{ '--rows': String(Math.ceil(KEYS.length / 2)) }}>
        {KEYS.map(([keys, does]) => (
          <div key={does}>
            <dt>
              {keys.map(key => (
                <kbd key={key}>{key}</kbd>
              ))}
            </dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
      <Switch act="single-keys" label="Single keys work" on={!S.keysOff}>
        <Icon id="kbd" size={24} weight={2} />
        Single keys
      </Switch>
    </div>
  </>
);

const setUnit =
  (key: keyof Units) =>
  (value: string): void => {
    S.units = { ...S.units, [key]: value };
  };
define({
  pilot(id) {
    if (Object.hasOwn(PILOTS, id)) {
      S.pilot = id as PilotId;
      S.limits = { ...PILOTS[id as PilotId] };
      forget();
    }
  },
  ...Object.fromEntries(
    LIMITS.map(({ key, rate: [step, least, most] }) => [
      `limit-${key}`,
      (by: string) => {
        S.limits = {
          ...S.limits,
          [key]: clamp(Math.round((S.limits[key] + Number(by) * step) / step) * step, least, most)
        };
        forget();
      }
    ])
  ),
  ...Object.fromEntries(UNITS.map(([, key]) => [`unit-${key}`, setUnit(key)])),
  units() {
    S.units = S.units.height === 'm' ? { ...IMPERIAL } : { ...METRIC };
  },
  heights(value) {
    if (S.above !== (value === 'agl')) act('above');
  },
  shade(value) {
    S.theme = value === 'dark' ? 'slate' : S.theme === 'slate' ? 'stone' : S.theme;
  },
  words() {
    S.words = !S.words;
  },
  wrong(i) {
    S.wrong = Number(i);
  },
  wipe() {
    wipe(phone());
    S.saved = [];
    S.routes = [];
    S.me = null;
    S.full = null;
    S.trail = [];
    toast('trash');
  },
  install,
  /** The same view in the app of before (docs/swap.md). */
  v1() {
    location.assign(
      `${document.querySelector('meta[name="v1"]')?.getAttribute('content') ?? '/v1/'}${writeLink(S, clockNow())}`
    );
  },
  'single-keys'() {
    S.keysOff = !S.keysOff;
  }
});
