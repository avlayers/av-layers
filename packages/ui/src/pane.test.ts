import { describe, expect, it } from 'vitest';
import { follow, rest, Speed, Spring, stretch } from './pane.ts';

const stops = [100, 360, 700] as const;
describe('a pane during a drag', () => {
  it('follows the touch and stretches beyond its ends', () => {
    expect(follow(420, stops)).toBe(420);
    expect(follow(760, stops)).toBeGreaterThan(700);
    expect(follow(760, stops)).toBeLessThan(740);
    expect(follow(2000, stops)).toBeLessThan(791);
    expect(stretch(-5, 90)).toBe(0);
  });
  it('comes to rest at the nearest stop, or at the next one after a flick', () => {
    expect([rest(300, 0, stops), rest(180, 100, stops)]).toEqual([360, 100]);
    expect([rest(300, 900, stops), rest(420, -900, stops), rest(110, 3000, stops)]).toEqual([360, 360, 700]);
    expect([rest(700, 2000, stops), rest(90, -2000, stops)]).toEqual([700, 100]);
  });
  it('overshoots slightly and comes to rest', () => {
    const spring = new Spring(100);
    spring.to = 360;
    let most = 0;
    let frames = 0;
    while (spring.step(1 / 60) && frames < 400) {
      frames++;
      most = Math.max(most, spring.x);
    }
    expect([spring.x, spring.v]).toEqual([360, 0]);
    expect(most).toBeGreaterThan(360);
    expect(most).toBeLessThan(380);
    expect(frames).toBeLessThan(60);
  });
  it('is stable after a long pause between two frames', () => {
    const spring = new Spring(0);
    spring.to = 500;
    spring.step(3);
    expect(Math.abs(spring.x)).toBeLessThan(700);
  });
  it('does not count a pause before the release as a flick', () => {
    const speed = new Speed();
    for (let i = 0; i <= 5; i++) speed.add(i * 16, i * 20);
    expect(speed.now(82)).toBeCloseTo(1250, 0);
    expect(speed.now(400)).toBe(0);
  });
});
