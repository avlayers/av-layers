import { expect, it } from 'vitest';
import { waitingFeed } from '@av/feed';
import { xy } from '@av/pilot';
import { connect } from './feed.ts';
import { glideGoal, glideGround, glideNow, setGlideGoal, startGlide } from './glide/index.ts';
import { changeLine, pull, releaseRoute, routeNow, undoRoute } from './route/index.ts';
import { reset, S } from './state.ts';

it('edits a route and opens a glide while their forecasts are still loading', () => {
  reset();
  connect(waitingFeed());
  const start = xy(47.1, 11.3);
  const goal = xy(47.2, 11.4);
  changeLine([start, goal]);
  changeLine([goal, start]);
  undoRoute();
  expect(S.route.points).toEqual([start, goal]);
  expect(routeNow()).toBeNull();

  startGlide(start, { height: 500, t: 14 });
  setGlideGoal(goal);
  expect([S.glide.from?.at, S.glide.startHeight, S.t, glideGoal()]).toEqual([start, 500, 14, goal]);
  expect(glideGround()?.state).toBe('loading');
  expect(glideNow()).toBeNull();
});

it('keeps the route used for forecasts when undo is pressed during a drag', () => {
  reset();
  connect(waitingFeed());
  const start = xy(47.1, 11.3);
  const goal = xy(47.2, 11.4);
  const moved = xy(47.2, 11.5);
  S.route.points = [start, goal];
  pull([start, moved]);
  undoRoute();
  expect(routeNow()).toBeNull();
  expect(S.route.history.at(-1)?.points).toEqual([start, goal]);
  expect(S.route.points).toEqual([start, moved]);
  releaseRoute([start, moved]);
  expect(S.route.isDragged).toBe(false);
  expect(S.route.history).toHaveLength(1);
  undoRoute();
  expect(S.route.points).toEqual([start, goal]);
  expect(S.route.history).toHaveLength(0);
});
