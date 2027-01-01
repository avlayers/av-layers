/** The cloud check of a launch mark that is read from the map tiles of a wide map (#2136). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldMosaic, LiftMosaic } from '@av/client';
import { STATUS_NO_LIFT, STATUS_UNAVAILABLE, SUPPORT_CLOUD_CAPPED, SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';
import { CLOUD_BLUE, CLOUD_CUMULUS, CLOUD_MAYBE, CLOUD_SPREADS, CLOUD_TIER_SHIFT } from '@av/contracts/wind-data';
import { call, facts, latLon, type Call, type Spot } from '@av/pilot';
import type { Hour } from '@av/air';
import { LOOSE } from '../../../../pilot/test/limits.ts';
import { blow, CLEAR, noon, slope } from '../../../../pilot/test/noon.ts';
import { answerOf, evenLift, evenly, mapSourceWith } from '../../../test/mapsource.ts';
import { valueOf } from '../../reading.ts';
import type { Column } from './column.ts';
import { createHours } from './hours.ts';

const BOX = [195_000, 129_000, 196_000, 130_000] as const;
const PLACE = latLon([195_400, 129_400]);
const NE10 = blow(45, 10);
const callOf = (hour: Hour, spot: Spot): Call => call(facts(hour, spot), spot, LOOSE, CLEAR);

describe('a mark on a wide map with the flags of the thermals', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const SPOT = slope({ lat: PLACE.lat, lon: PLACE.lon, alt: 1000 });
  const { ground, sight, cover, risks, stars } = noon({ from: 45, speed: 10, ground: 1000 });
  const COLUMN: Column = { ground, sight, mid: cover.mid, checks: () => ({ risks, stars }) };
  async function markHour(
    layers: Parameters<typeof mapSourceWith>[0]['layers'],
    lift: LiftMosaic | null
  ): Promise<Hour> {
    const { maps } = mapSourceWith({
      at: noon().at,
      ground: 1000,
      wind: () => [NE10.u, NE10.v],
      layers: {
        'precip-rate': evenly(0),
        'wind-gust-10m': evenly(4),
        'cloud-cover-total': evenly(0),
        'cloud-cover-low': evenly(0),
        ...layers
      },
      lift
    });
    const hours = createHours(maps, () => ({ at: () => COLUMN, lack: null }));
    const { frame } = valueOf(maps.viewAt(BOX, 0, { model: null }))!;
    const at = valueOf(await answerOf(() => hours({ box: BOX, step: 4000, frame, places: [SPOT], repeat() {} })))!;
    return at(SPOT)!;
  }
  const OPEN = { verdict: 'ok', soft: true, reason: 'cloud-unchecked' };
  const FAILED = new Error('503');
  const thermals = (flags: number): FieldMosaic => evenly(2, flags);
  const cloudBase = (tier: number, base = 2900): FieldMosaic => evenly(base, tier << CLOUD_TIER_SHIFT);
  const markOf = (
    velocity: FieldMosaic | Error,
    base: FieldMosaic | Error,
    lift: LiftMosaic | null = evenLift(2900, 1900)
  ) => markHour({ 'thermal-velocity': velocity, 'surface-lcl-msl': base }, lift);
  it.each([
    ['none', CLOUD_BLUE],
    ['possible ones', CLOUD_MAYBE],
    ['ones that do not spread', CLOUD_CUMULUS]
  ])('leaves the cloud check open for spreading cumulus, also if the cloud tile has %s', async (_, tier) => {
    const mark = await markOf(thermals(SUPPORT_OVERDEVELOPED), cloudBase(tier));
    expect(mark.lift.clouds).toBe('spread');
    expect(callOf(mark, SPOT)).toMatchObject(OPEN);
  });
  it('is in the cloud where the base of the tile is not above the launch', async () => {
    const mark = await markOf(thermals(SUPPORT_OVERDEVELOPED), cloudBase(CLOUD_BLUE, 1000));
    expect(callOf(mark, SPOT)).toMatchObject({ verdict: 'no', reason: 'in-cloud' });
  });
  it.each([
    ['no flag', 0],
    ['another flag', SUPPORT_CLOUD_CAPPED]
  ])('has the clouds of the cloud tile with %s', async (_, flags) => {
    const mark = await markOf(thermals(flags), cloudBase(CLOUD_BLUE));
    expect(mark.lift.clouds).toBe('none');
    expect(callOf(mark, SPOT)).toMatchObject({ verdict: 'ok', reason: 'nearby' });
  });
  it('leaves the cloud check closed only if the flag and the cloud base are known, and no cumulus spread', async () => {
    const flags = {
      ...{ set: thermals(SUPPORT_OVERDEVELOPED), none: thermals(0) },
      ...{ unknown: thermals(STATUS_UNAVAILABLE | SUPPORT_OVERDEVELOPED), failed: FAILED }
    };
    const bases = {
      ...{ blue: cloudBase(CLOUD_BLUE), maybe: cloudBase(CLOUD_MAYBE), cumulus: cloudBase(CLOUD_CUMULUS) },
      ...{ spreads: cloudBase(CLOUD_SPREADS), unknown: evenly(2900, STATUS_UNAVAILABLE), failed: FAILED }
    };
    const lifts = { some: evenLift(2900, 1900), none: evenLift(1000, 0, STATUS_NO_LIFT), failed: null };
    const cases = Object.entries(flags).flatMap(([flag, velocity]) =>
      Object.entries(bases).flatMap(([tier, base]) =>
        Object.entries(lifts).map(([top, lift]) => ({ name: `${flag}, ${tier}, ${top}`, velocity, base, lift }))
      )
    );
    const closed = [];
    for (const { name, velocity, base, lift } of cases) {
      const said = callOf(await markOf(velocity, base, lift), SPOT);
      expect(said, name).toMatchObject({ verdict: 'ok' });
      if (said.reason !== 'cloud-unchecked') closed.push(name);
    }
    expect(closed).toEqual(
      ['blue', 'maybe', 'cumulus'].flatMap(tier => Object.keys(lifts).map(top => `none, ${tier}, ${top}`))
    );
  });
});
