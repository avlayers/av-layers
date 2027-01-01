/** Live feeds lack some capabilities of the sample week. */
import { expect, it, vi } from 'vitest';
import { waitingFeed } from '@av/feed';
import * as versions from '@av/versions';
import { feed, fullFeed, go, has, nameOf, open, textOf, use } from './app.ts';

it('keeps the source disclosure on the live map beside open panes', async () => {
  const { invented: _invented, ...live } = feed;
  use(live);
  for (const action of ['open:elfer', 'route', 'glide']) {
    await open(action);
    expect(textOf('.credit')).toContain('© OSM');
  }
});

it('shows downloads only when supported and explains where v1 offers them', async () => {
  expect(waitingFeed().savesAreas).toBe(false);
  vi.spyOn(versions, 'loadVersions').mockResolvedValue([
    { name: 'v1', path: '/' },
    { name: 'v2', path: '/v2/' }
  ]);
  await open('show:settings');
  expect(has('[data-act="show:offline"]')).toBe(false);
  expect(textOf('.settings')).toContain('Use v1 for offline areas');
  use(fullFeed);
  await open('show:settings');
  expect(has('[data-act="show:offline"]')).toBe(true);
  expect(textOf('.settings')).not.toContain('Use v1 for offline areas');
  await go('shut', 'open:elfer', 'save');
  expect(nameOf('[data-act=save]')).toBe('Saved for offline use');
});
