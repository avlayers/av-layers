/** Airspace on every screen: its limits, two zones at one place, the cut through it, and missing data. */
import { describe, expect, it } from 'vitest';
import { blank, LOADING, ready, unserved, valueOf, type Airspace, type Feed } from '@av/feed';
import { xy, type Pos } from '@av/pilot';
import type { Hour } from '@av/air';
import { airspaceAt, assess, S } from '@av/state/testing';
import { blow } from '../../../packages/pilot/test/noon.ts';
import { mapStage } from '../src/map/stage.ts';
import { finger } from './hand.ts';
import { inkOn } from './pens.ts';
import { calm, calmWeek, STORM } from './weather.ts';
import { changed, eachHour, feed, find, go, has, headMark, headText, NOON, open, settle, textOf, use } from './app.ts';

const NO_LIFT = { top: null, climb: 0, base: null, cloudTop: null, clouds: 'none' } as const;
const lift = (top: number) => ({ ...NO_LIFT, top, climb: 2 });
const fromSea = (metres: number) => ({ metres, overGround: false });
const fromGround = (metres: number) => ({ metres, overGround: true });
const squareOver = ([x, y]: Pos, half: number): readonly Pos[] => [
  [x - half, y - half],
  [x + half, y - half],
  [x + half, y + half],
  [x - half, y + half]
];
/** The position of Elfer, and its height, m. */
const ELFER = xy(47.0986, 11.3243);
const ALT = 1790;
/** A zone over Elfer from the ground up. */
const zone = (own: Partial<Airspace> = {}): Airspace => ({
  id: 'one',
  name: 'Stubai',
  kind: 'ctl',
  cls: 'D',
  floor: fromGround(0),
  ceiling: fromSea(Infinity),
  rings: [squareOver(ELFER, 60)],
  hours: unserved('airspace-hours'),
  ...own
});
const inZones = (zones: readonly Airspace[], weather: Feed = calmWeek()): void =>
  use(changed({ airspace: () => ready(zones) }, weather));
const elfer = async () => {
  await open('open:elfer');
  return S.site!;
};

describe('airspace that is not known', () => {
  it('makes a launch, a glide and a route incomplete', async () => {
    const isIncomplete = (): boolean => find('.head .mark').dataset['soft'] !== undefined;
    for (const acts of [['open:elfer'], ['open:elfer', 'glide'], ['route', 'route-load:stubai']]) {
      use(calmWeek());
      await open(...acts);
      const verdict = headMark();
      expect(isIncomplete()).toBe(false);
      for (const answer of [LOADING, blank('failed'), ready([], blank('failed'))]) {
        use(changed({ airspace: () => answer }, calmWeek()));
        await settle();
        expect([headMark(), isIncomplete()], acts.join()).toEqual([verdict, true]);
      }
    }
  });
  it('does not hide a zone that is known', async () => {
    const spot = await elfer();
    use(changed({ airspace: () => ready([zone({ kind: 'nogo' })], blank('failed')) }));
    expect(assess(spot, NOON).call.verdict).toBe('no');
  });
  it('is an empty row in the meteogram, and no cut', async () => {
    use(changed({ airspace: () => blank('failed') }));
    await open('open:elfer', 'page:meteogram');
    expect(has('[data-section=meteogram] [id^=air-blank]')).toBe(true);
    await open('open:elfer', 'zone:');
    expect(has('.nothing')).toBe(true);
  });
});

describe('the limits of a zone', () => {
  it('are above the ground or above the sea, and end at a hole', async () => {
    const spot = await elfer();
    const over = (own: Partial<Airspace>): string | null | undefined => {
      inZones([zone(own)]);
      const known = airspaceAt(spot);
      return known && known.name;
    };
    expect(over({})).toBe('Stubai');
    expect(over({ ceiling: fromGround(300) })).toBe('Stubai');
    expect(over({ floor: fromGround(300) })).toBeNull();
    expect(over({ ceiling: fromSea(ALT - 100) })).toBeNull();
    expect(over({ kind: 'notice' })).toBeNull();
    expect(over({ rings: [squareOver(ELFER, 60), squareOver(ELFER, 20)] })).toBeNull();
  });
  it('are drawn from the ground on, also below the launch', async () => {
    const drawn = async (floor: Airspace['floor']) => {
      inZones([zone({ floor, ceiling: fromSea(3000) })], feed);
      await open('open:elfer', 'page:windgram');
      const [area, chip] = [find('.pane-page .airspace-area'), find('.pane-page .zone-chip')];
      const [top, high] = ['y', 'height'].map(name => Number(area.getAttribute(name))) as [number, number];
      const hit = find('.pane-page .sky-art > [data-act^="zone:"]');
      expect(hit.getAttribute('aria-label')).toBe(hit.getAttribute('data-hold'));
      return { text: chip.textContent, label: hit.getAttribute('data-hold'), foot: top + high };
    };
    const [ground, sea, above] = [await drawn(fromGround(0)), await drawn(fromSea(0)), await drawn(fromGround(400))];
    const said = { text: 'D to 3000', label: 'Stubai, GND–3000 m MSL' };
    expect([ground, sea, above]).toMatchObject([said, said, { text: 'D 2190' }]);
    expect([ground, sea].map(({ foot }) => foot > above.foot + 40)).toEqual([true, true]);
  });
  it('are above the sea, also in pictures with heights above the launch', async () => {
    inZones([zone({ floor: fromSea(3000) })]);
    const texts: (string | undefined)[] = [];
    for (const acts of [[], ['above']]) {
      await open('open:elfer', 'page:windgram', ...acts);
      texts.push(textOf('.pane-page .zone-chip'));
    }
    expect(texts).toEqual(['D 3000', 'D 3000 MSL']);
  });
  it('are written in it on the map with its class, if the whole text has room and covers nothing', async () => {
    const written = async (...zones: readonly Airspace[]): Promise<readonly string[]> => {
      inZones(zones);
      await open('over:airspace');
      Object.assign(S.map, { x: ELFER[0], y: ELFER[1], launches: false });
      await settle();
      const { canvas } = mapStage()!.sheet('top');
      return inkOn(canvas).flatMap(({ kind, text = '' }) => (kind === 'text' && /^[DR] /.test(text) ? [text] : []));
    };
    const area = zone({ floor: fromGround(300), cls: 'R', id: 'two' });
    expect(await written(zone({ ceiling: fromSea(2100) }), area)).toEqual(['D to 2100', 'R 300 AGL']);
    const [x, y] = ELFER;
    const narrow = [
      [x - 60, y - 60],
      [x - 50, y - 60],
      [x + 60, y + 60],
      [x + 50, y + 60]
    ] as const;
    expect(await written(zone({ rings: [narrow] }))).toEqual([]);
    expect(await written(zone({ kind: 'notice' }))).toEqual([]);
  });
});

describe('the cut through the airspace', () => {
  const openCut = async (id = ''): Promise<string> => {
    await open('open:elfer', `zone:${id}`);
    return headText();
  };
  it('is marginal if the lift ends less than 100 m below the zone', async () => {
    const below = async (metres: number): Promise<string> => {
      inZones([zone({ floor: fromSea(2600) })], calmWeek({ lift: lift(2600 - metres) }));
      return openCut('one');
    };
    expect([await below(150), await below(50), await below(-50)]).toEqual([
      expect.stringMatching(/^In limits/),
      expect.stringMatching(/^Marginal/),
      expect.stringMatching(/^Marginal/)
    ]);
  });
  it('counts a zone at the ground while another one is open', async () => {
    const high = zone({ floor: fromSea(3000) });
    const with2 = async (...kinds: readonly Airspace['kind'][]): Promise<string | undefined> => {
      inZones([high, ...kinds.map(kind => zone({ id: 'two', kind }))], calmWeek({ lift: lift(1900) }));
      await openCut('one');
      return headMark();
    };
    expect([await with2(), await with2('ctl'), await with2('nogo')]).toEqual(['ok', 'care', 'no']);
  });
  it('has the top of the lift in its picture', async () => {
    inZones([zone({ floor: fromSea(2600) })], calmWeek({ lift: lift(5600) }));
    await openCut('one');
    const [, y] = /M[\d.-]+ ([\d.-]+)/.exec(find('.pane-page path.lift-end').getAttribute('d')!)!;
    expect(Number(y)).toBeGreaterThan(0);
  });
  it('holds its ground in high mountains without zones or lift above it', async () => {
    const high = { at: (x: number, y: number) => 4200 + Math.abs(x - ELFER[0]) + Math.abs(y - ELFER[1]) };
    use(changed({ airspace: () => ready([]), relief: () => ready(high) }, calmWeek({ lift: NO_LIFT })));
    await openCut();
    const picture = find('.pane-page svg[aria-label="Airspace cross-section"]');
    const h = Number(picture.getAttribute('height'));
    const ys = [
      ...picture
        .querySelector('path.ground')!
        .getAttribute('d')!
        .matchAll(/L[\d.-]+ ([\d.-]+)/g)
    ];
    expect(ys.length).toBeGreaterThan(100);
    expect(ys.map(([, y]) => Number(y)).filter(y => y < 0 || y > h)).toEqual([]);
  });
  it('is not known without a forecast of the lift', async () => {
    const zones = { airspace: () => ready([zone({ floor: fromGround(900) })]) };
    use(changed({ ...zones, week: () => blank('failed') }));
    await openCut('one');
    expect(headMark()).toBe('unknown');
  });
  it('has the wind above the ground of its place, the night and storms', async () => {
    const [x, y] = [196_100, 129_300];
    const ground = valueOf(feed.relief([x - 50, y - 50, x + 50, y + 50], 100))!.at(x, y)!;
    const windyFrom = async (height: number): Promise<string> => {
      const levels = (hour: Hour): Hour['levels'] =>
        calm(hour).levels.map(level => ({ ...level, ...(level.z > height ? blow(45, 60) : {}) }));
      use(eachHour(hour => ({ ...calm(hour), levels: levels(hour) })));
      await open(`here:${x},${y}`, 'zone:');
      return headText();
    };
    expect(await windyFrom(ground + 200)).toMatch(/^No-go, (Strong wind|Wind)/);
    expect(await windyFrom(ground + 3000)).not.toMatch(/^No-go/);
    use(calmWeek(STORM));
    expect(await openCut()).toBe('No-go, Thunderstorm');
    use(calmWeek({ lift: NO_LIFT }));
    await openCut();
    S.t = 22;
    await settle();
    expect(headText()).toBe('No-go, Night');
  });
  it('turns with the end of its line on the map, and is the same after a look at another place', async () => {
    inZones([zone()]);
    await openCut();
    const stage = mapStage()!;
    const [x, y] = stage.at(...S.zone!.at);
    finger(find('[data-id="cut-end"]'))
      .down(100, 100)
      .to(x + 40, y + 2)
      .to(x + 90, y + 2)
      .up();
    await settle();
    expect(S.zone!.azimuth).toBe(90);
    const { zone: turned } = S;
    await go(`tap:${ELFER[0]},${ELFER[1] - 60}`);
    expect(S.pane).toBe('launch');
    await go('leave');
    expect([S.pane, S.zone]).toEqual(['zone', turned]);
  });
  it('opens the zone over the place, and distinguishes two with the same name', async () => {
    const [x, y] = ELFER;
    const beside = zone({ id: 'beside', name: 'Beside', rings: [squareOver([x + 40, y], 20)] });
    inZones([beside, zone({ id: 'over', name: 'Over', floor: fromSea(2900) })]);
    await openCut();
    expect(textOf('.zone-row h2')).toBe('Over');
    inZones([zone(), zone({ id: 'two', cls: 'E', floor: fromGround(900) })]);
    await openCut('two');
    const classes = [textOf('.zone-class [aria-hidden]')];
    for (const _ of [1, 2]) {
      await go('zone-next:1');
      classes.push(textOf('.zone-class [aria-hidden]'));
    }
    expect(classes).toEqual(['E', 'D', 'E']);
  });
});
