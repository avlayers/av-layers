import { expect, it } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import { createStartup } from '../../app/startup';
import { RouteStrip, type RouteActions } from './route-strip';
import type { Verdict } from './route-reading';
import type { RouteProfile } from './route-profile';

it('removes stale times, verdict and hour scores from visible and accessible summaries', () => {
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const profile: RouteProfile = {
    points, cumulative: [0, 10000], startMs: Date.parse('2026-12-08T13:00:00Z'), speedMps: 10, buildId: 'old',
    legSpeedMps: [10], legs: [], samples: [], values: [], groundAt: [], ground: new Float32Array(), turnpointGround: []
  };
  const draw = (current: boolean) => renderToString(<RouteStrip
    points={points} profile={profile} verdict={{ kind: 'ceiling', m: 2000, cloudBase: false }} current={current}
    taskBlocked={false} loading={!current} speedKmh={36} units="metric" theme={createStartup('', null, false).initial.intent.windgramTheme!}
    timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="peek" selectedFrame="f13"
    hours={{ day: '2026-12-08', days: [], hours: [{ frame: 'f13', hour: 13, minute: 0 }] }}
    hourConditions={[{ condition: 'good', hazard: false }]} hoursStale={!current} actions={{} as RouteActions}
  />);
  expect(draw(true)).toContain('Top of lift 2,000 m');
  expect(draw(true)).toContain('workable lift');
  const stale = draw(false);
  expect(stale).not.toContain('Top of lift');
  expect(stale).not.toContain('route-times');
  expect(stale).not.toContain('route-verdict');
  expect(stale).not.toContain('workable lift');
  expect(stale).not.toContain('data-condition="good"');
});

it('shows the least clearance rounded down, red and signed where the ground stands above the ceiling', () => {
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }];
  const profile: RouteProfile = {
    points, cumulative: [0, 10000], startMs: Date.parse('2026-12-08T13:00:00Z'), speedMps: 10, buildId: 'b',
    legSpeedMps: [10], legs: [], samples: [], values: [], groundAt: [], ground: new Float32Array(), turnpointGround: []
  };
  const badge = (clearanceM: number, units: 'metric' | 'imperial') => {
    const verdict: Verdict = { kind: 'low', clearanceM };
    const html = renderToString(<RouteStrip
      points={points} profile={profile} verdict={verdict} current taskBlocked={false} loading={false} speedKmh={36} units={units}
      theme={createStartup('', null, false).initial.intent.windgramTheme!} timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet="peek"
      selectedFrame="f13" hours={{ day: '2026-12-08', days: [], hours: [{ frame: 'f13', hour: 13, minute: 0 }] }} hourConditions={[{ condition: 'low', hazard: false }]} hoursStale={false} actions={{} as RouteActions}
    />);
    const [, tone, figure] = html.match(/class="route-verdict" data-tone="(\w+)"[^>]*>.*?<\/svg>([^<]*)</)!;
    return [tone, figure, html.match(/Ceiling [^"<.·,]*(?:,\d{3})?[^"<.·,]*ground/)?.[0]];
  };
  expect(badge(-40, 'metric')).toEqual(['below', '−50 m', 'Ceiling 50 m below the ground']);
  expect(badge(40, 'metric')).toEqual(['warn', '0 m', 'Ceiling 0 m above ground']);
  expect(badge(-210, 'metric')).toEqual(['below', '−250 m', 'Ceiling 250 m below the ground']);
  expect(badge(140, 'metric')).toEqual(['warn', '100 m', 'Ceiling 100 m above ground']);
  expect(badge(-40, 'imperial')).toEqual(['below', '−200 ft', 'Ceiling 200 ft below the ground']);
  expect(badge(40, 'imperial')).toEqual(['warn', '100 ft', 'Ceiling 100 ft above ground']);
  expect(badge(-210, 'imperial')).toEqual(['below', '−700 ft', 'Ceiling 700 ft below the ground']);
  expect(badge(140, 'imperial')).toEqual(['warn', '400 ft', 'Ceiling 400 ft above ground']);
});
