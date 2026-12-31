import { describe, expect, it } from 'vitest';
import { RollbackHistory } from './client-rollback.ts';
import { comparableRuns, cycleLabel, eligibleRun, outlookShifts, previousRun, readableRuns, shiftFigures, shiftTitle, shiftUp, shiftWas } from './client-outlook-shift.ts';
import type { PinnedBuild } from './client-types.ts';
import type { PointHourStars } from './client-view.ts';

const HOUR = 3_600_000;
/** GFS 168 h: hourly to 24 h, then 3-hourly; the map (1 h means) ends at `mapEnd`, the tail holds 3 h means. */
const HOURS = [...Array.from({ length: 24 }, (_, i) => i + 1), ...Array.from({ length: 48 }, (_, i) => 27 + i * 3)];
const iso = (ms: number) => new Date(ms).toISOString();

function build(cycle: string, { mapEnd = 72, end = 168, hash = 'a', coverage = 'c', method = 'native-star-rating-v6', params = { k: 1 } } = {}): PinnedBuild {
  const start = Date.parse(cycle), hours = HOURS.filter(hour => hour <= end);
  const frames = hours.map(hour => ({ id: `f${String(hour).padStart(3, '0')}`, validTime: iso(start + hour * HOUR),
    intervalStart: iso(start + (hour - (hour <= mapEnd ? 1 : 3)) * HOUR), intervalEnd: iso(start + hour * HOUR) }));
  return { manifest: { model: 'gfs', buildId: 'current', cycle, frames, mapFrameCount: hours.filter(hour => hour <= mapEnd).length, method: { id: 'm', hash },
    descriptors: { layers: { 'star-rating': { methodId: method } }, methods: { [method]: params } },
    surfaces: [{ kind: 'native', layers: ['star-rating'], coverage: { hash: coverage } }] } } as unknown as PinnedBuild;
}

/** Stars by frame: value i is forecast hour `first + 3i`, a number, `H` (hazard) or `-` (unrated). */
const stars = (first: number, values: string) => new Map<string, PointHourStars>(values.split(' ').map((value, i) =>
  [`f${String(first + i * 3).padStart(3, '0')}`, value === 'H' ? 'hazard' : value === '-' ? null : Number(value)]));

/** A day's stars in two runs `gap` hours apart: `was` at the new run's `hours` (forecast hours, 3-hourly), shifted. */
function pair(now: string, was: string, { first = 75, gap = 6, timeZone = 'Africa/Johannesburg', cycle = '2026-12-10T12:00:00Z', ...options }: { first?: number; gap?: number; timeZone?: string; cycle?: string } & Parameters<typeof build>[1] = {}) {
  const prev = build(iso(Date.parse(cycle) - gap * HOUR), options);
  return outlookShifts({ build: build(cycle), stars: stars(first, now) }, { build: prev, stars: stars(first + gap, was) }, timeZone);
}

describe('outlookShifts', () => {
  // Johannesburg (-25.75, 27.9), 12Z against 06Z on 2026-12-10, shown stars from production (f075-f168 and f081-f168).
  const NOW = '0.5 0 0 0 0 H 0.5 H H H 0 0 0 0.5 2 2 2 0 0 0 0 0.5 3.5 2 0.5 0 0 0 0 0.5 3 1.5';
  const WAS = '- - H 0 0 0 0 H 0.5 H H H 0 0 0 0 1 2 3 0 0 0 0 0.5 1.5 1 H H 0 0 0 0.5';
  const johannesburg = () => outlookShifts({ build: build('2026-12-10T12:00:00Z'), stars: stars(75, NOW) },
    { build: build('2026-12-10T06:00:00Z'), stars: stars(75, WAS) }, 'Africa/Johannesburg');

  it('marks the live pair: Sun is a map day, Mon hazard both, Tue 1★ under the threshold, Wed hazard to 4★, Thu partial', () => {
    expect([...johannesburg()]).toEqual([['2026-12-16', { now: 4, was: 'hazard' }]]);
  });

  it('never marks a day the new run maps, though the previous run had it as an outlook day', () => {
    const sun = stars(75, NOW); sun.set('f072', 4); // 14:00 SAST on Sun 13, a map frame of the new run
    expect(outlookShifts({ build: build('2026-12-10T12:00:00Z'), stars: sun }, { build: build('2026-12-10T06:00:00Z'), stars: stars(69, 'H H H H H') }, 'Africa/Johannesburg').has('2026-12-13')).toBe(false);
  });

  // Mon 14 in 3-hourly stars from 05:00 to 23:00 SAST, then Tue 02:00 (f087-f108 of the 12Z run); `best` at 11:00.
  const day = (best: string, rest = '0') => [rest, rest, best, rest, rest, rest, rest, rest].join(' ');
  it.each([
    ['3.5', '1.5', { now: 4, was: 2 }], ['3.5', '2', null], ['4', '3.5', null], ['2', '0', { now: 2, was: 0 }],
    ['H', '1', { now: 'hazard', was: 1 }], ['1', 'H', { now: 1, was: 'hazard' }], ['H', '0.5', null], ['0.5', 'H', null], ['H', 'H', null],
    // Intentional (mark-rate.md): half-star maxima decide, so 2½/1 (shown 3/1) and a ½★ flip (shown "about 1") stay unmarked.
    ['2.5', '1', null]
  ] as const)('marks %s against %s as %o', (now, was, shift) => {
    expect(pair(day(now), day(was), { first: 87 }).get('2026-12-14') ?? null).toEqual(shift);
  });

  it('leaves unmarked a day whose ratings are all missing on one side', () => {
    expect(pair(day('-', '-'), day('4'), { first: 87 }).size).toBe(0);
  });

  it('leaves unmarked a day with a compared hour unrated or missing on either side', () => {
    expect(pair(day('4', '1'), day('1', '1'), { first: 87 }).get('2026-12-14')).toEqual({ now: 4, was: 1 });
    expect(pair(day('4', '1'), day('-', '1'), { first: 87 }).size).toBe(0);
    expect(pair(day('H', '1'), day('-', '1'), { first: 87 }).size).toBe(0);
    expect(pair(day('-', '1'), day('4', '1'), { first: 87 }).size).toBe(0);
    expect(pair(day('4'), day('-', '-'), { first: 87 }).size).toBe(0);
    // A frame the previous series lacks (partial or aborted): f099 of the 06Z run is 11:00 SAST on Mon 14.
    const partial = stars(93, day('1', '1')); partial.delete('f099');
    expect(outlookShifts({ build: build('2026-12-10T12:00:00Z'), stars: stars(87, day('4', '1')) },
      { build: build('2026-12-10T06:00:00Z'), stars: partial }, 'Africa/Johannesburg').size).toBe(0);
  });

  it('takes the figure over 06:00-21:00 inclusive', () => {
    // Africa/Nairobi (UTC+3): Mon 14 is f081-f102 of the 12Z run, 00:00 to 21:00.
    const nairobi = (now: string) => pair(now, '0 0 0 0 0 0 0 0', { first: 81, timeZone: 'Africa/Nairobi' }).get('2026-12-14') ?? null;
    expect(nairobi('0 0 4 0 0 0 0 0')).toEqual({ now: 4, was: 0 });
    expect(nairobi('0 0 0 0 0 0 0 4')).toEqual({ now: 4, was: 0 });
    expect(nairobi('4 4 0 0 0 0 0 0')).toBeNull();
    // SAST: 05:00 and 23:00 are outside.
    expect(pair('4 0 0 0 0 0 4 0', day('0'), { first: 87 }).size).toBe(0);
  });

  it('needs the previous run to reach the last daytime frame, not the night after it', () => {
    // The 06Z run's f108 is 20:00 SAST on Mon 14, f105 17:00.
    expect(pair(day('4'), day('0'), { first: 87, end: 108 }).has('2026-12-14')).toBe(true);
    expect(pair(day('4'), day('0'), { first: 87, end: 105 }).has('2026-12-14')).toBe(false);
  });

  it('marks nothing between runs rated differently', () => {
    for (const options of [{ hash: 'b' }, { coverage: 'd' }, { method: 'native-star-rating-v5' }, { params: { k: 2 } }, { params: { k: 1, j: 2 } }]) {
      expect(pair(day('4'), day('0'), { first: 87, ...options }).size).toBe(0);
      expect(comparableRuns(build('2026-12-10T12:00:00Z'), build('2026-12-10T06:00:00Z', options))).toBe(false);
    }
    expect(comparableRuns(build('2026-12-10T12:00:00Z'), build('2026-12-10T06:00:00Z'))).toBe(true);
    // Neither rates stars: not comparable, though both identities are null.
    const unrated = (cycle: string) => { const run = build(cycle); delete (run.manifest.descriptors.layers as Record<string, unknown>)['star-rating']; return run; };
    expect(comparableRuns(unrated('2026-12-10T12:00:00Z'), unrated('2026-12-10T06:00:00Z'))).toBe(false);
    // Only the native surface's coverage counts, behind a fine surface that differs.
    const fine = (cycle: string, hash: string) => { const run = build(cycle); (run.manifest.surfaces as unknown[]).unshift({ kind: 'fine', layers: ['star-rating'], coverage: { hash } }); return run; };
    expect(comparableRuns(fine('2026-12-10T12:00:00Z', 'x'), fine('2026-12-10T06:00:00Z', 'y'))).toBe(true);
  });

  it('marks the same outlook days when the map goes on past the hourly map (#1546)', () => {
    const shifts = (mapped: boolean) => {
      const now = build('2026-12-10T12:00:00Z');
      if (mapped) delete (now.manifest as { mapFrameCount?: number }).mapFrameCount;
      return [...outlookShifts({ build: now, stars: stars(75, NOW) }, { build: build('2026-12-10T06:00:00Z'), stars: stars(75, WAS) }, 'Africa/Johannesburg').keys()];
    };
    expect(shifts(false).length).toBeGreaterThan(0);
    expect(shifts(true)).toEqual(shifts(false));
  });

  it('marks a day only where the previous run holds every daytime tail frame, so a longer gap leaves a partial day', () => {
    const all = Array(32).fill('4').join(' '), none = Array(32).fill('0').join(' ');
    const marked = (gap: number, timeZone?: string) => [...pair(all, none, { gap, timeZone }).keys()];
    // Thu 17 is partial at any gap. A 12 h older run ends at 17:00 MST on Wed 16 and 02:00 SAST on Thu 17.
    expect(marked(6, 'America/Denver')).toEqual(['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16']);
    expect(marked(12, 'America/Denver')).toEqual(['2026-12-13', '2026-12-14', '2026-12-15']);
    expect(marked(12)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16']);
    expect(marked(24)).toEqual(['2026-12-14', '2026-12-15']);
  });

  it('compares frames over the same interval only', () => {
    // A previous run whose map reaches +96 h holds Mon 14 as 1 h means.
    expect(pair(day('4'), day('0'), { first: 87, mapEnd: 96 }).size).toBe(0);
  });

  it('ignores a stub day morning map frame unless it changes the chip figure', () => {
    // Europe/Zurich, 06Z run on Wed 9 Dec: Sat 12 is an outlook day whose last map frame (f072) is at 07:00.
    const cycle = '2026-12-09T06:00:00Z', now = (morning: PointHourStars) => {
      const values = stars(75, Array(32).fill('0').join(' ')); values.set('f075', 4); values.set('f078', 4); values.set('f072', morning);
      return values;
    };
    const run = (morning: PointHourStars) => outlookShifts({ build: build(cycle), stars: now(morning) },
      { build: build(iso(Date.parse(cycle) - 6 * HOUR)), stars: stars(81, Array(30).fill('0').join(' ')) }, 'Europe/Zurich').get('2026-12-12');
    expect(run(0)).toEqual({ now: 4, was: 0 });
    expect(run('hazard')).toBeUndefined();
  });

  it('keys days by local date at a half-hour offset', () => {
    // UTC+5:30: Sun 13 holds the map's 17:30 frame; Thu 17 ends at 11:30 in the previous run.
    const all = Array(32).fill('4').join(' '), none = Array(32).fill('0').join(' ');
    expect([...pair(all, none, { timeZone: 'Asia/Kolkata' }).keys()]).toEqual(['2026-12-14', '2026-12-15', '2026-12-16']);
  });
});

describe('previousRun', () => {
  const at = Date.parse('2026-12-11T04:30:00Z');
  const entry = (cycle: string, buildId: string, expiresAt = '2026-12-12T10:00:00Z') => ({ buildId, cycle, expiresAt, manifestKey: `builds/gfs/${buildId}/manifest.json` });
  const current = (retained?: ReturnType<typeof entry>[]) => ({ ...build('2026-12-10T12:00:00Z'), ...retained ? { retained } : {} });

  it('includes the current cycle and ranks readable twins like previousRun', () => {
    const cycle = '2026-12-10T06:00:00Z';
    const build = current([entry(cycle, 'a'), entry(cycle, 'z', new Date(at + 600_000).toISOString()),
      entry(cycle, 'b'), entry(cycle, 'c', new Date(at + 600_001).toISOString()), entry('2026-12-10T12:00:00Z', 'now')]);
    const runs = readableRuns(build, at);
    expect(runs.map(row => row.buildId)).toEqual(['now', 'b', 'a', 'c']);
    expect(previousRun(build, at)).toEqual(runs[1]);
  });

  it('takes the newest older cycle, the later build of a cycle built twice', () => {
    const retained = [entry('2026-12-10T12:00:00Z', '20261210T1621Z'), entry('2026-12-10T12:00:00Z', '20261210T1800Z'), entry('2026-12-10T06:00:00Z', '20261210T1021Z'),
      entry('2026-12-10T06:00:00Z', '20261210T1130Z'), entry('2026-12-10T00:00:00Z', '20261210T0604Z')];
    expect(previousRun(current(retained), at)?.buildId).toBe('20261210T1130Z');
    expect(previousRun(current([retained[3]!, retained[2]!]), at)?.buildId).toBe('20261210T1130Z');
    // The later build expires later, whatever its id.
    const later = entry('2026-12-10T06:00:00Z', 'b', '2026-12-12T11:00:00Z'), earlier = entry('2026-12-10T06:00:00Z', 'c');
    expect(previousRun(current([earlier, later]), at)?.buildId).toBe('b');
    expect(previousRun(current([later, earlier]), at)?.buildId).toBe('b');
  });

  it('skips builds expiring within 10 minutes and gaps over 24 h; a run opened by id has none', () => {
    expect(previousRun(current([entry('2026-12-10T06:00:00Z', 'a', '2026-12-11T04:40:00Z'), entry('2026-12-10T00:00:00Z', 'b')]), at)?.buildId).toBe('b');
    expect(previousRun(current([entry('2026-12-09T12:00:00Z', 'c')]), at)?.buildId).toBe('c');
    expect(previousRun(current([entry('2026-12-09T06:00:00Z', 'd')]), at)).toBeNull();
    expect(previousRun(current([entry('2026-12-08T18:00:00Z', 'e', '2026-12-10T22:06:35Z')]), at)).toBeNull();
    expect(previousRun(current(), at)).toBeNull();
  });

  it('walks a chain from an earlier cycle with a least gap', () => {
    const retained = [entry('2026-12-10T06:00:00Z', 'a'), entry('2026-12-10T00:00:00Z', 'b'), entry('2026-12-09T18:00:00Z', 'c'), entry('2026-12-09T12:00:00Z', 'd')];
    expect(previousRun(current(retained), at, { minGapMs: 6 * 3_600_000 })?.buildId).toBe('a');
    expect(previousRun(current(retained), at, { before: '2026-12-10T06:00:00Z', minGapMs: 12 * 3_600_000, maxGapMs: 42 * 3_600_000 })?.buildId).toBe('c');
  });

  it('excludes pointer-displaced and withdrawn runs, honors same-cycle alternatives, unrelated models, legacy pointers and ordered restoration', () => {
    const retained = [
      entry('2026-12-10T06:00:00Z', 'b06-new', '2026-12-12T11:00:00Z'),
      entry('2026-12-10T06:00:00Z', 'b06-old', '2026-12-12T10:00:00Z'),
      entry('2026-12-10T00:00:00Z', 'b00', '2026-12-12T04:00:00Z')
    ];
    // Pointer displacement without a live client picks the same-cycle alternative, then falls back to an older cycle.
    const displaced = { ...current(retained), rolledBackFrom: ['b06-new'] };
    expect(eligibleRun(displaced, 'b06-new')).toBe(false);
    expect(eligibleRun(displaced, 'b06-old')).toBe(true);
    expect(previousRun(displaced, at)?.buildId).toBe('b06-old');
    expect(previousRun({ ...current(retained), rolledBackFrom: ['b06-new', 'b06-old'] }, at)?.buildId).toBe('b00');
    expect(previousRun({ ...current([retained[0]!]), rolledBackFrom: ['b06-new'] }, at)).toBeNull();

    // Live RollbackHistory: ignores unrelated model, honors legacy withdrawal, and recovers on ordered restoration despite delayed stale discovery.
    const rollbacks = new RollbackHistory();
    rollbacks.observe({ model: 'icon', latestBuildId: 'other', rolledBackFrom: ['b06-new'], activation: [1, 2] }, at);
    expect(previousRun(current(retained), at, { api: rollbacks })?.buildId).toBe('b06-new');

    rollbacks.observe({ model: 'gfs', latestBuildId: 'current', rolledBackFrom: ['b06-new'], activation: [1, 2] }, at);
    expect(previousRun(current(retained), at, { api: rollbacks })?.buildId).toBe('b06-old');

    // Valid ordered restoration ([1, 3]) supersedes [1, 2], even against a stale rollback pointer and delayed stale discovery.
    rollbacks.observe({ model: 'gfs', latestBuildId: 'b06-new', rolledBackFrom: ['current'], activation: [1, 3] }, at);
    rollbacks.observe({ model: 'gfs', latestBuildId: 'current', rolledBackFrom: ['b06-new'], activation: [1, 2] }, at);
    expect(eligibleRun(displaced, 'b06-new', rollbacks)).toBe(true);
    expect(previousRun(displaced, at, { api: rollbacks })?.buildId).toBe('b06-new');

    // Legacy pointer without activation stays withdrawn until expiry.
    const legacy = new RollbackHistory();
    legacy.observe({ model: 'gfs', latestBuildId: 'current', rolledBackFrom: ['b06-new'] }, at);
    legacy.observe({ model: 'gfs', latestBuildId: 'b06-new', rolledBackFrom: ['current'], activation: [2, 1] }, at);
    expect(eligibleRun(current(retained), 'b06-new', legacy)).toBe(false);
    expect(previousRun(current(retained), at, { api: legacy })?.buildId).toBe('b06-old');
  });
});

describe('shift words', () => {
  it.each([
    [{ now: 2, was: 4 }, false, '4→2★', '4★ → 2★ since 06Z', 'was 4 stars at 06Z'],
    [{ now: 4, was: 'hazard' }, true, 'hazard→4★', 'hazard → 4★ since 06Z', 'was hazard at 06Z'],
    [{ now: 'hazard', was: 1 }, false, '1★→hazard', '1★ → hazard since 06Z', 'was 1 star at 06Z'],
    [{ now: 2, was: 0 }, true, '0→2★', '0★ → 2★ since 06Z', 'was 0 stars at 06Z']
  ] as const)('%o: up %s, %s, %s, %s', (shift, up, figures, title, was) => {
    expect([shiftUp(shift), shiftFigures(shift), shiftTitle(shift, '06Z'), shiftWas(shift, '06Z')]).toEqual([up, figures, title, was]);
  });

  it('names a run by its cycle hour in UTC, with its weekday when that is another UTC day', () => {
    const now = build('2026-12-10T18:00:00Z');
    expect([cycleLabel(build('2026-12-10T06:00:00Z'), now), cycleLabel(build('2026-12-10T12:00:00.000Z'), now)]).toEqual(['06Z', '12Z']);
    // Across midnight, and a 24 h gap: Thursday 10's 00Z run against Wednesday 9's.
    expect([cycleLabel(build('2026-12-09T18:00:00Z'), build('2026-12-10T00:00:00Z')), cycleLabel(build('2026-12-09T00:00:00Z'), build('2026-12-10T00:00:00Z'))])
      .toEqual(['Wed 18Z', 'Wed 00Z']);
  });
});
