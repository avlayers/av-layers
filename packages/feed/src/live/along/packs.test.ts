import { expect, it } from 'vitest';
import { routePackLayout } from '@av/contracts/route-pack';
import { AGREEMENT_CASES, compareDayReaders, daySwapHarness, readStubbedMismatch } from '../../../test/day-packs.ts';
import { CYCLE, HOUR } from '../../../test/served.ts';
import { blank } from '../../reading.ts';

it('rejects an equal-length day swap through ApiClient + feed without caching or supplying any time, then recovers on valid retry', async () => {
  const h = daySwapHarness();
  expect([h.day1[0], h.day1.length, h.day2[0], h.day2.length]).toEqual(['f003', 24, 'f027', 24]);
  const failed = await h.settle(true);
  expect([failed.lack, h.requests.held('route-pack'), h.fetches()]).toEqual([blank('failed'), [], 1]);
  for (let hr = 3; hr <= 26; hr++) expect(failed.at({ lat: 0, lon: 0 }, CYCLE + hr * HOUR)).toBeNull();
  h.serveDay1();
  const ok = await h.settle(false);
  expect(ok.at({ lat: 0, lon: 0 }, h.f003Ms)!.now).toMatchObject({
    id: 'f003',
    layers: { 'precip-rate': { value: 10 } }
  });
  expect(routePackLayout(h.build.manifest)).toBe(h.layout);
});

it.each(AGREEMENT_CASES)(
  'agrees between client and feed on %s (%s) across local midnight rollover and reuses the layout plan',
  async (kind, label, reasonCode) => {
    const { build, plan, rows } = await compareDayReaders(kind, reasonCode);
    expect([plan.days[0], plan.days[1]![0]]).toEqual([['f22', 'f23', 'f24', 'f25'], 'f26']);
    for (const row of rows) {
      expect([row.frameId, row.feed]).toEqual([row.id, row.client]);
      expect([row.hazard, row.incomplete]).toEqual([null, label === 'missing-flag']);
    }
    expect(routePackLayout(build.manifest)).toBe(plan);
  }
);

it('refuses mismatched day or build packs in packs.ts even if a custom routePack stub bypasses ApiClient', async () => {
  expect([await readStubbedMismatch('wrong-day'), await readStubbedMismatch('wrong-build')]).toEqual([null, null]);
});
