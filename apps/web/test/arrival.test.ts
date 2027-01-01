/** Forecasts opened from a route refer to a flight arrival. */
import { describe, expect, it } from 'vitest';
import { blank, clockAt, LOADING, ready, type Feed } from '@av/feed';
import { step, xy } from '@av/pilot';
import { clockNow, forecastHourMs, msOf, S, timeOf } from '@av/state';
import { writeLink } from '@av/state/link';
import { noon } from '../../../packages/pilot/test/noon.ts';
import { routeNow, selectedPlace } from '../src/route/flight.ts';
import { changed, find, go, open, setLine, settle, tap, use } from './app.ts';
import { calmWeek } from './weather.ts';

const now = Date.UTC(2026, 7, 13, 8);
function calmRoute(clock: Feed['clock'], stamps: number[] = []) {
  use(
    changed(
      {
        clock,
        along: (_points, _choice, ms) => {
          stamps.push(ms);
          return ready({ at: () => noon({ speed: 0 }) });
        },
        relief: () => ready({ at: () => 700 }),
        launches: () => ready([]),
        airspace: () => ready([])
      },
      calmWeek({ speed: 0 })
    )
  );
}
const lisbon = xy(41.91, -8.7);
const madrid = xy(42.46, -8.72);
const button = (name: string) => `[data-act="${name}"]`;
it('starts a new route at the hour shown in the turnpoint forecast', async () => {
  use(calmWeek());
  await open('route', 'route-load:stubai', 'route-ground', 'route-pick:1');
  const departure = msOf(S.t);
  await tap(button('route-here'));
  const arrival = msOf(S.t);
  expect(arrival).toBeGreaterThan(departure);
  await go('page:info');
  await tap(button('route-from'));
  expect([S.pane, S.route.points.length, msOf(S.t)]).toEqual(['route', 1, arrival]);
});
describe.each(['route-here', 'route-glide'])('%s', command => {
  it.each([
    ['Europe/Lisbon', 'Europe/Madrid'],
    ['Europe/Madrid', 'Europe/Lisbon'],
    ['Asia/Karachi', 'Asia/Kolkata'],
    ['Asia/Kolkata', 'Asia/Karachi'],
    ['UTC', 'UTC']
  ] as const)('opens the same forecast instant from %s to %s', async (from, to) => {
    const reverse = from === 'Europe/Madrid';
    const [start, end] = reverse ? ([madrid, lisbon] as const) : ([lisbon, madrid] as const);
    calmRoute(({ lat }) => clockAt(lat < 42.1 !== reverse ? from : to, now));
    await open('route', setLine(start, end), 'route-ground', 'route-pick:1');
    const departure = S.t;
    expect(clockNow().zone).toBe(from);
    const expected = Math.round(msOf(Math.round(selectedPlace()!.t!)) / 3600000) * 3600000;
    await tap(button(command));
    expect(clockNow().zone).toBe(to);
    expect(new URLSearchParams(writeLink(S, clockNow())).get('t')).toBe(
      new Date(expected).toISOString().replace('.000Z', 'Z')
    );
    await go('back');
    expect([clockNow().zone, S.pane, S.t]).toEqual([from, 'route', departure]);
  });
  it('never substitutes tomorrow morning for an arrival at midnight', async () => {
    calmRoute(({ lat }) => clockAt(lat < 42.1 ? 'Europe/Lisbon' : 'Europe/Madrid', now));
    await open('route', setLine(lisbon, madrid), 'route-ground', 'later:7', 'route-pick:1');
    const arrival = forecastHourMs(clockNow(), selectedPlace()!.t!);
    expect(arrival).toBe(Date.UTC(2026, 7, 13, 22));
    const departure = msOf(S.t);
    expect(find<HTMLButtonElement>(button(command)).disabled).toBe(true);
    await go(command);
    expect([S.pane, msOf(S.t)]).toEqual(['route', departure]);
  });
  it('keeps the departure instant under the destination and on direct return', async () => {
    const clock: Feed['clock'] = ({ lat }) => clockAt(lat < 42.1 ? 'Europe/Lisbon' : 'Europe/Madrid', now);
    calmRoute(clock);
    await open('route', setLine(lisbon, madrid), 'route-ground', 'route-pick:1');
    const departure = msOf(S.t);
    const linked = S.linked;
    await go(command);
    const stamps: number[] = [];
    calmRoute(clock, stamps);
    await settle();
    expect(msOf(timeOf('route'))).toBe(departure);
    expect(new Set(stamps)).toEqual(new Set([departure]));
    await go('route');
    expect([S.pane, clockNow().zone, msOf(S.t), S.linked]).toEqual(['route', 'Europe/Lisbon', departure, linked]);
  });
  it('waits for the civil border before opening an arrival', async () => {
    const base = clockAt('Europe/Lisbon', now);
    calmRoute(() => ({ ...base, lack: LOADING }));
    await open('route', setLine(lisbon, madrid), 'route-ground', 'route-pick:1');
    const departure = msOf(S.t);
    const arrival = msOf(Math.round(selectedPlace()!.t!));
    expect(find<HTMLButtonElement>(button(command)).disabled).toBe(true);
    await go(command);
    expect(S.pane).toBe('route');
    calmRoute(({ lat }) => clockAt(lat < 42.1 ? 'Europe/Lisbon' : 'Europe/Madrid', now));
    await settle();
    await tap(button(command));
    expect(msOf(S.t)).toBe(arrival);
    await go('back');
    expect(msOf(S.t)).toBe(departure);
  });
  it('cannot open a polar day arrival beyond the last local hour while zones load or retry', async () => {
    const summer = Date.UTC(2026, 5, 21, 8);
    const start = xy(69.65, 18.96);
    const device = clockAt('UTC', summer);
    calmRoute(() => ({ ...device, lack: LOADING }));
    await open('route', setLine(start, step(start, 145, 60000)), 'route-ground', 'later:5', 'route-pick:1');
    const departure = msOf(S.t);
    const arrival = Date.UTC(2026, 5, 21, 21);
    const blocked = async () => {
      expect(forecastHourMs(clockNow(), selectedPlace()!.t!)).toBe(arrival);
      expect(find<HTMLButtonElement>(button(command)).disabled).toBe(true);
      await go(command);
      expect([S.pane, msOf(S.t)]).toEqual(['route', departure]);
    };
    await blocked();
    calmRoute(() => ({ ...device, lack: blank('failed') }));
    await settle();
    await blocked();
    calmRoute(() => clockAt('Europe/Oslo', summer));
    await settle();
    await blocked();
    await go('later:-1');
    await tap(button(command));
    expect([S.t, msOf(S.t)]).toEqual([22, Date.UTC(2026, 5, 21, 20)]);
  });
  it.each(['route-pick:1', 'route-at:2250'])('blocks a stalled arrival at %s', async selection => {
    use(calmWeek({ from: 45, speed: 25 }));
    await open('open:elfer');
    const start = S.site!.at;
    await go('route', setLine(start, step(start, 45, 2500)), selection);
    expect(routeNow()?.stalledAt).toBe(0);
    expect(selectedPlace()?.kind).toBe('stalled');
    expect(find<HTMLButtonElement>(button(command)).disabled).toBe(true);
    await go(command);
    expect(S.pane).toBe('route');
  });
  it.each(['route-pick:1', 'route-at:2250'])(
    'requires arrival data at %s while leaving departure usable',
    async selection => {
      use(changed({ along: () => LOADING }));
      await open('route', 'route-load:stubai', selection);
      const disabled = () => find<HTMLButtonElement>(button(command)).disabled;
      expect(selectedPlace()?.kind).toBe('pending');
      expect(disabled()).toBe(true);
      await go(command);
      expect(S.pane).toBe('route');
      use(changed({ along: () => blank('offline') }));
      await settle();
      expect(disabled()).toBe(true);
      await go(command);
      expect(S.pane).toBe('route');
      use(calmWeek());
      await settle();
      expect(selectedPlace()?.kind).toBe('ready');
      expect(disabled()).toBe(false);
      use(changed({ along: () => LOADING }));
      await go('route-pick:0');
      expect(disabled()).toBe(false);
      await tap(button(command));
      expect(S.pane).toBe(command === 'route-here' ? 'launch' : 'glide');
    }
  );
});
