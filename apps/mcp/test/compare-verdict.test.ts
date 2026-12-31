import { describe, expect, it } from 'vitest';
import type { ModelCore } from '@av/client';
import { agreement, trend, type CompareHour, type CompareModel, type TrendRun } from '../src/compare-verdict.ts';

const H = 3_600_000, day = Date.parse('2026-12-28T08:00:00Z');
/** 08:00-16:00 local (UTC here) daylight, then three dark hours. */
const hours = Array.from({ length: 12 }, (_, i) => day + i * H);
const at = (clock: number) => day + (clock - 8) * H;
const coverTo = at(16);

type Shape = Partial<Omit<CompareHour, 'ms' | 'local' | 'daylight'>>;
function hour(ms: number, shape: Shape = {}): CompareHour {
  const clock = new Date(ms).getUTCHours();
  return { ms, local: `${String(clock).padStart(2, '0')}:00`, daylight: clock <= 16, window: false, hazards: [], windHazards: [], stars: 1, visibilityM: null, gustKmh: 15, gustRawKmh: 20, gustLimitKmh: 50,
    wind10m: { kmh: 12, fromDeg: 270 }, windBl: { kmh: 15, fromDeg: 270 }, liftTopMslM: 2500, noLift: false, out: 'no-soarable-lift', ...shape };
}
/** A model with a window from `from` to `to` (inclusive, local hours), and `edit` for any hour. */
function model(name: string, core: ModelCore, gridKm: number, window: [number, number] | null, options: { stale?: boolean; windChecked?: boolean; lastClock?: number; held?: (clock: number) => boolean; edit?: (clock: number) => Shape } = {}): CompareModel {
  const lastMs = at(options.lastClock ?? 19), map = new Map<number, CompareHour>();
  for (const ms of hours) {
    const clock = new Date(ms).getUTCHours();
    if (ms > lastMs || options.held?.(clock) === false) continue;
    const open = !!window && clock >= window[0] && clock <= window[1];
    map.set(ms, hour(ms, { ...open ? { window: true, stars: 3, out: null } : {}, ...options.edit?.(clock) }));
  }
  return { model: name as CompareModel['model'], core, gridKm, stale: options.stale ?? false, windChecked: options.windChecked ?? true, lastMs, hours: map };
}
const judge = (models: CompareModel[], extra: { heightUnknown?: boolean; reference?: string; over?: boolean } = {}) =>
  agreement({ hours, coverTo, reference: (extra.reference ?? models[0]!.model) as CompareModel['model'], models, soaring: true, heightUnknown: extra.heightUnknown ?? false, over: extra.over ?? false });

describe('agreement', () => {
  const swiss = (edit: Partial<Record<string, Parameters<typeof model>[4]>> = {}, windows: Partial<Record<string, [number, number] | null>> = {}) => [
    model('icon-ch1', 'icon', 1.1, 'icon-ch1' in windows ? windows['icon-ch1']! : [11, 14], edit['icon-ch1']),
    model('icon-ch2', 'icon', 2.2, 'icon-ch2' in windows ? windows['icon-ch2']! : [11, 14], edit['icon-ch2']),
    model('icon-eu', 'icon', 7, 'icon-eu' in windows ? windows['icon-eu']! : [11, 14], edit['icon-eu']),
    model('gfs', 'fv3', 28, 'gfs' in windows ? windows.gfs! : [11, 14], edit.gfs)
  ];

  it('agrees on a window two cores share, ending 3 h before dark', () => {
    const result = judge(swiss());
    expect(result).toMatchObject({ verdict: 'agree_window', agreed_hours: ['11:00', '12:00', '13:00', '14:00'], agreeing_cores: ['icon', 'fv3'], differ: [] });
  });

  it('uses the raw gust for a hazard straddle even when compensated peaks agree', () => {
    const atLimit = { edit: () => ({ gustRawKmh: 50, gustKmh: 44 }) };
    const below = { edit: () => ({ gustRawKmh: 44, gustKmh: 44 }) };
    expect(judge([model('gfs', 'fv3', 28, [11, 14], atLimit), model('icon', 'icon', 13, [11, 14], below)]))
      .toMatchObject({ verdict: 'split', differ: [{ what: 'gust', high: 'over_hazard_limit' }] });
  });

  it('one core alone never agrees', () => {
    expect(judge(swiss().slice(0, 3)).verdict).toBe('one_core');
  });

  it('a partial fine model\'s storm splits the window', () => {
    const result = judge(swiss({ 'icon-ch1': { lastClock: 15, edit: clock => clock === 14 ? { hazards: ['storm'], window: false, out: 'storm' } : {} } }));
    expect(result.verdict).toBe('split');
    expect(result.differ.map(row => row.what)).toContain('hazard');
  });

  it('an unread finest member stops its core', () => {
    expect(judge(swiss({ 'icon-ch1': { held: clock => clock < 12 } }))).toMatchObject({ verdict: 'not_judged', reason: 'core_unread' });
  });

  it('a fine model past its run hands the core to the next', () => {
    expect(judge(swiss({ 'icon-ch1': { lastClock: 10 } })).verdict).toBe('agree_window');
  });

  it('a stale finest member stops its core', () => {
    expect(judge(swiss({ 'icon-ch1': { stale: true } }))).toMatchObject({ verdict: 'not_judged', reason: 'core_stale' });
  });

  it('members of one core that disagree split it', () => {
    expect(judge(swiss({}, { 'icon-ch1': null })).verdict).toBe('split');
  });

  it('a far-ground model\'s wider window is no split, and its wind cannot agree', () => {
    const result = judge(swiss({ gfs: { windChecked: false } }, { gfs: [9, 16] }));
    expect(result).toMatchObject({ verdict: 'not_judged', reason: 'wind_one_core' });
  });

  it('without a launch height on coarse models, wind is not judged', () => {
    const models = [model('icon-eu', 'icon', 7, [11, 14]), model('gfs', 'fv3', 28, [11, 14])];
    expect(judge(models, { heightUnknown: true })).toMatchObject({ verdict: 'not_judged', reason: 'launch_height_unknown' });
  });

  it('opposite winds split, even without a facing', () => {
    const result = judge(swiss({ gfs: { edit: () => ({ wind10m: { kmh: 15, fromDeg: 135 } }) } }));
    expect(result.verdict).toBe('split');
    expect(result.differ).toContainEqual(expect.objectContaining({ what: 'wind_direction', level: '10m' }));
  });

  it('a daylight hour after the window no second core holds leaves it unjudged', () => {
    expect(judge(swiss({ gfs: { lastClock: 15 } }))).toMatchObject({ verdict: 'not_judged', reason: 'after_window_unchecked' });
  });

  it('an unchecked window hour leaves it unjudged', () => {
    expect(judge(swiss({ 'icon-ch2': { edit: clock => clock === 12 ? { window: null, out: 'unchecked' } : {} } }))).toMatchObject({ verdict: 'not_judged', reason: 'unchecked_hours' });
  });

  it('agrees there is no window on a washout', () => {
    const rain = { edit: () => ({ hazards: ['rain'], out: 'rain' }) };
    expect(judge(swiss({ 'icon-ch1': rain, 'icon-ch2': rain, 'icon-eu': rain, gfs: rain }, { 'icon-ch1': null, 'icon-ch2': null, 'icon-eu': null, gfs: null }))).toMatchObject({ verdict: 'agree_no_window', agreeing_cores: ['icon', 'fv3'] });
  });

  it('a far-ground model\'s wind alone cannot agree there is no window', () => {
    // Its wind reasons are dropped, so its hours are judged on lift alone.
    const windy = { windChecked: false, edit: () => ({ windHazards: ['wind-low'] }) };
    const result = judge([model('icon-ch2', 'icon', 2.2, null), model('gfs', 'fv3', 28, null, windy)]);
    expect(result).toMatchObject({ verdict: 'not_judged', reason: 'wind_one_core' });
  });

  it('a storm-risk every model shows inside the window ends the agreed hours there', () => {
    const storm = { edit: (clock: number) => clock === 13 ? { hazards: ['storm-risk'] } : {} };
    const result = judge(swiss({ 'icon-ch1': storm, 'icon-ch2': storm, 'icon-eu': storm, gfs: storm }));
    expect(result).toMatchObject({ verdict: 'agree_window', agreed_hours: ['11:00', '12:00'], shared_hazards: { 'storm-risk': { hours: ['13:00'], cores: ['icon', 'fv3'] } } });
  });

  it('a wind turning in the 3 h after the window splits, naming each side', () => {
    const result = judge(swiss({ gfs: { edit: clock => clock >= 15 ? { wind10m: { kmh: 20, fromDeg: 90 } } : {} } }));
    expect(result.verdict).toBe('split');
    expect(result.differ).toContainEqual(expect.objectContaining({ what: 'wind_direction', level: '10m', models_high: ['gfs'], hours: ['15:00', '16:00'] }));
  });

  it('a far-ground model\'s lift top and wind hazards never split', () => {
    const far = { windChecked: false, edit: (clock: number) => ({ liftTopMslM: 1500, ...clock === 13 ? { windHazards: ['gusts'] } : {} }) };
    const gusty = { edit: (clock: number) => clock === 13 ? { windHazards: ['gusts'] } : {} };
    const result = judge(swiss({ 'icon-ch1': gusty, 'icon-ch2': gusty, 'icon-eu': gusty, gfs: far }));
    expect(result.differ.map(row => row.what)).not.toContain('lift_top');
    expect(result.differ.map(row => row.what)).not.toContain('hazard');
  });

  it('a whole family unread stops no other family agreeing', () => {
    const none = model('hrdps', 'gem', 2.5, null, { held: () => false });
    expect(judge([...swiss(), none]).verdict).toBe('agree_window');
  });

  it('a one-hour window both families share is no agreement there is none', () => {
    const result = judge([model('icon-ch2', 'icon', 2.2, [12, 12]), model('gfs', 'fv3', 28, [12, 12])]);
    expect(result).toMatchObject({ verdict: 'not_judged', reason: 'some_models_have_windows' });
  });

  it('a day with no daylight left is not judged', () => {
    const dark = (name: string, core: ModelCore) => model(name, core, 2, null, { edit: () => ({ daylight: false } as Shape) });
    expect(judge([dark('icon-ch2', 'icon'), dark('gfs', 'fv3')])).toMatchObject({ verdict: 'not_judged', reason: 'no_daylight_left' });
  });

  it('a day already over, with no hour asked of any model, is no daylight left', () => {
    const empty = (name: string, core: ModelCore) => model(name, core, 2, null, { held: () => false });
    expect(judge([empty('icon-ch2', 'icon'), empty('gfs', 'fv3')], { over: true })).toMatchObject({ verdict: 'not_judged', reason: 'no_daylight_left' });
    expect(judge([empty('icon-ch2', 'icon'), empty('gfs', 'fv3')])).toMatchObject({ verdict: 'not_judged', reason: 'reference_unread' });
  });

  it('a late model\'s storm inside the window stops agreement', () => {
    const late = model('icon-d2', 'icon', 2, [11, 14], { stale: true, edit: clock => clock === 12 ? { hazards: ['storm'], window: false, out: 'storm' } : {} });
    expect(judge([...swiss(), late])).toMatchObject({ verdict: 'not_judged', reason: 'core_stale' });
  });

  it('two wind-unchecked models never split on a window that leaves wind out', () => {
    const far = { windChecked: false };
    const result = judge([model('icon-eu', 'icon', 7, [11, 14], far), model('gfs', 'fv3', 28, null, far)]);
    expect(result.differ.map(row => row.what)).not.toContain('window');
  });

  it('a window on under 3 shared hours is not agreed', () => {
    const short = { held: (clock: number) => clock >= 13 && clock <= 14 };
    expect(judge([model('icon-ch2', 'icon', 2.2, [13, 14], short), model('gfs', 'fv3', 28, [13, 14], short)])).toMatchObject({ verdict: 'not_judged', reason: 'under_3_shared_hours' });
  });

  it('a storm one model shows just before the shared window splits it', () => {
    const result = judge(swiss({ 'icon-ch1': { edit: clock => clock === 13 ? { hazards: ['storm'], window: false, out: 'storm' } : {} } }, { 'icon-ch1': [11, 16], 'icon-ch2': [11, 16], 'icon-eu': [11, 16], gfs: [11, 16] }));
    expect(result.verdict).toBe('split');
    expect(result.differ).toContainEqual(expect.objectContaining({ what: 'hazard', high: 'storm', models_high: ['icon-ch1'] }));
  });

  it('a storm every model shows before the agreed hours is named with them', () => {
    const storm = { edit: (clock: number) => clock === 12 ? { hazards: ['storm'], window: false, out: 'storm' } : {} };
    const result = judge(swiss({ 'icon-ch1': storm, 'icon-ch2': storm, 'icon-eu': storm, gfs: storm }, { 'icon-ch1': [9, 14], 'icon-ch2': [9, 14], 'icon-eu': [9, 14], gfs: [9, 14] }));
    expect(result).toMatchObject({ shared_hazards: { storm: { hours: ['12:00'], cores: ['icon', 'fv3'] } } });
  });

  it('a washout counts every family that votes on any hour', () => {
    const rain = { edit: () => ({ hazards: ['rain'], out: 'rain' }) };
    const gem = model('hrdps', 'gem', 2.5, null, { ...rain, held: clock => clock % 2 === 0 }), fv3 = model('gfs', 'fv3', 28, null, { ...rain, held: clock => clock % 2 === 1 });
    expect(judge([model('icon-ch2', 'icon', 2.2, null, rain), gem, fv3])).toMatchObject({ verdict: 'agree_no_window', agreeing_cores: ['icon', 'gem', 'fv3'] });
  });

  it('a hazard after the window only one family holds is named as that family\'s', () => {
    const late = model('gfs', 'fv3', 28, [11, 14], { edit: clock => clock === 17 ? { hazards: ['storm'], window: false, out: 'storm' } : {} });
    const result = judge([model('icon-ch2', 'icon', 2.2, [11, 14], { lastClock: 16 }), late]);
    expect(result).toMatchObject({ verdict: 'agree_window', shared_hazards: { storm: { hours: ['17:00'], cores: ['fv3'] } } });
  });

  it('staggered storms across families split at each exact hour, regardless of input order', () => {
    const icon = model('icon-eu', 'icon', 7, [11, 14], { edit: clock => clock === 15 ? { hazards: ['storm'], window: false, out: 'storm' } : {} });
    const gfs = model('gfs', 'fv3', 28, [11, 14], { edit: clock => clock === 16 ? { hazards: ['storm'], window: false, out: 'storm' } : {} });
    const expected = {
      verdict: 'split',
      agreed_hours: [],
      differ: [
        { what: 'hazard', low: null, high: 'storm', models_low: ['gfs'], models_high: ['icon-eu'], hours: ['15:00'] },
        { what: 'hazard', low: null, high: 'storm', models_low: ['icon-eu'], models_high: ['gfs'], hours: ['16:00'] }
      ]
    };
    expect(judge([icon, gfs])).toMatchObject(expected);
    expect(judge([gfs, icon])).toMatchObject(expected);
  });

  it('staggered storm-risk and eligible wind hazards split per hour', () => {
    const risk = judge([
      model('icon-eu', 'icon', 7, [11, 14], { edit: clock => clock === 15 ? { hazards: ['storm-risk'] } : {} }),
      model('gfs', 'fv3', 28, [11, 14], { edit: clock => clock === 16 ? { hazards: ['storm-risk'] } : {} })
    ]);
    expect(risk).toMatchObject({
      verdict: 'split',
      differ: [
        { what: 'hazard', low: null, high: 'storm-risk', models_low: ['gfs'], models_high: ['icon-eu'], hours: ['15:00'] },
        { what: 'hazard', low: null, high: 'storm-risk', models_low: ['icon-eu'], models_high: ['gfs'], hours: ['16:00'] }
      ]
    });
    const windy = judge([
      model('icon-eu', 'icon', 7, [11, 14], { edit: clock => clock === 15 ? { windHazards: ['gusts'], window: false, out: 'gusts' } : {} }),
      model('gfs', 'fv3', 28, [11, 14], { edit: clock => clock === 16 ? { windHazards: ['gusts'], window: false, out: 'gusts' } : {} })
    ]);
    expect(windy).toMatchObject({
      verdict: 'split',
      differ: [
        { what: 'hazard', low: null, high: 'gusts', models_low: ['gfs'], models_high: ['icon-eu'], hours: ['15:00'] },
        { what: 'hazard', low: null, high: 'gusts', models_low: ['icon-eu'], models_high: ['gfs'], hours: ['16:00'] }
      ]
    });
  });

  it('staggered storms within one family while a second family votes split per hour', () => {
    const result = judge(swiss({
      'icon-ch1': { edit: clock => clock === 15 ? { hazards: ['storm'], window: false, out: 'storm' } : {} },
      'icon-ch2': { edit: clock => clock === 16 ? { hazards: ['storm'], window: false, out: 'storm' } : {} },
      'icon-eu': { edit: clock => clock === 15 || clock === 16 ? { hazards: ['storm'], window: false, out: 'storm' } : {} },
      gfs: { edit: clock => clock === 15 || clock === 16 ? { hazards: ['storm'], window: false, out: 'storm' } : {} }
    }));
    expect(result).toMatchObject({
      verdict: 'split',
      differ: [
        { what: 'hazard', low: null, high: 'storm', models_low: ['icon-ch2'], models_high: ['icon-ch1', 'icon-eu', 'gfs'], hours: ['15:00'] },
        { what: 'hazard', low: null, high: 'storm', models_low: ['icon-ch1'], models_high: ['icon-ch2', 'icon-eu', 'gfs'], hours: ['16:00'] }
      ]
    });
  });

  it('groups hazard splits only where both sides match', () => {
    const sameSides = judge([
      model('icon-eu', 'icon', 7, [11, 14], { edit: clock => clock === 15 || clock === 16 ? { hazards: ['storm'], window: false, out: 'storm' } : {} }),
      model('gfs', 'fv3', 28, [11, 14])
    ]);
    expect(sameSides.differ).toEqual([{ what: 'hazard', low: null, high: 'storm', models_low: ['gfs'], models_high: ['icon-eu'], hours: ['15:00', '16:00'] }]);
    const droppingLow = judge([
      model('icon-ch1', 'icon', 1.1, [11, 14], { lastClock: 15 }),
      model('icon-eu', 'icon', 7, [11, 14], { edit: clock => clock === 15 || clock === 16 ? { hazards: ['storm'], window: false, out: 'storm' } : {} }),
      model('gfs', 'fv3', 28, [11, 14])
    ]);
    expect(droppingLow.differ).toEqual([
      { what: 'hazard', low: null, high: 'storm', models_low: ['icon-ch1', 'gfs'], models_high: ['icon-eu'], hours: ['15:00'] },
      { what: 'hazard', low: null, high: 'storm', models_low: ['gfs'], models_high: ['icon-eu'], hours: ['16:00'] }
    ]);
  });

  it('compares hazards by exact UTC timestamp even when two instants share a local label', () => {
    const icon = model('icon-eu', 'icon', 7, [11, 14], { edit: clock => clock === 15 ? { hazards: ['storm'], window: false, out: 'storm' } : {} });
    const gfs = model('gfs', 'fv3', 28, [11, 14], { edit: clock => clock === 16 ? { hazards: ['storm'], window: false, out: 'storm' } : {} });
    for (const m of [icon, gfs]) {
      const h15 = m.hours.get(at(15))!, h16 = m.hours.get(at(16))!;
      (m.hours as Map<number, CompareHour>).set(at(15), { ...h15, local: '15:00' });
      (m.hours as Map<number, CompareHour>).set(at(16), { ...h16, local: '15:00' });
    }
    const result = judge([icon, gfs]);
    expect(result).toMatchObject({
      verdict: 'split',
      differ: [
        { what: 'hazard', low: null, high: 'storm', models_low: ['gfs'], models_high: ['icon-eu'], hours: ['15:00'] },
        { what: 'hazard', low: null, high: 'storm', models_low: ['icon-eu'], models_high: ['gfs'], hours: ['15:00'] }
      ]
    });
  });

  it('keeps per-hour core membership when coverage changes across shared hazard hours', () => {
    const twilight = (clock: number) => clock <= 15;
    const icon = model('icon-eu', 'icon', 7, [11, 14], { lastClock: 15, edit: clock => ({ daylight: twilight(clock), ...clock === 15 ? { hazards: ['storm'], window: false, out: 'storm' } : {} } as Shape) });
    const gfs = model('gfs', 'fv3', 28, [11, 14], { edit: clock => ({ daylight: twilight(clock), ...clock === 15 || clock === 16 ? { hazards: ['storm'], window: false, out: 'storm' } : {} } as Shape) });
    const result = judge([icon, gfs]);
    expect(result).toMatchObject({
      verdict: 'agree_window',
      agreed_hours: ['11:00', '12:00', '13:00', '14:00'],
      shared_hazards: {
        storm: {
          hours: ['15:00', '16:00'],
          cores: ['icon', 'fv3'],
          cores_by_hour: { '15:00': ['icon', 'fv3'], '16:00': ['fv3'] }
        }
      }
    });
  });

  it('keeps canonical core order when a multi-member family\'s leading model reaches its horizon mid-guard', () => {
    const twilight = (clock: number) => clock <= 15;
    const storm = (clocks: readonly number[]) => (clock: number) => ({ daylight: twilight(clock), ...clocks.includes(clock) ? { hazards: ['storm'], window: false, out: 'storm' } : {} } as Shape);
    const result = judge([
      model('icon-ch1', 'icon', 1.1, [11, 14], { lastClock: 15, edit: storm([15]) }),
      model('gfs', 'fv3', 28, [11, 14], { lastClock: 17, edit: storm([15, 16, 17]) }),
      model('icon-eu', 'icon', 7, [11, 14], { lastClock: 16, edit: storm([15, 16]) })
    ]);
    expect(result).toMatchObject({
      verdict: 'agree_window',
      agreed_hours: ['11:00', '12:00', '13:00', '14:00'],
      shared_hazards: {
        storm: {
          hours: ['15:00', '16:00', '17:00'],
          cores: ['icon', 'fv3'],
          cores_by_hour: { '15:00': ['icon', 'fv3'], '16:00': ['icon', 'fv3'], '17:00': ['fv3'] }
        }
      }
    });
  });

  it('same-hour storm agreement keeps summary fields without per-hour breakdown', () => {
    const storm = { edit: (clock: number) => clock === 15 ? { hazards: ['storm'], window: false, out: 'storm' } : {} };
    const result = judge([model('icon-eu', 'icon', 7, [11, 14], storm), model('gfs', 'fv3', 28, [11, 14], storm)]);
    expect(result).toMatchObject({
      verdict: 'agree_window',
      agreed_hours: ['11:00', '12:00', '13:00', '14:00'],
      shared_hazards: { storm: { hours: ['15:00'], cores: ['icon', 'fv3'] } }
    });
    expect('shared_hazards' in result && result.shared_hazards?.storm).not.toHaveProperty('cores_by_hour');
  });

  it('a far-ground model neither supplies a negative vote nor joins named cores on wind hazards', () => {
    const gusty = { edit: (clock: number) => clock === 15 ? { windHazards: ['gusts'], window: false, out: 'gusts' } : {} };
    const agreed = judge([
      model('icon-eu', 'icon', 7, [11, 14], gusty),
      model('hrdps', 'gem', 2.5, [11, 14], gusty),
      model('gfs', 'fv3', 28, [11, 14], { windChecked: false })
    ]);
    expect(agreed).toMatchObject({
      verdict: 'agree_window',
      agreed_hours: ['11:00', '12:00', '13:00', '14:00'],
      shared_hazards: { gusts: { hours: ['15:00'], cores: ['icon', 'gem'] } }
    });
    const farOnly = judge([
      model('icon-eu', 'icon', 7, [11, 14]),
      model('hrdps', 'gem', 2.5, [11, 14]),
      model('gfs', 'fv3', 28, [11, 14], { windChecked: false, edit: clock => clock === 15 ? { windHazards: ['gusts'], window: false, out: 'gusts' } : {} })
    ]);
    expect(farOnly).toMatchObject({ verdict: 'not_judged', reason: 'wind_one_core', differ: [] });
  });

  it('a far-ground family\'s window on lift stops agreement there is none', () => {
    const out = { edit: () => ({ out: 'no-soarable-lift' }) };
    const result = judge([model('icon-ch1', 'icon', 1.1, null, out), model('gfs', 'fv3', 28, null, out), model('hrdps', 'gem', 2.5, [11, 15], { windChecked: false })]);
    expect(result).toMatchObject({ verdict: 'not_judged', reason: 'some_models_have_windows' });
  });

  it('a missing reference has no verdict', () => {
    expect(judge(swiss(), { reference: 'hrdps' })).toMatchObject({ verdict: 'not_judged', reason: 'reference_unread' });
  });

  it('never agrees there is no window when fresh holders have a late single-hour window past coverTo', () => {
    const lateDay = Date.parse('2026-06-21T16:00:00Z');
    const lateAt = (clock: number) => lateDay + (clock - 16) * H;
    const lateCoverTo = lateAt(18);
    const makeLate = (name: string, core: ModelCore, gridKm: number, clocks: readonly number[], open: readonly number[], extra: { windChecked?: boolean } = {}): CompareModel => {
      const map = new Map<number, CompareHour>();
      for (const clock of clocks) {
        const ms = lateAt(clock);
        const isOpen = open.includes(clock);
        map.set(ms, hour(ms, { daylight: clock <= 21, ...isOpen ? { window: true, stars: 3, out: null } : {} } as Shape));
      }
      return { model: name as CompareModel['model'], core, gridKm, stale: false, windChecked: extra.windChecked ?? true, lastMs: lateAt(23), hours: map };
    };

    // Fixture 1: only late daylight hours (19:00, 20:00, 21:00) past coverTo (18:00), each holding only a 20:00 window.
    const lateOnlyHours = [19, 20, 21].map(lateAt);
    const lateOnly = agreement({
      hours: lateOnlyHours,
      daylightHours: lateOnlyHours,
      coverTo: lateCoverTo,
      reference: 'icon-eu',
      models: [makeLate('icon-eu', 'icon', 7, [19, 20, 21], [20]), makeLate('gfs', 'fv3', 28, [19, 20, 21], [20])],
      soaring: true,
      heightUnknown: false
    });
    expect(lateOnly).toMatchObject({ verdict: 'not_judged', reason: 'some_models_have_windows' });

    // Fixture 2: earlier checked hours (16:00-18:00) present with no windows, plus a shared late 20:00 window past coverTo.
    const fullEveningHours = [16, 17, 18, 19, 20, 21].map(lateAt);
    const withEarlier = agreement({
      hours: fullEveningHours,
      daylightHours: fullEveningHours,
      coverTo: lateCoverTo,
      reference: 'icon-eu',
      models: [makeLate('icon-eu', 'icon', 7, [16, 17, 18, 19, 20, 21], [20]), makeLate('gfs', 'fv3', 28, [16, 17, 18, 19, 20, 21], [20])],
      soaring: true,
      heightUnknown: false
    });
    expect(withEarlier).toMatchObject({ verdict: 'not_judged', reason: 'some_models_have_windows' });

    // Two consecutive late windows (20:00-21:00) with adequate checks still agree.
    const lateAgreed = agreement({
      hours: lateOnlyHours,
      daylightHours: lateOnlyHours,
      coverTo: lateCoverTo,
      reference: 'icon-eu',
      models: [makeLate('icon-eu', 'icon', 7, [19, 20, 21], [20, 21]), makeLate('gfs', 'fv3', 28, [19, 20, 21], [20, 21])],
      soaring: true,
      heightUnknown: false
    });
    expect(lateAgreed).toMatchObject({ verdict: 'agree_window', agreed_hours: ['20:00', '21:00'], agreeing_cores: ['icon', 'fv3'] });

    // A genuinely checked closed late evening (after 18:00) agrees there is no window and names >= 2 families.
    const lateClosed = agreement({
      hours: lateOnlyHours,
      daylightHours: lateOnlyHours,
      coverTo: lateCoverTo,
      reference: 'icon-eu',
      models: [makeLate('icon-eu', 'icon', 7, [19, 20, 21], []), makeLate('gfs', 'fv3', 28, [19, 20, 21], [])],
      soaring: true,
      heightUnknown: false
    });
    expect(lateClosed).toMatchObject({ verdict: 'agree_no_window', agreeing_cores: ['icon', 'fv3'] });

    // After 18:00, a far-ground model still cannot supply the second wind vote on a closed evening.
    const lateWindOneCore = agreement({
      hours: lateOnlyHours,
      daylightHours: lateOnlyHours,
      coverTo: lateCoverTo,
      reference: 'icon-eu',
      models: [makeLate('icon-eu', 'icon', 7, [19, 20, 21], []), makeLate('gfs', 'fv3', 28, [19, 20, 21], [], { windChecked: false })],
      soaring: true,
      heightUnknown: false
    });
    expect(lateWindOneCore).toMatchObject({ verdict: 'not_judged', reason: 'wind_one_core' });
  });

  it('a missing middle hour across all families never proves absence', () => {
    const daylightHours = hours.filter(ms => ms <= coverTo);
    const gap = { held: (clock: number) => clock !== 12 };
    const result = agreement({
      hours: hours.filter(ms => ms !== at(12)),
      daylightHours,
      coverTo,
      reference: 'icon-eu',
      models: [model('icon-eu', 'icon', 7, null, gap), model('gfs', 'fv3', 28, null, gap)],
      soaring: true,
      heightUnknown: false
    });
    expect(result).toMatchObject({ verdict: 'not_judged', reason: 'unchecked_hours', unchecked_hours: ['12:00'] });
  });
});

describe('trend', () => {
  const cover = hours.filter(ms => ms <= coverTo);
  const run = (id: string, ageH: number, m: CompareModel): TrendRun => ({ run: id, cycleMs: day - ageH * H, hours: m.hours });

  it('compares compensated gust peaks before rounding the trend', () => {
    const gust = (gustKmh: number | null) => model('gfs', 'fv3', 28, [11, 14], { edit: () => ({ gustKmh }) });
    const earlier = run('b', 12, gust(5.06 * 3.6));
    expect(trend([run('a', 6, gust(7.84 * 3.6)), earlier], cover, false, true).changes)
      .toMatchObject([{ what: 'gust', was: 5.1, now: 7.8 }]);
    expect(trend([run('a', 6, gust(null)), earlier], cover, false, true).changes).toEqual([]);
  });

  it('holds steady over three runs 6 h apart', () => {
    const result = trend([run('a', 6, model('x', 'icon', 2, [11, 14])), run('b', 12, model('x', 'icon', 2, [11, 14])), run('c', 18, model('x', 'icon', 2, [11, 15]))], cover, false, true);
    expect(result).toMatchObject({ verdict: 'steady', span_hours: 12, changes: [] });
  });

  it('a new storm is worse, whatever the stars', () => {
    const now = model('x', 'icon', 2, [11, 14], { edit: clock => clock === 15 ? { hazards: ['storm'], out: 'storm' } : clock >= 11 && clock <= 14 ? { stars: 5 } : {} });
    const result = trend([run('a', 6, now), run('b', 12, model('x', 'icon', 2, [11, 14]))], cover, false, true);
    expect(result.verdict).toBe('worse');
    expect(result.changes).toContainEqual(expect.objectContaining({ what: 'hazard', now: 'storm', hours: ['15:00'] }));
  });

  it('a shrinking window is worse', () => {
    expect(trend([run('a', 6, model('x', 'icon', 2, [12, 13])), run('b', 12, model('x', 'icon', 2, [10, 16]))], cover, false, true).verdict).toBe('worse');
  });

  it('skips an older run that ends before the day does, and a short newest leaves it uncompared', () => {
    const short = model('x', 'icon', 2, [11, 14], { lastClock: 10 });
    expect(trend([run('a', 6, model('x', 'icon', 2, [11, 14])), run('b', 12, short)], cover, false, true)).toMatchObject({ verdict: 'not_compared', reason: 'fewer_than_2_runs' });
    expect(trend([run('a', 6, short), run('b', 12, model('x', 'icon', 2, [11, 14]))], cover, false, true)).toMatchObject({ verdict: 'not_compared', reason: 'runs_cover_part_of_day' });
    expect(trend([run('a', 6, model('x', 'icon', 2, [11, 14])), run('b', 12, short)], cover, true, true)).toMatchObject({ verdict: 'not_compared', reason: 'runs_cover_part_of_day' });
  });

  it('unchecked hours never make a run steady', () => {
    const blind = model('x', 'icon', 2, null, { edit: () => ({ window: null, out: 'unchecked' }) });
    expect(trend([run('a', 6, blind), run('b', 12, blind)], cover, false, true).verdict).toBe('not_compared');
  });

  it('never names the hidden no-stars reason as why a run has no window', () => {
    // A hazard hour compare set aside, kept out by its lift as well, against the same hours unread.
    const out = (id: string) => model('x', 'icon', 2, null, { edit: clock => clock >= 9 && clock <= 14 ? { out: id } : {} });
    expect(trend([run('a', 6, out('no-stars')), run('b', 12, out('unchecked'))], cover, false, true).changes).toEqual([]);
  });

  it('lists a run\'s windows apart, not as one span', () => {
    const two = model('x', 'icon', 2, null, { edit: clock => clock === 9 || clock === 10 || clock === 15 || clock === 16 ? { window: true, stars: 3, out: null } : {} });
    const result = trend([run('a', 6, two), run('b', 12, model('x', 'icon', 2, [9, 16]))], cover, false, true);
    expect(result.runs[0]?.windows).toEqual([{ from: '09:00', to: '10:00' }, { from: '15:00', to: '16:00' }]);
  });

  it('more thermal stars do not make a calm-air day better', () => {
    const strong = model('x', 'icon', 2, null, { edit: () => ({ stars: 4 }) });
    expect(trend([run('a', 6, strong), run('b', 12, model('x', 'icon', 2, null))], cover, false, false).verdict).toBe('steady');
  });

  it('a trend that is not steady always lists what moved', () => {
    const slid = trend([run('a', 6, model('x', 'icon', 2, [12, 16])), run('b', 12, model('x', 'icon', 2, [10, 14]))], cover, false, true);
    expect(slid.changes).toContainEqual(expect.objectContaining({ what: 'window', was: '10:00-14:00', now: '12:00-16:00' }));
    const at = (clock: number) => model('x', 'icon', 2, [11, 14], { edit: c => c === clock ? { hazards: ['storm-risk'] } : {} });
    const storm = trend([run('a', 6, at(12)), run('b', 12, at(16))], cover, false, true);
    expect(storm.verdict).not.toBe('steady');
    expect(storm.changes).toContainEqual(expect.objectContaining({ what: 'hazard', was: 'storm-risk', now: 'storm-risk', was_hours: ['16:00'], hours: ['12:00'] }));
  });

  it('a storm that went away in the middle run and came back lists both steps', () => {
    const storm = model('x', 'icon', 2, [11, 14], { edit: c => c === 13 ? { hazards: ['storm-risk'] } : {} });
    const result = trend([run('a', 6, storm), run('b', 12, model('x', 'icon', 2, [11, 14])), run('c', 18, storm)], cover, false, true);
    expect(result.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ what: 'hazard', was: 'storm-risk', now: null, from_run: 'c', to_run: 'b' }),
      expect.objectContaining({ what: 'hazard', was: null, now: 'storm-risk', from_run: 'b', to_run: 'a' })]));
  });

  it('under 3 hours left is not compared', () => {
    const runs = [run('a', 6, model('x', 'icon', 2, [11, 14])), run('b', 12, model('x', 'icon', 2, [11, 14]))];
    expect(trend(runs, cover.slice(-2), false, true)).toMatchObject({ verdict: 'not_compared', reason: 'under_3_common_hours' });
  });

  it('two runs without a window for the same reason are steady', () => {
    expect(trend([run('a', 6, model('x', 'icon', 2, null)), run('b', 12, model('x', 'icon', 2, null))], cover, false, true).verdict).toBe('steady');
  });
});
