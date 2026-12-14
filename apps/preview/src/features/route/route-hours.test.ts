import { describe, expect, it } from 'vitest';
import { departure, hourConditions, hourLegSpeeds, hourSamples, ownHour, profileStart, startFrame, startHours } from './route-hours';

const HOUR = 3_600_000;
// Two days of hourly frames from midnight UTC; the map's clock is UTC.
const frames = Array.from({ length: 48 }, (_, h) => ({ id: `f${h}`, validMs: h * HOUR }));

describe('route start hours', () => {
  it('lists the days and the selected day\'s hours with the sun up', () => {
    const daylight = (ms: number) => ms % (24 * HOUR) >= 8 * HOUR && ms % (24 * HOUR) < 17 * HOUR;
    const { day, days, hours } = startHours(frames, 'f13', 'UTC', daylight);
    expect(day).toBe('1970-01-01');
    expect(days).toEqual([{ key: '1970-01-01', weekday: 4, frame: 'f13' }, { key: '1970-01-02', weekday: 5, frame: 'f37' }]);
    expect(hours.map(item => item.hour)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(startHours(frames, 'missing', 'UTC', daylight).hours).toEqual([]);
  });

  it('finds the start time in a new run, by time', () => {
    expect(startFrame(frames, frames[2]!.validMs + 600_000)).toBe(frames[2]!.id);
    expect(startFrame(frames, frames[0]!.validMs - 7_200_000)).toBeNull();
    expect(startFrame(frames, frames.at(-1)!.validMs + 7_200_000)).toBeNull();
  });

  it('flies the profile\'s leg speeds only from the start the profile departs at', () => {
    expect(profileStart(frames, ['f10', 'f11', 'f12'], frames[11]!.validMs)).toBe(1);
    // A linked departure off the hour: no start flies from it, so each keeps its own reads.
    expect(profileStart(frames, ['f10', 'f11', 'f12'], frames[11]!.validMs + 600_000)).toBe(-1);
    expect(profileStart(frames, ['f10', 'f12'], frames[11]!.validMs)).toBe(-1);
  });

  it('keeps the minutes of a zone off the hour', () => {
    expect(startHours(frames, 'f9', 'Asia/Kolkata', () => true).hours.find(item => item.frame === 'f9')).toEqual({ frame: 'f9', hour: 14, minute: 30 });
  });

  it('reads each start\'s points at their ETA', () => {
    // 36 km at 10 m/s: one hour from start to goal.
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.3238 }];
    const { samples, byStart } = hourSamples(points, ['f10', 'f11'], frames, 10);
    expect(byStart[0]).toHaveLength(3);
    expect(samples.map(sample => sample.frame)).toEqual(['f10', 'f11', 'f11', 'f11', 'f12', 'f12']);
    expect(byStart[1]).toEqual([3, 4, 5]);
    expect(hourSamples(points, ['f10', 'f10'], frames, 10).samples).toHaveLength(3);
    // Each start flies at its own ground speed: a 5 m/s headwind on the 11:00 start doubles its flight.
    const still = hourSamples(points, ['f10', 'f11'], frames, 10), wind = (windFromDeg: number) => ({ covered: true, windMps: 5, windFromDeg }) as never;
    expect(hourLegSpeeds(points, still, still.samples.map((_, i) => wind(still.byStart[0]!.includes(i) ? 270 : 90)), 10).map(legs => legs.map(speed => Math.round(speed!)))).toEqual([[15], [5]]);
    expect(hourSamples(points, ['f10', 'f11'], frames, 10, [[10], [5]]).samples.map(sample => sample.frame)).toEqual(['f10', 'f11', 'f11', 'f11', 'f12', 'f13']);
    const value = { covered: true, noLift: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null };
    const values = samples.map((_, i) => i === 5 ? { ...value, hazard: 'storm' as const } : value);
    expect(hourConditions(byStart, values, [0, 0, null])).toEqual([{ condition: 'good', hazard: false }, { condition: 'hazard', hazard: true }]);
    // Any missing arrival keeps a favourable departure unknown.
    expect(hourConditions([[0, -1]], values, [0, null])).toEqual([{ condition: 'none', hazard: false }]);
    expect(hourConditions([[0, -1, -1]], values, [0, 0, null])).toEqual([{ condition: 'none', hazard: false }]);
    expect(hourConditions([[0, 1]], [{ ...value, hazard: 'hazard-data-missing' }, value], [0, 0])).toEqual([{ condition: 'none', hazard: false }]);
    // Unknown ground under a point leaves it unknown.
    expect(hourConditions([[0, 1, 2]], values, [NaN, NaN, null])).toEqual([{ condition: 'none', hazard: false }]);
  });

  it('rates a start by the share of route at a condition or worse, each point weighted by its stretch', () => {
    const good = { covered: true, noLift: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null };
    const values = [{ ...good, noLift: true, liftMslM: null }, { ...good, liftMslM: 400 }, { ...good, climbMps: 0.5 }, good, good];
    // No lift, low, weak, good, good: no class alone reaches a quarter, but low or worse is two fifths.
    expect(hourConditions([[0, 1, 2, 3, 4]], values, [0, 0, 0, 0, 0])).toEqual([{ condition: 'low', hazard: false }]);
    // The same points, the bad ones on a short stretch at the start of a long route: good.
    expect(hourConditions([[0, 1, 2, 3, 4]], values, [0, 0, 0, 0, 0], [], [0, 1000, 2000, 3000, 100_000])).toEqual([{ condition: 'good', hazard: false }]);
  });

  it('flies the asked start where the run has it, else the same clock time moved by whole days into the run', () => {
    // Frames from 00:00 day 0 to 23:00 day 1.
    expect(departure(frames, 13 * HOUR + 20 * 60_000)).toEqual({ frame: 'f13', ms: 13 * HOUR + 20 * 60_000 });
    expect(departure(frames, 13 * HOUR - 3 * 24 * HOUR)).toEqual({ frame: 'f13', ms: 13 * HOUR });
    expect(departure(frames, 13 * HOUR + 5 * 24 * HOUR)).toEqual({ frame: 'f37', ms: 37 * HOUR });
    // A gap in the run (a three-hourly tail): the nearest frame, past half an hour.
    expect(departure([{ id: 'a', validMs: 0 }, { id: 'b', validMs: 3 * HOUR }], 2 * HOUR)).toEqual({ frame: 'b', ms: 3 * HOUR });
    expect(departure([], 0)).toBeNull();
  });

  it('moves a start by whole days on the map\'s clock, so a DST change keeps its clock time', () => {
    const run = (fromIso: string, hours: number) => Array.from({ length: hours }, (_, h) => ({ id: `h${h}`, validMs: Date.parse(fromIso) + h * HOUR }));
    // Paris goes to summer time on 29 March 2026: 11:00 CET on the 27th is 10:00Z, 11:00 CEST on the 30th is 09:00Z.
    const spring = run('2026-03-30T00:00:00Z', 48);
    expect(departure(spring, Date.parse('2026-03-27T10:00:00Z'), 'Europe/Paris')?.ms).toBe(Date.parse('2026-03-30T09:00:00Z'));
    // And back on 25 October: 11:00 CEST on the 23rd is 09:00Z, 11:00 CET on the 26th is 10:00Z.
    const autumn = run('2026-10-26T00:00:00Z', 48);
    expect(departure(autumn, Date.parse('2026-10-23T09:00:00Z'), 'Europe/Paris')?.ms).toBe(Date.parse('2026-10-26T10:00:00Z'));
    // Sydney leaves summer time on 5 April 2026: 11:00 AEDT on the 3rd is 00:00Z, 11:00 AEST on the 6th is 01:00Z.
    const sydney = run('2026-04-05T12:00:00Z', 48);
    expect(departure(sydney, Date.parse('2026-04-03T00:00:00Z'), 'Australia/Sydney')?.ms).toBe(Date.parse('2026-04-06T01:00:00Z'));
    // A later asked start moves back the same way.
    expect(departure(spring, Date.parse('2026-04-03T09:00:00Z'), 'Europe/Paris')?.ms).toBe(Date.parse('2026-03-31T09:00:00Z'));
    // UTC and an asked time the run holds are never corrected.
    expect(departure(spring, Date.parse('2026-03-27T10:00:00Z'), 'UTC')?.ms).toBe(Date.parse('2026-03-30T10:00:00Z'));
    expect(departure(spring, Date.parse('2026-03-30T09:20:00Z'), 'Europe/Paris')?.ms).toBe(Date.parse('2026-03-30T09:20:00Z'));
  });

  it('gives the profile\'s own start the head\'s word', () => {
    const good = { condition: 'good' as const, hazard: false }, low = { condition: 'low' as const, hazard: false };
    expect(ownHour(good, { kind: 'low', clearanceM: 300 }, false)).toEqual(low);
    expect(ownHour(good, { kind: 'hazard', factor: 'storm' }, false)).toEqual({ condition: 'hazard', hazard: true });
    expect(ownHour(good, { kind: 'headwind', leg: 0, mps: -9 }, true)).toEqual(low);
    expect(ownHour(good, { kind: 'weak' }, false)).toEqual({ condition: 'weak', hazard: false });
    // A head that names nothing keeps the hour row's colour, never worse than weak.
    expect(ownHour(good, { kind: 'ceiling', m: 1800, cloudBase: false }, false)).toEqual(good);
    expect(ownHour({ condition: 'nolift', hazard: false }, { kind: 'ceiling', m: 1800, cloudBase: false }, false)).toEqual({ condition: 'weak', hazard: false });
    expect(ownHour(low, { kind: 'headwind', leg: 0, mps: -6 }, false)).toEqual({ condition: 'weak', hazard: false });
  });

  it('gives a start that stalls on a leg at least the low ceiling\'s warning, keeping a worse condition and the hazard mark', () => {
    // 36 km against a 9.5 m/s headwind at 10 m/s: no progress, so every point past the start is unknown.
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.3238 }];
    const { samples, byStart } = hourSamples(points, ['f10'], frames, 10, [[null]]);
    expect(byStart).toEqual([[0, -1, -1]]);
    expect(samples).toHaveLength(1);
    const value = { covered: true, noLift: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null };
    expect(hourConditions(byStart, [value], [0, 0, null], [true])).toEqual([{ condition: 'low', hazard: false }]);
    // Stalling late, with most points known and good, is still no green start.
    expect(hourConditions([[0, 0, -1]], [value], [0, 0, null], [true])).toEqual([{ condition: 'low', hazard: false }]);
    expect(hourConditions([[0, 0, -1]], [{ ...value, hazard: 'storm' as const }], [0, 0, null], [true])).toEqual([{ condition: 'hazard', hazard: true }]);
    expect(hourConditions([[0, 0, -1]], [{ ...value, noLift: true, liftMslM: null }], [0, 0, null], [true])).toEqual([{ condition: 'nolift', hazard: false }]);
    // Leg 1 stall + Leg 2 storm in unreached still surfaces the downstream storm on the hour chip.
    const storm = { ...value, hazard: 'storm' as const };
    expect(hourConditions([[0, -1, -1]], [value], [0, 0, null], [true], undefined, { byStart: [[0, 1, 2]], values: [value, value, storm] }))
      .toEqual([{ condition: 'hazard', hazard: true }]);
    // When the stalled downstream storm is a small share of the route, the chip still carries the hazard mark alongside the stall warning.
    expect(hourConditions([[0, 0, 0, 0, -1]], [value], [0, 0, 0, 0, null], [true], undefined, { byStart: [[0, 0, 0, 0, 1]], values: [value, storm] }))
      .toEqual([{ condition: 'low', hazard: true }]);
    // Unreached non-hazards (like noLift) do not override the stall chip; non-stalled missing points ignore unreached.
    expect(hourConditions([[0, -1, -1]], [value], [0, 0, null], [true], undefined, { byStart: [[0, 1, 2]], values: [value, { ...value, noLift: true, liftMslM: null }, { ...value, noLift: true, liftMslM: null }] }))
      .toEqual([{ condition: 'low', hazard: false }]);
    expect(hourConditions([[0, -1, -1]], [value], [0, 0, null], [false], undefined, { byStart: [[0, 1, 2]], values: [value, storm, storm] }))
      .toEqual([{ condition: 'none', hazard: false }]);
  });
});
