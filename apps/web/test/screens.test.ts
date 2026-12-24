// @vitest-environment happy-dom
import { blank, ready, type Box } from '@av/feed';
import { bareSpot } from '@av/pilot';
import { createSampleFeed } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hoursOf, launchBars, mapBars, speaker } from '../src/core/bars.ts';
import { follow } from '../src/core/follow.ts';
import { readLink } from '../src/core/link.ts';
import { connect, look } from '../src/core/world.ts';
import { watch } from '../src/core/run.ts';
import { launchesInView } from '../src/map/scene.tsx';
import { KEYS } from '../src/pages/words.ts';
import { frame } from '../src/shell/size.ts';
import { reset } from '../src/core/state.ts';
import { faults, KEPT, NOON, openPhone, S, SCREENS } from './phone.ts';

const phone = await openPhone();
const walk = async (acts: readonly string[]): Promise<string[]> => {
  reset({ t: NOON, routes: KEPT });
  await phone.settle();
  await phone.go(...acts);
  return faults(phone.root);
};
it('has the right screen open', async () => {
  await walk(SCREENS.wave!);
  expect([S.pane, S.page, S.route.points.length]).toEqual(['route', 'wave', 4]);
  await walk(SCREENS['on launch in 3D']!);
  expect([S.relief, S.stand, S.site?.id]).toEqual([true, true, 'elfer']);
});
it("shows a sent link first, judged as it was sent, and then the map with the reader's own limits", async () => {
  await walk([]);
  const own = S.limits;
  follow(
    readLink('?site=47.09860,11.32430&by=student&limits=15,20,15,1.2,300&sent=2026-08-12T18:00Z&t=2026-08-13T10:00Z')
  );
  await phone.settle();
  expect([S.full, S.pilot, S.site?.id, phone.root.querySelector('.guest-words')?.textContent]).toEqual([
    'guest',
    'student',
    'elfer',
    'Checked against student limits: wind 15, gusts 20 km/h.'
  ]);
  expect(faults(phone.root)).toEqual([]);
  await phone.go('show:guide', 'shut');
  expect(S.full).toBe('guest');
  await phone.go('shut');
  expect([S.full, S.pilot, S.limits, S.sent]).toEqual([null, 'local', own, null]);
});
it('lets the launch in the middle speak while no server knows them all, and says which', async () => {
  const names = () => [...phone.root.querySelectorAll('.mark-pin > span')].map(({ textContent }) => textContent);
  await walk([]);
  expect([speaker(), names()]).toEqual([null, []]);
  connect(createSampleFeed({ assets: sampleAssets(), gaps: true }));
  await walk([]);
  const { x, y } = S.map;
  const nearest = [...launchesInView()].sort(
    ({ spot: a }, { spot: b }) => Math.hypot(a.at[0] - x, a.at[1] - y) - Math.hypot(b.at[0] - x, b.at[1] - y)
  )[0]!.spot;
  expect([speaker()?.id, names()]).toEqual([nearest.id, [nearest.name]]);
  expect(hoursOf('main', 2)).toEqual({ state: 'ready', value: launchBars(nearest, 2) });
  connect(phone.feed);
});
it('judges a glide with nowhere to land by its launch, and from anywhere else not at all', async () => {
  const head = () => phone.root.querySelector<HTMLElement>('.head')?.dataset['tone'];
  connect(createSampleFeed({ assets: sampleAssets(), gaps: true }));
  await walk(['open:elfer', 'glide']);
  const bars = launchBars(S.site!, 0);
  expect(hoursOf('main', 0)).toEqual({ state: 'ready', value: bars });
  expect(new Set(bars.map(({ verdict }) => verdict)).size).toBeGreaterThan(1);
  for (const [i, { verdict }] of bars.entries()) {
    await phone.go(`hour:${i + 6}`);
    expect(head(), `at ${i + 6}`).toBe(verdict);
  }
  expect(phone.root.querySelector('[data-act=glide-wind] b')?.textContent).not.toBe('0');
  S.glide = { ...S.glide, from: { kind: 'spot', at: [S.map.x, S.map.y] }, goal: null };
  await phone.settle();
  expect([head(), hoursOf('main', 0)]).toEqual(['plain', mapBars(0)]);
  connect(phone.feed);
});
it('judges nothing that stands on unknown ground', async () => {
  const { feed } = phone;
  const bare = (view: Box) => {
    const read = feed.launches(view);
    return read.state === 'ready' ? ready(read.value.map(bareSpot)) : read;
  };
  connect(
    new Proxy(feed, {
      get: (own, name) =>
        name === 'launches' ? bare : name === 'spot' ? () => blank('failed') : Reflect.get(own, name)
    })
  );
  await walk([]);
  S.saved = [
    bareSpot({ id: '47.09860,11.32430', name: 'Elfer', area: '', lat: 47.0986, lon: 11.3243, kind: 'launch' })
  ];
  await phone.go('board');
  expect([...phone.root.querySelectorAll('.mark-pin')].length).toBeGreaterThan(3);
  expect([
    launchesInView().every(({ look: { call } }) => call.verdict === 'unknown'),
    look(S.saved[0]!, NOON).call.verdict,
    S.saved[0]!.name
  ]).toEqual([true, 'unknown', 'Elfer']);
  await phone.go('open:47.09860,11.32430');
  expect([
    S.site,
    S.want?.name,
    phone.root.querySelector('.nothing [data-act=retry]') !== null,
    faults(phone.root)
  ]).toEqual([null, 'Elfer', true, []]);
  connect(feed);
  await phone.settle();
  expect(S.site?.alt).toBe(1790);
});
const complaints = vi.spyOn(console, 'error');
afterEach(() => {
  expect(complaints).not.toHaveBeenCalled();
});

it.each([
  [390, 844],
  [1280, 800]
])(
  'knows every key it lists, at %i × %i',
  async (w, h) => {
    const NAMES: Readonly<Record<string, string>> = {
      '←': 'ArrowLeft',
      '→': 'ArrowRight',
      PgUp: 'PageUp',
      PgDn: 'PageDown',
      Space: ' ',
      Esc: 'Escape',
      Enter: 'Enter',
      '−': '-'
    };
    const dead: string[] = [];
    Object.assign(frame, { w, h });
    const heard = vi.fn();
    const off = watch(heard);
    for (const [keys] of KEYS)
      for (const key of keys) {
        if (key === 'Ctrl Z') continue;
        reset({ t: NOON });
        await phone.go('open:elfer');
        const before = JSON.stringify([S.map, S.t, S.theme]);
        heard.mockClear();
        const event = new KeyboardEvent('keydown', {
          key: NAMES[key] ?? key.toLowerCase(),
          bubbles: true,
          cancelable: true
        });
        document.body.dispatchEvent(event);
        await phone.settle();
        if (
          !event.defaultPrevented ||
          (!heard.mock.calls.length && before === JSON.stringify([S.map, S.t, S.theme]) && !S.model && !S.tall)
        )
          dead.push(key);
        dispatchEvent(new Event('blur'));
      }
    off();
    Object.assign(frame, { w: 390, h: 844 });
    await walk([]);
    expect(dead).toEqual([]);
  },
  40_000
);
describe.each(Object.entries(SCREENS))('%s', (_name, acts) => {
  it('has a name for every button and a meaning for every tap', async () => {
    expect(await walk(acts)).toEqual([]);
  });
  it('says so where the server has nothing', async () => {
    connect(createSampleFeed({ assets: sampleAssets(), gaps: true }));
    expect(await walk(acts)).toEqual([]);
    connect(phone.feed);
  });
});
