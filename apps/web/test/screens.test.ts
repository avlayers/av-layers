// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { S } from '../src/core/state.ts';
import { connect } from '../src/core/world.ts';
import { openPhone, quietly, sampleFeed } from './phone.ts';
import { SCREENS } from './screens.ts';

quietly();
const phone = await openPhone();

it('has the right screen open', async () => {
  await phone.walk(SCREENS['wave']!);
  expect([S.pane, S.page, S.route.points.length]).toEqual(['route', 'wave', 4]);
  await phone.walk(SCREENS['on launch in 3D']!);
  expect([S.relief, S.stand, S.site?.id]).toEqual([true, true, 'elfer']);
  await phone.walk(SCREENS['tow field']!);
  expect([S.site?.id, S.site?.flat]).toEqual(['aying', true]);
});

describe.each(Object.entries(SCREENS))('%s', (_name, acts) => {
  it('has a name for every button and a meaning for every tap', async () => {
    expect(await phone.walk(acts)).toEqual([]);
  });
  it('says so where the server has nothing', async () => {
    connect(sampleFeed({ gaps: true }));
    expect(await phone.walk(acts)).toEqual([]);
    connect(phone.feed);
  });
});
