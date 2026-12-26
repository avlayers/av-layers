// @vitest-environment happy-dom
/** The numbers and signs over the 3D view: which of them are there when there is not room for all. */
import { render } from 'preact';
import { afterEach, describe, expect, it } from 'vitest';
import { World, type FrameContext, type Puff, type Vec3 } from '@av/map/relief';
import { kmh, xy } from '@av/pilot';
import { read } from '@av/sky';
import { noon } from '../../../packages/pilot/test/noon.ts';
import { Labels } from '../src/relief/labels/Labels.tsx';
import type { HeightMark } from '../src/relief/objects/index.ts';
import type { Weather } from '../src/relief/weather/index.ts';
import { openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
await phone.walk([]);
const page = document.body.appendChild(document.createElement('div'));
afterEach(() => {
  render(null, page);
});

const land = { at: () => 1000 };
const world = new World(xy(47.26, 11.39), land, land);
/** Looks at the mast from the side: 100 px for each kilometre. */
const context: FrameContext = {
  world,
  axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
  eye: [0, 2, 8],
  zoom: 8,
  isFromLaunch: false,
  dt: 0,
  w: 390,
  h: 500,
  toScreen: ([x, y, z]: Vec3) => (Math.abs(x) < 2 ? [195 + x * 100, 450 - y * 100, 8 - z] : null),
  isHidden: () => false
};
const weather = (own: Partial<Weather> = {}): Weather =>
  ({ t: 13, air: read(noon()), puffs: [], lacks: null, ...own }) as unknown as Weather;
interface Shown {
  readonly marks?: readonly HeightMark[];
  readonly over?: Weather;
}
function show({ marks = [], over = weather() }: Shown): readonly HTMLElement[] {
  const open = { kind: 'launch', spot: null, points: [], path: [] } as const;
  render(<Labels {...{ context, marks, open, weather: over }} blocked={[]} flight={null} />, page);
  return [...page.querySelectorAll<HTMLElement>('.relief-label')];
}
const textsOf = (labels: readonly HTMLElement[], kind: string): readonly string[] =>
  labels.filter(({ dataset }) => dataset['kind'] === kind).map(({ textContent }) => textContent);

describe('the mast', () => {
  const at = (z: number): Vec3 => [0, z / 1000, 0];
  const wind = (z: number, speed: number): HeightMark => ({
    ...{ kind: 'wind', at: at(z), z, speed: kmh(speed), verdict: 'ok' },
    /* to the left */
    head: [-0.6, z / 1000, 0]
  });
  it('has the top of the lift and the cloud base, also at one height', () => {
    const labels = show({
      marks: [
        { kind: 'top', at: at(2600), z: 2600, climb: 2 },
        { kind: 'base', at: at(2600), z: 2600 },
        wind(2600, 30),
        wind(2400, 12)
      ]
    });
    expect([textsOf(labels, 'top'), textsOf(labels, 'base')]).toEqual([['2,600'], ['2,600']]);
    expect(textsOf(labels, 'wind')).toContain('12');
  });
  it('has the strongest wind if there is not room for all', () => {
    const labels = show({ marks: [wind(2000, 8), wind(2050, 34), wind(2100, 15), wind(2150, 9), wind(2200, 11)] });
    const winds = textsOf(labels, 'wind');
    expect(winds.length).toBeLessThan(5);
    expect(winds).toContain('34');
  });
  it('has the number of a wind ahead of its arrow if there is no room beside the mast', () => {
    const labels = show({ marks: [{ kind: 'top', at: at(2600), z: 2600, climb: 2 }, wind(2550, 20)] });
    const number = labels.find(({ dataset }) => dataset['kind'] === 'wind')!;
    expect(Number.parseFloat(number.style.getPropertyValue('--x'))).toBeLessThan(195 - 60);
  });
  it('is not read out, because the open pane has the same values with their names', () => {
    const labels = show({ marks: [wind(2000, 8), { kind: 'base', at: at(2600), z: 2600 }] });
    expect(labels.map(label => label.getAttribute('aria-hidden'))).toEqual(labels.map(() => 'true'));
  });
});
it('has bolts below the nearest nine thunderclouds in the picture', () => {
  const tower = (east: number, north: number): Puff => ({
    at: [world.middle[0] + east, world.middle[1] - north],
    ...{ z: 2000, wide: 2, kind: 'tower', strength: 1 }
  });
  const far = Array.from({ length: 9 }, (_, i) => tower(i, 150));
  const near = Array.from({ length: 12 }, (_, i) => tower(i, 40 + i));
  const outside = tower(200, 0);
  const signs = show({ over: weather({ puffs: [outside, ...far, ...near] }) }).filter(
    ({ dataset }) => dataset['kind'] === 'sign'
  );
  const lefts = signs.map(({ style }) => Number.parseFloat(style.getPropertyValue('--x')));
  const expected = near.slice(0, 9).map(({ at }) => context.toScreen(world.toPoint(...at, 0))![0] - 23);
  expect(lefts).toEqual(expected.map(left => expect.closeTo(left, 0)));
});
it.each([
  ['forecast', 'No forecast'],
  ['cloud', 'No cloud base data']
] as const)('says that the %s is missing', (lacks, name) => {
  show({ over: weather({ lacks }) });
  expect(page.querySelector('.relief-lack')!.getAttribute('aria-label')).toBe(name);
});
