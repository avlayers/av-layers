import { expect, it } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import { createStartup } from '../../app/startup';
import { RouteStrip, type RouteActions } from './route-strip';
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
