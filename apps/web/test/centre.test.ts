import { expect, it } from 'vitest';
import { ready, type Feed, type Field, type FieldId } from '@av/feed';
import { S } from '@av/state';
import { mapStage } from '../src/map/MapView.tsx';
import { changed, DESKTOP, feed, FROM, go, open, pass, PHONE, resize, settle, textOf, use } from './app.ts';

const withFields = (fields: Partial<Record<FieldId, Field['at']>>): Feed =>
  changed({ field: (id, ...how) => (fields[id] ? ready({ at: fields[id], from: FROM }) : feed.field(id, ...how)) });

it('has the values at the centre of the map on a phone, following the map as it moves, and none on a wide screen', async () => {
  resize(PHONE);
  let climb = 2.4;
  use(withFields({ climb: () => climb }));
  await open();
  Object.assign(S.map, { layer: 'climb' });
  await settle();
  /* loaded after the first forecast */
  await pass(500);
  expect(textOf('.centred')).toContain('2.4 m/s');
  /* a glide step of the map, with no render of the app */
  climb = 3.1;
  mapStage()!.draw();
  await pass(50);
  expect(textOf('.centred')).toContain('3.1 m/s');
  /* a place reads its own point */
  await go('open:elfer');
  expect(textOf('.centred')).toBeUndefined();
  await go('close');
  expect(textOf('.centred')).toContain('3.1 m/s');
  resize(DESKTOP);
  await settle();
  expect(textOf('.centred')).toBeUndefined();
});
