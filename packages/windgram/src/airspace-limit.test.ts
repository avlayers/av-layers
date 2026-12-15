import { describe, expect, it } from 'vitest';
import { cardAirspace, flightLevelM, UNKNOWN_AIRSPACE, limitsFlight, limitHeightM, siteFineTerrainM, type ChartAirspace, type ChartLimit } from './airspace-limit.ts';

const level = (pressureHpa: number, heightM: number) => ({ pressureHpa, heightM }) as never;

describe('flight levels', () => {
  it('finds a flight level on the hour’s pressure profile, in ln p', () => {
    const levels = [level(850, 1500), level(700, 3100), level(1000, 100), level(500, 5700)];
    // FL100 is 696.8 hPa: just above the 700 hPa level.
    expect(flightLevelM(levels, 100)).toBeCloseTo(3100 + 2600 * Math.log(700 / 696.8) / Math.log(700 / 500), 0);
    expect(flightLevelM(levels, 50)).toBeCloseTo(1500 + 1600 * Math.log(850 / 843.1) / Math.log(850 / 700), 0);
    expect(flightLevelM(levels.slice(0, 2), 200)).toBeNull();
  });

  it('falls back to the conservative height without a profile, and stands AGL limits on the ground', () => {
    const hour = { levels: [], modelTerrainM: 400, fineTerrainM: 650 } as never;
    expect(limitHeightM({ m: 1400, fl: 65 }, hour)).toBe(1400);
    expect(limitHeightM({ m: 300, agl: true }, hour)).toBe(950);
    expect(limitHeightM({ m: 300, agl: true }, { ...(hour as object), fineTerrainM: null } as never)).toBe(700);
    expect(limitHeightM({ m: 1219 }, hour)).toBe(1219);
    // No hour: on sea level.
    expect(limitHeightM({ m: 300, agl: true }, undefined)).toBe(300);
  });
});

describe('cardAirspace', () => {
  it('shows ? for airspace that failed to load, even without ground', () => {
    expect(cardAirspace([UNKNOWN_AIRSPACE], undefined)).toMatchObject({ unknown: true, cls: '?', tags: [] });
  });

  const hour = { levels: [level(1000, 100), level(850, 1500), level(700, 3100), level(500, 5700)], modelTerrainM: 480, fineTerrainM: 500 };
  const at = (m: number, text = String(m), more: Partial<ChartLimit> = {}): ChartLimit => ({ m, text, ...more });
  const zone = (tag: string, kind: ChartAirspace['kind'], floor: ChartAirspace['floor'], ceiling: ChartAirspace['ceiling'], cls = 'D'): ChartAirspace =>
    ({ tag, kind, cls, floor, ceiling });
  const ctr = zone('CTR', 'ctl', null, at(1219, '4000')), tma = zone('TMA', 'ctl', at(2240, 'FL95', { fl: 95 }), at(6000, 'FL195', { fl: 195 }), 'C');

  it('lists class G requirements separately from ceiling rank and zone count', () => {
    const radio = zone('G', 'radio', null, at(2000), 'G');
    const tmz = { ...radio, equipment: 'TMZ' as const }, rmz = { ...radio, equipment: 'RMZ' as const };
    expect(cardAirspace([tmz], hour)).toMatchObject({ equipment: [{ code: 'TMZ' }], tags: [], top: '' });
    expect(cardAirspace([rmz], undefined)?.equipment?.[0]?.code).toBe('RMZ');
    expect(cardAirspace([tmz, ctr, rmz], hour)).toMatchObject({ tags: ['CTR'], top: '4000', equipment: [{ code: 'TMZ' }, { code: 'RMZ' }] });
    expect(cardAirspace([tmz], hour, 2100)).toBeNull();
    expect(cardAirspace([radio], hour)).toBeNull();
  });

  it('is the zone you are in from the surface, as published, the others listed after it', () => {
    expect(cardAirspace([tma, ctr], hour)).toEqual({ kind: 'ctl', cls: 'D', inside: true, top: '4000', bottom: 'SFC', tags: ['CTR', 'TMA'] });
    expect(cardAirspace([zone('CTR', 'ctl', null, null)], hour)).toMatchObject({ top: 'UNL', bottom: 'SFC' });
  });

  it('ranks no-go over controlled over danger inside, then the lowest top', () => {
    const r = zone('R', 'nogo', null, at(3000)), d = zone('DNG', 'danger', null, at(800));
    expect(cardAirspace([ctr, d, r], hour)).toMatchObject({ kind: 'nogo', top: '3000', tags: ['R', 'CTR', 'DNG'] });
    expect(cardAirspace([d, ctr], hour)).toMatchObject({ kind: 'ctl', top: '4000' });
    expect(cardAirspace([d], hour)).toMatchObject({ kind: 'danger', top: '800' });
    // A mislabelled surface FIR can't hide the CTR: the lower top wins.
    expect(cardAirspace([zone('FIR', 'ctl', at(0, 'SFC', { agl: true }), at(14000), 'A'), ctr], hour)).toMatchObject({ cls: 'D', top: '4000' });
  });

  it('is the lowest floor above the ground otherwise, at the hour\'s pressure', () => {
    // FL95 sits near 2,980 m on this hour's pressure.
    expect(cardAirspace([zone('HIGH', 'ctl', at(3100), null), tma], hour)).toMatchObject({ cls: 'C', inside: false, top: 'FL195', bottom: 'FL95' });
    expect(cardAirspace([zone('HIGH', 'ctl', at(2800), null), tma], hour)).toMatchObject({ bottom: '2800' });
    // Without a profile, at its cautious 2,240 m.
    expect(cardAirspace([zone('HIGH', 'ctl', at(2800), null), tma], { ...hour, levels: [] })).toMatchObject({ bottom: 'FL95' });
  });

  it('stands ground limits on the hour\'s ground and ignores RMZ, TMZ and zones under the ground', () => {
    const r = zone('R', 'nogo', at(150, '500 AGL', { agl: true }), at(600, '2000 AGL', { agl: true }));
    expect(cardAirspace([r], hour)).toMatchObject({ inside: false, top: '2000 AGL', bottom: '500 AGL' });
    expect(cardAirspace([zone('R', 'nogo', null, at(20, '60 AGL', { agl: true }))], hour)).toMatchObject({ inside: true });
    expect(cardAirspace([zone('RMZ', 'radio', null, null), zone('LOW', 'ctl', null, at(400))], hour)).toBeNull();
    expect(cardAirspace([], hour)).toBeNull();
    expect(cardAirspace([ctr], { levels: [], modelTerrainM: null, fineTerrainM: null })).toBeNull();
    // Uncontrolled: an ATZ with a top counts, an open-topped advisory area does not.
    expect(cardAirspace([zone('ATZ', 'ctl', null, at(610, '2000 AGL', { agl: true }), 'G')], hour)).toMatchObject({ cls: 'G', top: '2000 AGL' });
    expect(cardAirspace([zone('ATZ', 'ctl', null, null, 'G'), zone('ATZ', 'ctl', null, null, 'F')], hour)).toBeNull();
  });

  it('stands on the launch: a floor under it is inside, a top under it drops out; a tie on the floor shows the no-go', () => {
    expect(cardAirspace([zone('TMA', 'ctl', at(900), at(2000), 'C')], hour, 1000)).toMatchObject({ inside: true, top: '2000' });
    expect(cardAirspace([ctr], hour, 1300)).toBeNull();
    expect(cardAirspace([zone('T', 'ctl', at(1100), null), zone('R', 'nogo', at(1100), null)], hour)).toMatchObject({ kind: 'nogo', inside: false });
  });
});

describe('siteFineTerrainM', () => {
  it('reads the site\'s fine terrain unless the site or the hour is outside the domain', () => {
    const valid = { status: 'valid', elevationM: 512 } as never, frame = { layers: {} } as never;
    expect(siteFineTerrainM(valid, frame)).toBe(512);
    expect(siteFineTerrainM({ status: 'outside-domain', elevationM: null } as never, frame)).toBeNull();
    expect(siteFineTerrainM(valid, { layers: { 'usable-lift-msl': { status: 'outside-domain' } } } as never)).toBeNull();
    expect(siteFineTerrainM(undefined, frame)).toBeNull();
  });
});

describe('limitsFlight', () => {
  it('leaves out radio zones and open-topped class F/G, keeps a capped F/G and everything else', () => {
    expect(limitsFlight('radio', '', false)).toBe(false);
    expect(limitsFlight('ctl', 'G', true)).toBe(false);
    expect(limitsFlight('ctl', 'G', false)).toBe(true);
    expect(limitsFlight('ctl', 'D', true)).toBe(true);
    expect(limitsFlight('nogo', '', true)).toBe(true);
  });
});
