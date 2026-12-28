/** Caching of the static glide profile SVG and invalidation across hidden global state dependencies. */
import { expect, it } from 'vitest';
import { IMPERIAL, kmh, type Pos } from '@av/pilot';
import { invalidate } from '../src/core/feed.ts';
import { beat, drawNow, render } from '../src/core/frames.ts';
import { S } from '../src/core/state.ts';
import { glideNow } from '../src/glide/model.ts';
import { glideProfile } from '../src/glide/profile.ts';
import { eachHour, find, open, settle, use } from './app.ts';
import { calm, calmWeek } from './weather.ts';

const GOAL: Pos = [195_912, 129_480];

it('caches the static glide profile across wing moves and invalidates on global state changes', async () => {
  use(calmWeek());
  await open('open:elfer', 'glide', `tap:${GOAL.join()}`);
  const profileSvg = (): Element => find('.glide-picture > svg:first-child');
  const firstChild = profileSvg().firstChild;
  const wingBefore = find('.glide-picture > svg.wing-over').innerHTML;

  S.glide.along = glideNow()!.line!.metres * 0.4;
  beat();
  await settle();
  expect(profileSvg().firstChild).toBe(firstChild);
  expect(find('.glide-picture > svg.wing-over').innerHTML).not.toBe(wingBefore);

  /* full draw still hits cache despite glideStart() allocating a fresh Start object */
  S.glide.along = glideNow()!.line!.metres * 0.6;
  render();
  drawNow();
  expect(profileSvg().firstChild).toBe(firstChild);

  /* hidden global dependencies invalidate the static scene cache */
  const now = glideNow()!;
  const land = { start: now.start, relief: now.map.relief, zones: now.zones };
  const base = glideProfile(now.line!, land, 390, 136);
  expect(glideProfile(now.line!, land, 390, 136)).toBe(base);

  const metric = S.units;
  S.units = IMPERIAL;
  expect(glideProfile(now.line!, land, 390, 136)).not.toBe(base);
  S.units = metric;

  S.glide.startHeight += 20;
  expect(glideProfile(now.line!, land, 390, 136)).not.toBe(base);
  S.glide.startHeight -= 20;

  S.wing = { ...S.wing, goalHeight: S.wing.goalHeight + 50 };
  expect(glideProfile(now.line!, land, 390, 136)).not.toBe(base);
  S.wing = { ...S.wing, goalHeight: S.wing.goalHeight - 50 };

  expect(glideProfile(now.line!, land, 390, 136, { hasHandle: false })).not.toBe(base);

  /* dataVersion and hour changes invalidate the windsock/cloud sky art */
  use(calmWeek({ speed: 30, gust: kmh(30) }));
  expect(glideProfile(now.line!, land, 390, 136)).not.toBe(base);

  use(eachHour((hour, t) => calm(hour, { speed: t % 24 === 15 ? 25 : 5 })));
  invalidate();
  const at13 = glideProfile(now.line!, land, 390, 136);
  S.t = 15;
  expect(glideProfile(now.line!, land, 390, 136)).not.toBe(at13);
});
